class ShadowLinguaLiveProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetSampleRate = 16000;
    this.chunkSamples = this.targetSampleRate * 2;
    this.overlapSamples = Math.round(this.targetSampleRate * 0.4);
    this.bucketWidth = sampleRate / this.targetSampleRate;
    this.bucketPhase = 0;
    this.bucketTotal = 0;
    this.pending = [];
    this.overlap = [];
    this.active = false;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'start') {
        this.pending = [];
        this.overlap = [];
        this.bucketPhase = 0;
        this.bucketTotal = 0;
        this.active = true;
      } else if (data.type === 'flush' || data.type === 'pause') {
        this.emitChunk(true, data);
        this.pending = [];
        this.overlap = [];
        this.bucketPhase = 0;
        this.bucketTotal = 0;
        if (data.type === 'pause') this.active = false;
        this.port.postMessage({ type: 'flush-complete' });
      } else if (data.type === 'stop') {
        this.pending = [];
        this.overlap = [];
        this.active = false;
      }
    };
  }

  emitChunk(finalChunk, timing = {}) {
    if (!this.pending.length && (!finalChunk || !this.overlap.length)) return;
    const samples = new Float32Array([...this.overlap, ...this.pending]);
    if (samples.length < this.targetSampleRate * 0.35) {
      this.pending = [];
      this.overlap = [];
      return;
    }
    const overlapSamples = this.overlap.length;
    this.port.postMessage(
      {
        type: 'chunk',
        samples: samples.buffer,
        overlapSamples,
        finalChunk,
        mediaEnd: timing.mediaEnd,
        playbackRate: timing.playbackRate,
      },
      [samples.buffer],
    );
    this.overlap = finalChunk
      ? []
      : Array.from(samples.subarray(Math.max(0, samples.length - this.overlapSamples)));
    this.pending = [];
  }

  process(inputs, outputs) {
    const input = inputs[0] ?? [];
    const output = outputs[0] ?? [];
    for (let channel = 0; channel < output.length; channel += 1) {
      const source = input[Math.min(channel, input.length - 1)];
      if (source) output[channel].set(source);
      else output[channel].fill(0);
    }
    if (!this.active || !input.length) return true;

    const frameCount = input[0].length;
    for (let frame = 0; frame < frameCount; frame += 1) {
      let mono = 0;
      for (const channel of input) mono += channel[frame] || 0;
      mono /= input.length;

      let remaining = 1;
      while (remaining > 0) {
        const portion = Math.min(remaining, this.bucketWidth - this.bucketPhase);
        this.bucketTotal += mono * portion;
        this.bucketPhase += portion;
        remaining -= portion;
        if (this.bucketPhase >= this.bucketWidth - 1e-9) {
          this.pending.push(this.bucketTotal / this.bucketWidth);
          this.bucketPhase = 0;
          this.bucketTotal = 0;
          if (this.pending.length >= this.chunkSamples) this.emitChunk(false);
        }
      }
    }
    return true;
  }
}

registerProcessor('shadowlingua-live-processor', ShadowLinguaLiveProcessor);
