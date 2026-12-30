export type CapturedAudioChunk = {
  samples: Float32Array;
  durationSeconds: number;
  overlapSeconds: number;
  finalChunk: boolean;
  mediaEnd: number;
  playbackRate: number;
  capturedAt: number;
};

export type LiveCaptureEvent = 'seeking' | 'seeked' | 'ended';

const TARGET_SAMPLE_RATE = 16_000;

type CapturableVideo = HTMLVideoElement & { captureStream: () => MediaStream };

function supportsCaptureStream(video: HTMLVideoElement): video is CapturableVideo {
  return typeof Reflect.get(video, 'captureStream') === 'function';
}

export class LiveAudioCapture {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: AudioWorkletNode | null = null;
  private outputGain: GainNode | null = null;
  private active = false;
  private processing = false;
  private processorNeedsReset = false;
  private listenersInstalled = false;
  private currentRate: number;
  private readonly flushResolvers: Array<() => void> = [];

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly onChunk: (chunk: CapturedAudioChunk) => void,
    private readonly onEvent: (event: LiveCaptureEvent) => void,
  ) {
    this.currentRate = video.playbackRate;
  }

  async start(): Promise<void> {
    if (!this.context) {
      const video = this.video;
      if (!supportsCaptureStream(video)) {
        throw new Error('Live Captions requires a browser that supports local video capture streams, such as Chrome or Edge.');
      }
      const context = new AudioContext({ latencyHint: 'interactive' });
      this.context = context;
      try {
        await context.audioWorklet.addModule(
          new URL('/live-audio-processor.js', window.location.href),
        );
        const stream = video.captureStream();
        this.stream = stream;
        if (stream.getAudioTracks().length === 0) {
          throw new Error('The selected video does not expose a playable audio track.');
        }
        this.source = context.createMediaStreamSource(stream);
        this.outputGain = context.createGain();
        // Keep Chrome pulling worklet input after seeks without audibly duplicating video audio.
        this.outputGain.gain.value = 0.0001;
        this.processor = this.createProcessor(context);
        this.source.connect(this.processor);
        this.processor.connect(this.outputGain);
        this.outputGain.connect(context.destination);
      } catch (error) {
        this.processor?.disconnect();
        this.source?.disconnect();
        this.outputGain?.disconnect();
        this.stream?.getTracks().forEach((track) => track.stop());
        await context.close();
        this.context = null;
        this.stream = null;
        this.source = null;
        this.processor = null;
        this.outputGain = null;
        this.processorNeedsReset = false;
        throw error;
      }
    }

    this.installVideoListeners();
    this.currentRate = this.video.playbackRate;
    await this.context.resume();
    this.active = true;
    this.resumeProcessing();
  }

  async stop(flush = true): Promise<void> {
    if (!this.active) return;
    if (flush) await this.flush();
    this.active = false;
    this.processing = false;
    this.processor?.port.postMessage({ type: 'stop' });
  }

  async dispose(): Promise<void> {
    await this.stop(false);
    this.removeVideoListeners();
    this.processor?.disconnect();
    this.source?.disconnect();
    this.outputGain?.disconnect();
    this.stream?.getTracks().forEach((track) => track.stop());
    if (this.context && this.context.state !== 'closed') {
      await this.context.close();
    }
    this.processor = null;
    this.outputGain = null;
    this.stream = null;
    this.source = null;
    this.context = null;
    this.processorNeedsReset = false;
  }

  private async flush(): Promise<void> {
    if (!this.processor || !this.active) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        resolve();
      };
      const timeout = window.setTimeout(() => {
        const index = this.flushResolvers.indexOf(finish);
        if (index >= 0) this.flushResolvers.splice(index, 1);
        finish();
      }, 1000);
      this.flushResolvers.push(finish);
      this.processor?.port.postMessage({
        type: 'flush',
        mediaEnd: this.video.currentTime,
        playbackRate: this.currentRate,
      });
    });
  }

  private installVideoListeners(): void {
    if (this.listenersInstalled) return;
    this.video.addEventListener('play', this.handlePlay);
    this.video.addEventListener('playing', this.handlePlaying);
    this.video.addEventListener('pause', this.handlePause);
    this.video.addEventListener('ratechange', this.handleRateChange);
    this.video.addEventListener('seeking', this.handleSeeking);
    this.video.addEventListener('seeked', this.handleSeeked);
    this.video.addEventListener('ended', this.handleEnded);
    this.listenersInstalled = true;
  }

  private removeVideoListeners(): void {
    if (!this.listenersInstalled) return;
    this.video.removeEventListener('play', this.handlePlay);
    this.video.removeEventListener('playing', this.handlePlaying);
    this.video.removeEventListener('pause', this.handlePause);
    this.video.removeEventListener('ratechange', this.handleRateChange);
    this.video.removeEventListener('seeking', this.handleSeeking);
    this.video.removeEventListener('seeked', this.handleSeeked);
    this.video.removeEventListener('ended', this.handleEnded);
    this.listenersInstalled = false;
  }

  private readonly handlePause = () => {
    if (!this.active || !this.processing) return;
    this.processor?.port.postMessage({
      type: 'pause',
      mediaEnd: this.video.currentTime,
      playbackRate: this.currentRate,
    });
    this.processing = false;
    this.processorNeedsReset = true;
  };

  private readonly handlePlay = () => {
    this.resumeProcessing();
  };

  private readonly handlePlaying = () => {
    this.resumeProcessing();
  };

  private readonly handleRateChange = () => {
    if (this.active) void this.flush();
    this.currentRate = this.video.playbackRate;
  };

  private readonly handleSeeking = () => {
    if (this.active) {
      this.processor?.port.postMessage({ type: 'stop' });
      this.processing = false;
      this.processorNeedsReset = true;
    }
    this.onEvent('seeking');
  };

  private readonly handleSeeked = () => {
    this.resumeProcessing();
    this.onEvent('seeked');
  };

  private readonly handleEnded = () => {
    this.handlePause();
    this.onEvent('ended');
  };

  private resumeProcessing(): void {
    if (!this.active || this.processing || this.video.paused) return;
    if (this.processorNeedsReset && this.context && this.source && this.outputGain) {
      const previousProcessor = this.processor;
      if (previousProcessor) {
        this.source.disconnect(previousProcessor);
        previousProcessor.disconnect();
      }
      this.processor = this.createProcessor(this.context);
      this.source.connect(this.processor);
      this.processor.connect(this.outputGain);
      this.processorNeedsReset = false;
    }
    this.processor?.port.postMessage({ type: 'start' });
    this.processing = true;
  }

  private createProcessor(context: AudioContext): AudioWorkletNode {
    const processor = new AudioWorkletNode(
      context,
      'shadowlingua-live-processor',
      { channelCount: 2, channelCountMode: 'max', numberOfOutputs: 1, outputChannelCount: [2] },
    );
    processor.port.onmessage = (event: MessageEvent<{
      type: string;
      samples?: ArrayBuffer;
      overlapSamples?: number;
      finalChunk?: boolean;
      mediaEnd?: number;
      playbackRate?: number;
    }>) => {
      if (event.data.type === 'flush-complete') {
        this.flushResolvers.shift()?.();
        return;
      }
      if (event.data.type !== 'chunk' || !event.data.samples) return;
      const samples = new Float32Array(event.data.samples);
      const playbackRate = event.data.playbackRate ?? this.currentRate;
      this.onChunk({
        samples,
        durationSeconds: samples.length / TARGET_SAMPLE_RATE,
        overlapSeconds: (event.data.overlapSamples ?? 0) / TARGET_SAMPLE_RATE,
        finalChunk: event.data.finalChunk ?? false,
        mediaEnd: event.data.mediaEnd ?? this.video.currentTime,
        playbackRate,
        capturedAt: performance.now(),
      });
    };
    return processor;
  }
}
