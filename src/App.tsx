import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, CSSProperties, FormEvent } from 'react';
import { DEFAULT_PREFERENCES, EMPTY_LEARNING_DATA, GERMAN_SAMPLE_SUBTITLES, SAMPLE_SUBTITLES } from './types';
import type {
  CaptionProcessingResponse,
  GeneratedSubtitleTrack,
  LocalApiHealth,
  PlaybackController,
  PlaybackSnapshot,
  Preferences,
  ProcessingMode,
  StoredLearningData,
  Subtitle,
  VideoSource,
} from './types';
import { LiveAudioCapture } from './liveCaptions';
import type { CapturedAudioChunk, LiveCaptureEvent } from './liveCaptions';
import { formatTime, parseSubtitleFile, parseYouTubeId } from './utils/subtitles';

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement,
        options: {
          videoId: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (event: { target: YouTubePlayer }) => void;
            onStateChange?: () => void;
            onError?: (event: { data: number }) => void;
          };
        },
      ) => YouTubePlayer;
      PlayerState: { PLAYING: number };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

type YouTubePlayer = {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (volume: number) => void;
  setPlaybackRate: (rate: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  getAvailablePlaybackRates: () => number[];
  destroy: () => void;
};

type SidebarTab = 'transcript' | 'saved' | 'vocabulary';
type CaptionWorkflow = 'preprocess' | 'live';
type QueuedLiveChunk = {
  chunkId: string;
  generation: number;
  chunk: CapturedAudioChunk;
};
type LiveChunkTiming = Pick<CapturedAudioChunk, 'durationSeconds' | 'overlapSeconds' | 'capturedAt'>;

type LiveCaptionRecord = Subtitle & {
  audio_end: number;
  status: 'interim' | 'pending' | 'final';
};

class CaptionRequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

const STORAGE_KEY = 'shadowlingua-learning-data-v1';
const GENERATED_TRACKS_KEY = 'shadowlingua-generated-tracks-v1';
const PROCESSING_MODE_KEY = 'shadowlingua-processing-mode-v1';
const SETUP_PROMPT_KEY = 'shadowlingua-caption-setup-dismissed-v1';
const LOCAL_API_URL = 'http://127.0.0.1:8000';
const LOCAL_API_HEADERS = { 'X-ShadowLingua-Client': 'web-app' };
let localApiToken: string | null = null;
let localApiTokenRequest: Promise<string> | null = null;
const PLAYBACK_RATES = [0.5, 0.75, 0.9, 1, 1.25];
const DEMO_SUBTITLE_IDS = new Set([...SAMPLE_SUBTITLES, ...GERMAN_SAMPLE_SUBTITLES].map((subtitle) => subtitle.id));
const LIVE_SAMPLE_RATE = 16_000;
const EMPTY_SNAPSHOT: PlaybackSnapshot = {
  currentTime: 0,
  duration: 0,
  paused: true,
  ready: false,
};

async function acquireLocalApiToken(): Promise<string> {
  if (localApiToken) return localApiToken;
  if (localApiTokenRequest) return localApiTokenRequest;

  const request = (async () => {
    const response = await fetch(`${LOCAL_API_URL}/api/auth/session`, {
      method: 'POST',
      headers: LOCAL_API_HEADERS,
    });
    if (!response.ok) {
      throw new Error(`Local companion authentication failed (HTTP ${response.status}).`);
    }
    const payload = await response.json() as { access_token?: unknown };
    if (typeof payload.access_token !== 'string' || !payload.access_token) {
      throw new Error('Local companion returned an invalid authentication token.');
    }
    localApiToken = payload.access_token;
    return payload.access_token;
  })();
  localApiTokenRequest = request;
  try {
    return await request;
  } finally {
    if (localApiTokenRequest === request) localApiTokenRequest = null;
  }
}

async function fetchLocalApi(path: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await acquireLocalApiToken();
    const headers = new Headers(init.headers);
    headers.set('X-ShadowLingua-Client', 'web-app');
    headers.set('Authorization', `Bearer ${token}`);
    const response = await fetch(`${LOCAL_API_URL}${path}`, { ...init, headers });
    if (response.status !== 401 || attempt === 1) return response;
    localApiToken = null;
  }
  throw new Error('Local companion authentication failed.');
}

function readSetupPromptDismissed(): boolean {
  try {
    return localStorage.getItem(SETUP_PROMPT_KEY) === 'true';
  } catch (error) {
    console.error('Could not read the caption setup preference.', error);
    return false;
  }
}

function companionInstallerUrl(): string | null {
  const repository = import.meta.env.VITE_GITHUB_REPOSITORY;
  if (!repository) return null;
  const userAgent = navigator.userAgent.toLowerCase();
  if (userAgent.includes('mac os') || userAgent.includes('macintosh')) {
    return `https://github.com/${repository}/releases/latest`;
  }
  const asset = userAgent.includes('windows')
    ? 'ShadowLinguaCompanion-windows-x64-setup.exe'
    : userAgent.includes('linux')
      ? 'ShadowLinguaCompanion-linux-x64.deb'
      : null;
  return asset
    ? `https://github.com/${repository}/releases/latest/download/${asset}`
    : `https://github.com/${repository}/releases/latest`;
}

function readLearningData(): { data: StoredLearningData; error: string } {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return { data: EMPTY_LEARNING_DATA, error: '' };
    const parsed = JSON.parse(saved) as Partial<StoredLearningData> & { favorites?: unknown; subtitles?: unknown };
    const subtitles = Array.isArray(parsed.subtitles) ? parsed.subtitles.filter(isSubtitle) : EMPTY_LEARNING_DATA.subtitles;
    const favorites = Array.isArray(parsed.favorites)
      ? parsed.favorites.flatMap((favorite) => {
          if (typeof favorite === 'string') {
            const matchingSubtitle = subtitles.find((subtitle) => subtitle.id === favorite);
            return matchingSubtitle ? [matchingSubtitle] : [];
          }
          return isSubtitle(favorite) ? [favorite] : [];
        })
      : [];
    return {
      data: {
        ...EMPTY_LEARNING_DATA,
        ...parsed,
        preferences: { ...DEFAULT_PREFERENCES, ...parsed.preferences },
        subtitles,
        favorites,
      },
      error: '',
    };
  } catch (error) {
    console.error('Could not read saved ShadowLingua data.', error);
    return { data: EMPTY_LEARNING_DATA, error: 'Saved data could not be read. Your new changes will be saved normally.' };
  }
}

function isSubtitle(value: unknown): value is Subtitle {
  if (typeof value !== 'object' || value === null) return false;
  const subtitle = value as Record<string, unknown>;
  return typeof subtitle.id === 'string' && typeof subtitle.start === 'number' &&
    typeof subtitle.end === 'number' && typeof subtitle.original === 'string' &&
    typeof subtitle.translation === 'string' &&
    (subtitle.status === undefined || subtitle.status === 'interim' ||
      subtitle.status === 'pending' || subtitle.status === 'final');
}

function isGeneratedTrack(value: unknown): value is GeneratedSubtitleTrack {
  if (typeof value !== 'object' || value === null) return false;
  const track = value as Record<string, unknown>;
  return typeof track.id === 'string' &&
    typeof track.videoKey === 'string' &&
    typeof track.videoLabel === 'string' &&
    (track.sourceLanguage === 'en' || track.sourceLanguage === 'de') &&
    (track.mode === 'offline' || track.mode === 'cloud' || track.mode === 'live') &&
    typeof track.createdAt === 'string' &&
    Array.isArray(track.subtitles) &&
    track.subtitles.every(isSubtitle);
}

function isLiveCaptionRecord(value: unknown): value is LiveCaptionRecord {
  if (typeof value !== 'object' || value === null) return false;
  const caption = value as Record<string, unknown>;
  return typeof caption.id === 'string' &&
    typeof caption.start === 'number' && Number.isFinite(caption.start) &&
    typeof caption.end === 'number' && Number.isFinite(caption.end) &&
    typeof caption.audio_end === 'number' && Number.isFinite(caption.audio_end) &&
    typeof caption.original === 'string' &&
    typeof caption.translation === 'string' &&
    (caption.status === 'interim' || caption.status === 'pending' || caption.status === 'final');
}

function mergeLiveSubtitles(
  existing: Subtitle[],
  incoming: Subtitle[],
  chunkStart: number,
  replaceUnfinished: boolean,
): Subtitle[] {
  const merged = existing.filter(
    (subtitle) => subtitle.status === 'final' ||
      (replaceUnfinished
        ? subtitle.end < chunkStart - 0.25
        : !incoming.some((candidate) => candidate.id === subtitle.id)),
  );
  for (const subtitle of incoming) {
    const duplicate = merged.some((saved) => {
      if (saved.status !== 'final') return false;
      const overlap = Math.min(saved.end, subtitle.end) - Math.max(saved.start, subtitle.start);
      return overlap > 0.15 &&
        saved.original.toLocaleLowerCase().replace(/\s+/g, '') ===
          subtitle.original.toLocaleLowerCase().replace(/\s+/g, '');
    });
    if (!duplicate) merged.push(subtitle);
  }
  return merged.sort((left, right) => left.start - right.start);
}

function formatDelay(milliseconds: number | null): string {
  if (milliseconds === null) return 'waiting';
  return milliseconds < 1000
    ? `${Math.round(milliseconds)} ms`
    : `${(milliseconds / 1000).toFixed(1)} s`;
}

function waitForWebSocketOpen(socket: WebSocket, timeoutMs: number): Promise<boolean> {
  if (socket.readyState === WebSocket.OPEN) return Promise.resolve(true);
  if (socket.readyState !== WebSocket.CONNECTING) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (opened: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('close', onClose);
      resolve(opened);
    };
    const onOpen = () => finish(socket.readyState === WebSocket.OPEN);
    const onClose = () => finish(false);
    const timeout = window.setTimeout(() => finish(false), timeoutMs);
    socket.addEventListener('open', onOpen, { once: true });
    socket.addEventListener('close', onClose, { once: true });
  });
}

function readGeneratedTracks(): { tracks: GeneratedSubtitleTrack[]; error: string } {
  try {
    const saved = localStorage.getItem(GENERATED_TRACKS_KEY);
    if (!saved) return { tracks: [], error: '' };
    const parsed: unknown = JSON.parse(saved);
    if (!Array.isArray(parsed) || !parsed.every(isGeneratedTrack)) {
      throw new Error('Saved generated subtitle tracks have an invalid format.');
    }
    return { tracks: parsed, error: '' };
  } catch (error) {
    console.error('Could not read generated subtitle tracks.', error);
    return { tracks: [], error: 'Generated subtitle data could not be read.' };
  }
}

function readProcessingMode(): ProcessingMode {
  try {
    const mode = localStorage.getItem(PROCESSING_MODE_KEY);
    return mode === 'cloud' || mode === 'automatic' ? mode : 'offline';
  } catch (error) {
    console.error('Could not read the saved processing mode.', error);
    return 'offline';
  }
}

let youtubeApiPromise: Promise<void> | undefined;

function loadYouTubeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (youtubeApiPromise) return youtubeApiPromise;

  const pendingLoad = new Promise<void>((resolve, reject) => {
    const previousCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previousCallback?.();
      resolve();
    };
    let script = document.getElementById('youtube-iframe-api') as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement('script');
      script.id = 'youtube-iframe-api';
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = () => {
        script?.remove();
        reject(new Error('The YouTube player API could not be loaded.'));
      };
      document.head.appendChild(script);
    }
  });
  youtubeApiPromise = pendingLoad.catch((error: unknown) => {
    youtubeApiPromise = undefined;
    throw error;
  });
  return youtubeApiPromise;
}

function PlayerStage({
  source,
  onSnapshot,
  onController,
  onVideoElement,
  onSupportedRates,
  onError,
}: {
  source: VideoSource | null;
  onSnapshot: (snapshot: PlaybackSnapshot) => void;
  onController: (controller: PlaybackController | null) => void;
  onVideoElement: (video: HTMLVideoElement | null) => void;
  onSupportedRates: (rates: number[]) => void;
  onError: (message: string) => void;
}) {
  const youtubeMount = useRef<HTMLDivElement>(null);
  const videoElement = useRef<HTMLVideoElement>(null);
  const attachVideo = useCallback((video: HTMLVideoElement | null) => {
    videoElement.current = video;
    onVideoElement(video);
  }, [onVideoElement]);

  useEffect(() => {
    onController(null);
    onSnapshot(EMPTY_SNAPSHOT);
    if (!source) {
      onSupportedRates(PLAYBACK_RATES);
      return;
    }

    if (source.kind === 'local') {
      onSupportedRates(PLAYBACK_RATES);
      const video = videoElement.current;
      if (!video) return;
      const controller: PlaybackController = {
        play: () => {
          void video.play().catch((error: unknown) => onError(`Video could not play: ${String(error)}`));
        },
        pause: () => video.pause(),
        seek: (seconds) => {
          if (Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(seconds, video.duration));
        },
        setVolume: (volume) => {
          video.volume = Math.max(0, Math.min(1, volume));
        },
        setRate: (rate) => {
          video.playbackRate = rate;
        },
        getCurrentTime: () => video.currentTime || 0,
        getDuration: () => video.duration || 0,
        isReady: () => video.readyState >= 1,
      };
      const update = () =>
        onSnapshot({
          currentTime: video.currentTime || 0,
          duration: Number.isFinite(video.duration) ? video.duration : 0,
          paused: video.paused,
          ready: video.readyState >= 1,
        });
      const onReady = () => {
        onController(controller);
        update();
      };
      video.addEventListener('loadedmetadata', onReady);
      video.addEventListener('timeupdate', update);
      video.addEventListener('durationchange', update);
      video.addEventListener('play', update);
      video.addEventListener('pause', update);
      video.addEventListener('ended', update);
      if (video.readyState >= 1) onReady();
      return () => {
        video.pause();
        video.removeEventListener('loadedmetadata', onReady);
        video.removeEventListener('timeupdate', update);
        video.removeEventListener('durationchange', update);
        video.removeEventListener('play', update);
        video.removeEventListener('pause', update);
        video.removeEventListener('ended', update);
      };
    }

    let player: YouTubePlayer | null = null;
    let disposed = false;
    let timer: number | undefined;
    const initialize = async () => {
      try {
        await loadYouTubeApi();
        if (disposed || !youtubeMount.current || !window.YT) return;
        player = new window.YT.Player(youtubeMount.current, {
          videoId: source.videoId,
          playerVars: { rel: 0, playsinline: 1 },
          events: {
            onReady: ({ target }) => {
              const controller: PlaybackController = {
                play: () => target.playVideo(),
                pause: () => target.pauseVideo(),
                seek: (seconds) => target.seekTo(Math.max(0, Math.min(seconds, target.getDuration() || seconds)), true),
                setVolume: (volume) => target.setVolume(Math.round(Math.max(0, Math.min(1, volume)) * 100)),
                setRate: (rate) => target.setPlaybackRate(rate),
                getCurrentTime: () => target.getCurrentTime() || 0,
                getDuration: () => target.getDuration() || 0,
                isReady: () => target.getDuration() > 0,
              };
              onSupportedRates(target.getAvailablePlaybackRates());
              onController(controller);
              timer = window.setInterval(() => {
                onSnapshot({
                  currentTime: target.getCurrentTime() || 0,
                  duration: target.getDuration() || 0,
                  paused: target.getPlayerState() !== window.YT?.PlayerState.PLAYING,
                  ready: target.getDuration() > 0,
                });
              }, 250);
            },
            onStateChange: () => {
              if (!player) return;
              onSnapshot({
                currentTime: player.getCurrentTime() || 0,
                duration: player.getDuration() || 0,
                paused: player.getPlayerState() !== window.YT?.PlayerState.PLAYING,
                ready: player.getDuration() > 0,
              });
            },
            onError: ({ data }) => onError(`YouTube player reported error ${data}. Check the URL or video availability.`),
          },
        });
      } catch (error) {
        if (!disposed) onError(error instanceof Error ? error.message : 'The YouTube player could not be initialized.');
      }
    };
    void initialize();
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearInterval(timer);
      player?.destroy();
    };
  }, [source, onController, onError, onSnapshot, onSupportedRates]);

  if (!source) {
    return (
      <div className="empty-player">
        <div className="empty-play-mark">▶</div>
        <strong>Your next listening session starts here</strong>
        <span>Paste a YouTube link or open an MP4 / WebM file.</span>
        <span className="player-note">Local video speech can be captioned with the local AI service.</span>
      </div>
    );
  }
  return source.kind === 'youtube' ? (
    <div className="youtube-mount" ref={youtubeMount} aria-label={`YouTube video: ${source.label}`} />
  ) : (
    <video
      key={source.url}
      ref={attachVideo}
      className="local-video"
      src={source.url}
      playsInline
      onError={() => onError('This local video could not be opened. Try an MP4 or WebM file.')}
    />
  );
}

function App() {
  const [initial] = useState(readLearningData);
  const [initialGenerated] = useState(readGeneratedTracks);
  const [learning, setLearning] = useState(initial.data);
  const [storageError, setStorageError] = useState(initial.error);
  const [generatedTracks, setGeneratedTracks] = useState(initialGenerated.tracks);
  const [generatedStorageError, setGeneratedStorageError] = useState(initialGenerated.error);
  const [processingMode, setProcessingMode] = useState<ProcessingMode>(readProcessingMode);
  const [captionWorkflow, setCaptionWorkflow] = useState<CaptionWorkflow>('preprocess');
  const [apiHealth, setApiHealth] = useState<LocalApiHealth | null>(null);
  const [apiChecked, setApiChecked] = useState(false);
  const [setupPromptDismissed, setSetupPromptDismissed] = useState(readSetupPromptDismissed);
  const [isSetupPromptOpen, setIsSetupPromptOpen] = useState(false);
  const [modelInstallError, setModelInstallError] = useState('');
  const [selectedVideoFile, setSelectedVideoFile] = useState<File | null>(null);
  const [activeTrackId, setActiveTrackId] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isLiveActive, setIsLiveActive] = useState(false);
  const [liveStatus, setLiveStatus] = useState('Choose a local MP4/WebM, then start live captions.');
  const [liveOriginalDelayMs, setLiveOriginalDelayMs] = useState<number | null>(null);
  const [livePersianDelayMs, setLivePersianDelayMs] = useState<number | null>(null);
  const [source, setSource] = useState<VideoSource | null>(null);
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [supportedRates, setSupportedRates] = useState<number[]>(PLAYBACK_RATES);
  const [snapshot, setSnapshot] = useState(EMPTY_SNAPSHOT);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('transcript');
  const [message, setMessage] = useState('');
  const [abRange, setAbRange] = useState<{ a: number; b: number | null }>({ a: 0, b: null });
  const [loopAB, setLoopAB] = useState(false);
  const [abMarking, setAbMarking] = useState(false);
  const [translationCues, setTranslationCues] = useState<Subtitle[] | null>(null);
  const [vocabularyInput, setVocabularyInput] = useState('');
  const [practicePause, setPracticePause] = useState(false);
  const [mobileSection, setMobileSection] = useState<'player' | 'library'>('player');

  const playerController = useRef<PlaybackController | null>(null);
  const localVideoElement = useRef<HTMLVideoElement | null>(null);
  const liveCaptureRef = useRef<LiveAudioCapture | null>(null);
  const liveCaptureVideoRef = useRef<HTMLVideoElement | null>(null);
  const liveSocketRef = useRef<WebSocket | null>(null);
  const liveGenerationRef = useRef(0);
  const liveTrackIdRef = useRef<string | null>(null);
  const livePendingChunksRef = useRef<QueuedLiveChunk[]>([]);
  const liveChunkTimingsRef = useRef(new Map<string, LiveChunkTiming>());
  const liveStopAckRef = useRef<(() => void) | null>(null);
  const liveOriginalDelaysRef = useRef<number[]>([]);
  const livePersianDelaysRef = useRef<number[]>([]);
  const onLiveChunkRef = useRef<(chunk: CapturedAudioChunk) => void>(() => undefined);
  const onLiveEventRef = useRef<(event: LiveCaptureEvent) => void>(() => undefined);
  const stageRef = useRef<HTMLDivElement>(null);
  const timeoutRef = useRef<number | undefined>(undefined);
  const lastTimeRef = useRef(0);
  const latestSnapshot = useRef(snapshot);
  const localObjectUrl = useRef<string | null>(null);
  const sourceKey = source?.kind === 'youtube' ? `youtube:${source.videoId}` : source?.key ?? '';
  const activeGeneratedTrack = generatedTracks.find((track) => track.id === activeTrackId) ?? null;
  const hasDemoSubtitles = !activeGeneratedTrack && learning.subtitles.length > 0 &&
    learning.subtitles.every((subtitle) => DEMO_SUBTITLE_IDS.has(subtitle.id));
  const usingDemoSubtitles = captionWorkflow !== 'live' && hasDemoSubtitles;
  const activeSubtitles = captionWorkflow === 'live' && hasDemoSubtitles
    ? []
    : activeGeneratedTrack?.subtitles ?? learning.subtitles;

  const updatePreference = useCallback(<K extends keyof Preferences>(key: K, value: Preferences[K]) => {
    if ((key === 'pauseAfterSegment' || key === 'listenRepeat') && value === false) {
      if (timeoutRef.current !== undefined) window.clearTimeout(timeoutRef.current);
      setPracticePause(false);
      playerController.current?.play();
    }
    setLearning((current) => ({
      ...current,
      preferences: { ...current.preferences, [key]: value },
    }));
  }, []);

  const onSnapshot = useCallback((next: PlaybackSnapshot) => {
    latestSnapshot.current = next;
    setSnapshot(next);
  }, []);
  const onController = useCallback((controller: PlaybackController | null) => {
    playerController.current = controller;
  }, []);
  const onVideoElement = useCallback((video: HTMLVideoElement | null) => {
    if (
      !video &&
      liveCaptureRef.current &&
      liveCaptureVideoRef.current === localVideoElement.current
    ) {
      const capture = liveCaptureRef.current;
      liveCaptureRef.current = null;
      liveCaptureVideoRef.current = null;
      void capture.dispose();
    }
    localVideoElement.current = video;
  }, []);
  const onSupportedRates = useCallback((rates: number[]) => setSupportedRates(rates), []);
  const showMessage = useCallback((text: string) => {
    setMessage(text);
    window.setTimeout(() => setMessage((current) => (current === text ? '' : current)), 5000);
  }, []);
  const onPlayerError = useCallback((text: string) => showMessage(text), [showMessage]);

  useEffect(() => {
    document.documentElement.dataset.theme = learning.preferences.theme;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(learning));
      setStorageError('');
    } catch (error) {
      console.error('Could not save ShadowLingua data.', error);
      setStorageError('Your browser could not save changes. Check its local storage settings or available space.');
    }
  }, [learning]);

  useEffect(() => {
    if (initialGenerated.error) return;
    try {
      localStorage.setItem(GENERATED_TRACKS_KEY, JSON.stringify(generatedTracks));
      setGeneratedStorageError('');
    } catch (error) {
      console.error('Could not save generated subtitle tracks.', error);
      setGeneratedStorageError('Generated subtitles could not be saved. Check local storage space.');
    }
  }, [generatedTracks, initialGenerated.error]);

  useEffect(() => {
    try {
      localStorage.setItem(PROCESSING_MODE_KEY, processingMode);
    } catch (error) {
      console.error('Could not save the processing mode.', error);
      setGeneratedStorageError('The processing mode could not be saved in local storage.');
    }
  }, [processingMode]);

  useEffect(() => {
    let cancelled = false;
    let backendWasConnected = false;
    const checkApi = async () => {
      try {
        const response = await fetchLocalApi('/api/health');
        if (!response.ok) throw new Error(`Backend responded with HTTP ${response.status}.`);
        const health = await response.json() as LocalApiHealth;
        backendWasConnected = true;
        if (!cancelled) {
          setApiChecked(true);
          setApiHealth((current) => current &&
            current.offline_ready === health.offline_ready &&
            current.offline_models.whisper === health.offline_models.whisper &&
            current.offline_models.translation === health.offline_models.translation &&
            current.cloud_configured === health.cloud_configured &&
            current.model_installation.status === health.model_installation.status &&
            current.model_installation.error === health.model_installation.error
            ? current
            : health);
        }
      } catch (error) {
        if (!cancelled) {
          setApiChecked(true);
          if (backendWasConnected) console.warn('Local caption backend became unavailable.', error);
          backendWasConnected = false;
          setApiHealth(null);
        }
      }
    };
    void checkApi();
    const timer = window.setInterval(() => void checkApi(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!apiChecked || setupPromptDismissed) return;
    if (apiHealth?.offline_ready) setIsSetupPromptOpen(false);
    else setIsSetupPromptOpen(true);
  }, [apiChecked, apiHealth, setupPromptDismissed]);

  useEffect(() => {
    lastTimeRef.current = 0;
    latestSnapshot.current = EMPTY_SNAPSHOT;
    setSnapshot(EMPTY_SNAPSHOT);
    setSupportedRates(source?.kind === 'local' || !source ? PLAYBACK_RATES : []);
    if (timeoutRef.current !== undefined) window.clearTimeout(timeoutRef.current);
    setPracticePause(false);
  }, [sourceKey]);

  useEffect(() => {
    const matchingTrack = generatedTracks.find((track) => track.videoKey === sourceKey);
    setActiveTrackId(matchingTrack?.id ?? null);
    liveTrackIdRef.current = generatedTracks.find(
      (track) => track.videoKey === sourceKey && track.mode === 'live',
    )?.id ?? null;
  }, [sourceKey, generatedTracks]);

  useEffect(() => () => {
    liveGenerationRef.current += 1;
    livePendingChunksRef.current = [];
    liveChunkTimingsRef.current.clear();
    liveSocketRef.current?.close(1000, 'Video source changed');
    liveSocketRef.current = null;
    const capture = liveCaptureRef.current;
    liveCaptureRef.current = null;
    liveCaptureVideoRef.current = null;
    if (capture) void capture.dispose();
  }, [sourceKey]);

  useEffect(() => {
    if (source?.kind !== 'youtube' || !supportedRates.length || supportedRates.includes(learning.preferences.playbackRate)) return;
    const nearestRate = supportedRates.reduce((closest, candidate) =>
      Math.abs(candidate - learning.preferences.playbackRate) < Math.abs(closest - learning.preferences.playbackRate)
        ? candidate
        : closest,
    );
    updatePreference('playbackRate', nearestRate);
    showMessage(`This YouTube video does not support ${learning.preferences.playbackRate}×. Switched to ${nearestRate}×.`);
  }, [source?.kind, supportedRates, learning.preferences.playbackRate, updatePreference, showMessage]);

  useEffect(() => {
    if (!snapshot.ready || !playerController.current) return;
    playerController.current.setVolume(learning.preferences.volume);
    playerController.current.setRate(learning.preferences.playbackRate);
  }, [snapshot.ready, learning.preferences.volume, learning.preferences.playbackRate]);

  useEffect(() => {
    if (!sourceKey || !snapshot.ready) return;
    const savedPosition = learning.positions[sourceKey];
    if (savedPosition && savedPosition > 1 && playerController.current) {
      playerController.current.seek(savedPosition);
      setLearning((current) => ({
        ...current,
        positions: { ...current.positions, [sourceKey]: 0 },
      }));
    }
  }, [sourceKey, snapshot.ready]);

  useEffect(() => {
    if (!sourceKey) return;
    const timer = window.setInterval(() => {
      const current = latestSnapshot.current.currentTime;
      if (current < 1) return;
      setLearning((data) => ({
        ...data,
        positions: { ...data.positions, [sourceKey]: current },
      }));
    }, 3000);
    return () => window.clearInterval(timer);
  }, [sourceKey]);

  useEffect(
    () => () => {
      if (localObjectUrl.current) URL.revokeObjectURL(localObjectUrl.current);
      if (timeoutRef.current !== undefined) window.clearTimeout(timeoutRef.current);
    },
    [],
  );

  const activeIndex = useMemo(
    () => activeSubtitles.findIndex((subtitle) => snapshot.currentTime >= subtitle.start && snapshot.currentTime < subtitle.end),
    [activeSubtitles, snapshot.currentTime],
  );
  const activeSubtitle = activeIndex >= 0 ? activeSubtitles[activeIndex] : null;
  useEffect(() => {
    const controller = playerController.current;
    const current = snapshot.currentTime;
    const previous = lastTimeRef.current;
    const prefs = learning.preferences;
    if (current > previous && controller) {
      const completed = activeSubtitles.find((subtitle) =>
        subtitle.status !== 'interim' && previous < subtitle.end && current >= subtitle.end,
      );
      if (completed && (prefs.pauseAfterSegment || prefs.listenRepeat)) {
        controller.pause();
        setPracticePause(true);
        if (timeoutRef.current !== undefined) window.clearTimeout(timeoutRef.current);
        timeoutRef.current = window.setTimeout(() => {
          setPracticePause(false);
          if (prefs.listenRepeat) controller.seek(completed.start);
          controller.play();
        }, prefs.pauseSeconds * 1000);
      }
      if (loopAB && abRange.b !== null && current >= abRange.b && abRange.b > abRange.a) {
        controller.seek(abRange.a);
      }
    }
    lastTimeRef.current = current;
  }, [
    snapshot.currentTime,
    learning.preferences,
    activeSubtitles,
    loopAB,
    abRange.a,
    abRange.b,
  ]);

  function loadYouTube(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const videoId = parseYouTubeId(youtubeUrl);
    if (!videoId || !/^[\w-]{11}$/.test(videoId)) {
      showMessage('That does not look like a valid YouTube video link.');
      return;
    }
    void stopLiveCaptions(false);
    setSelectedVideoFile(null);
    setSource({ kind: 'youtube', videoId, label: `YouTube · ${videoId}` });
    setYoutubeUrl('');
  }

  function loadLocalVideo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!['video/mp4', 'video/webm'].includes(file.type) && !/\.(mp4|webm)$/i.test(file.name)) {
      showMessage('Choose a local MP4 or WebM video file.');
      event.target.value = '';
      return;
    }
    void stopLiveCaptions(false);
    if (localObjectUrl.current) URL.revokeObjectURL(localObjectUrl.current);
    const url = URL.createObjectURL(file);
    localObjectUrl.current = url;
    setSelectedVideoFile(file);
    setSource({ kind: 'local', url, label: file.name, key: `${file.name}:${file.size}:${file.lastModified}` });
    event.target.value = '';
  }

  async function requestCaptions(mode: ProcessingMode, cloudConsent: boolean): Promise<CaptionProcessingResponse> {
    if (!selectedVideoFile) throw new Error('Choose a local MP4 or WebM video first.');
    const form = new FormData();
    form.append('video', selectedVideoFile);
    form.append('mode', mode);
    form.append('explicit_cloud_consent', String(cloudConsent));
    const response = await fetchLocalApi('/api/captions', {
      method: 'POST',
      body: form,
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      throw new Error(`Caption backend returned an unreadable response (HTTP ${response.status}).`);
    }
    if (!response.ok) {
      const detail = typeof payload === 'object' && payload !== null
        ? (payload as { detail?: unknown }).detail
        : undefined;
      const detailObject = typeof detail === 'object' && detail !== null
        ? detail as { code?: unknown; message?: unknown }
        : undefined;
      const messageText = typeof detail === 'string'
        ? detail
        : typeof detailObject?.message === 'string'
          ? detailObject.message
          : `Caption processing failed (HTTP ${response.status}).`;
      throw new CaptionRequestError(messageText, typeof detailObject?.code === 'string' ? detailObject.code : undefined);
    }
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('Caption backend returned an invalid response.');
    }
    const result = payload as CaptionProcessingResponse;
    if (
      !Array.isArray(result.subtitles) ||
      !result.subtitles.every(isSubtitle) ||
      (result.source_language !== 'en' && result.source_language !== 'de') ||
      (result.mode !== 'offline' && result.mode !== 'cloud')
    ) {
      throw new Error('Caption backend returned an invalid subtitle track.');
    }
    return result;
  }

  async function startModelInstallation() {
    setModelInstallError('');
    try {
      const response = await fetchLocalApi('/api/models/install', {
        method: 'POST',
      });
      const payload = await response.json() as { status?: unknown; error?: unknown };
      if (!response.ok) {
        const error = typeof payload.error === 'string' ? payload.error : `Model setup failed (HTTP ${response.status}).`;
        throw new Error(error);
      }
    } catch (error) {
      console.error('Could not start local model setup.', error);
      setModelInstallError(error instanceof Error ? error.message : 'Could not start the model download.');
    }
  }

  function dismissSetupPrompt() {
    setIsSetupPromptOpen(false);
    setSetupPromptDismissed(true);
    try {
      localStorage.setItem(SETUP_PROMPT_KEY, 'true');
    } catch (error) {
      console.error('Could not save the caption setup preference.', error);
    }
  }

  async function generateCaptions() {
    if (!selectedVideoFile) {
      showMessage('Automatic captions currently need a local MP4 or WebM file.');
      return;
    }
    if (!apiHealth) {
      showMessage('The local caption backend is unavailable. Start it using the setup instructions.');
      return;
    }
    let cloudConsent = false;
    if (processingMode === 'cloud') {
      if (!apiHealth.cloud_configured) {
        showMessage('Azure is not configured on this backend. No video was sent.');
        return;
      }
      cloudConsent = window.confirm('This will send audio from this video to Azure AI Speech and Azure Translator. Continue?');
      if (!cloudConsent) return;
    }

    setIsProcessing(true);
    try {
      let result: CaptionProcessingResponse;
      try {
        result = await requestCaptions(processingMode, cloudConsent);
      } catch (error) {
        if (
          error instanceof CaptionRequestError &&
          error.code === 'offline_models_missing' &&
          processingMode === 'automatic' &&
          apiHealth.cloud_configured
        ) {
          const approved = window.confirm('Offline models are unavailable. Automatic mode will send this video’s audio to Azure only if you approve. Continue with cloud processing?');
          if (!approved) {
            showMessage('Offline models are not installed. No cloud request was made.');
            return;
          }
          result = await requestCaptions('cloud', true);
        } else {
          throw error;
        }
      }
      const track: GeneratedSubtitleTrack = {
        id: crypto.randomUUID(),
        videoKey: sourceKey,
        videoLabel: selectedVideoFile.name,
        sourceLanguage: result.source_language,
        mode: result.mode,
        createdAt: new Date().toISOString(),
        subtitles: result.subtitles,
      };
      setGeneratedTracks((tracks) => [track, ...tracks]);
      setActiveTrackId(track.id);
      setSidebarTab('transcript');
      showMessage(`Generated ${track.subtitles.length} ${result.source_language === 'en' ? 'English' : 'German'}–Persian captions using ${result.mode} processing.`);
    } catch (error) {
      showMessage(error instanceof Error ? error.message : 'Caption generation failed.');
    } finally {
      setIsProcessing(false);
    }
  }

  function saveLiveCaptions(
    videoKey: string,
    videoLabel: string,
    language: 'en' | 'de',
    incoming: Subtitle[],
    chunkStart: number,
    replaceUnfinished: boolean,
  ) {
    if (!incoming.length) return;
    const trackId = liveTrackIdRef.current ??
      generatedTracks.find((track) => track.videoKey === videoKey && track.mode === 'live')?.id ??
      crypto.randomUUID();
    liveTrackIdRef.current = trackId;
    setGeneratedTracks((tracks) => {
      const existing = tracks.find((track) => track.id === trackId);
      const track: GeneratedSubtitleTrack = {
        id: trackId,
        videoKey,
        videoLabel,
        sourceLanguage: existing?.sourceLanguage ?? language,
        mode: 'live',
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        subtitles: mergeLiveSubtitles(
          existing?.subtitles ?? [],
          incoming,
          chunkStart,
          replaceUnfinished,
        ),
      };
      return [track, ...tracks.filter((saved) => saved.id !== trackId)];
    });
    setActiveTrackId(trackId);
  }

  function sendLiveChunk(queued: QueuedLiveChunk) {
    const socket = liveSocketRef.current;
    if (
      !socket ||
      socket.readyState !== WebSocket.OPEN ||
      queued.generation !== liveGenerationRef.current
    ) return;
    if (socket.bufferedAmount > 2_000_000) {
      setLiveStatus('Local processing is behind; an audio chunk was skipped.');
      return;
    }
    const { chunk, chunkId, generation } = queued;
    const startTime = Math.max(
      0,
      chunk.mediaEnd - chunk.durationSeconds * chunk.playbackRate,
    );
    liveChunkTimingsRef.current.set(chunkId, {
      durationSeconds: chunk.durationSeconds,
      overlapSeconds: chunk.overlapSeconds,
      capturedAt: chunk.capturedAt,
    });
    socket.send(JSON.stringify({
      type: 'chunk',
      chunk_id: chunkId,
      generation,
      sample_rate: LIVE_SAMPLE_RATE,
      start_time: startTime,
      playback_rate: chunk.playbackRate,
      overlap_seconds: chunk.overlapSeconds,
      duration_seconds: chunk.durationSeconds,
      final_chunk: chunk.finalChunk,
    }));
    socket.send(chunk.samples.buffer);
  }

  function handleLiveChunk(chunk: CapturedAudioChunk) {
    const queued = {
      chunkId: crypto.randomUUID(),
      generation: liveGenerationRef.current,
      chunk,
    };
    const socket = liveSocketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      sendLiveChunk(queued);
      return;
    }
    const pending = livePendingChunksRef.current;
    pending.push(queued);
    if (pending.length > 2) {
      pending.shift();
      setLiveStatus('Waiting for the local backend; an old audio chunk was dropped.');
    }
  }

  function handleLiveCaptureEvent(event: LiveCaptureEvent) {
    if (!liveSocketRef.current) return;
    if (event === 'seeking') {
      liveGenerationRef.current += 1;
      livePendingChunksRef.current = [];
      liveChunkTimingsRef.current.clear();
      const generation = liveGenerationRef.current;
      if (liveSocketRef.current.readyState === WebSocket.OPEN) {
        liveSocketRef.current.send(JSON.stringify({ type: 'seek', generation }));
      }
      const trackId = liveTrackIdRef.current;
      if (trackId) {
        setGeneratedTracks((tracks) => tracks.map((track) => track.id === trackId
          ? { ...track, subtitles: track.subtitles.filter((subtitle) => subtitle.status === 'final') }
          : track));
      }
      setLiveStatus('Seeking · outdated chunk results are being discarded.');
    } else if (event === 'seeked') {
      setLiveStatus('Listening · local-only English/German captions.');
    } else {
      setLiveStatus('Video ended · finalizing the last local audio chunk.');
    }
  }

  function handleLiveSocketMessage(
    event: MessageEvent,
    videoKey: string,
    videoLabel: string,
  ) {
    if (typeof event.data !== 'string') return;
    let payload: unknown;
    try {
      payload = JSON.parse(event.data);
    } catch (error) {
      console.error('The live caption backend sent invalid JSON.', error);
      setLiveStatus('The local caption backend sent an invalid response.');
      return;
    }
    if (typeof payload !== 'object' || payload === null) return;
    const messagePayload = payload as Record<string, unknown>;
    if (
      typeof messagePayload.generation === 'number' &&
      messagePayload.generation !== liveGenerationRef.current
    ) return;

    if (messagePayload.type === 'status') {
      const status = messagePayload.status;
      if (status === 'stopped') {
        liveStopAckRef.current?.();
        return;
      }
      setLiveStatus(status === 'warming'
        ? 'Loading offline models while video playback continues.'
        : status === 'transcribing'
          ? 'Transcribing the latest audio chunk locally…'
          : 'Listening · local-only English/German captions.');
      return;
    }
    if (messagePayload.type === 'backpressure') {
      setLiveStatus(typeof messagePayload.message === 'string'
        ? messagePayload.message
        : 'Local processing is behind; captions may lag.');
      return;
    }
    if (messagePayload.type === 'error' || messagePayload.type === 'unsupported_language') {
      if (typeof messagePayload.chunk_id === 'string') {
        liveChunkTimingsRef.current.delete(messagePayload.chunk_id);
      }
      const errorMessage = typeof messagePayload.message === 'string'
        ? messagePayload.message
        : 'Live caption processing failed.';
      setLiveStatus(errorMessage);
      showMessage(errorMessage);
      return;
    }

    const chunkId = typeof messagePayload.chunk_id === 'string'
      ? messagePayload.chunk_id
      : '';
    const timing = liveChunkTimingsRef.current.get(chunkId);
    const captions = Array.isArray(messagePayload.captions)
      ? messagePayload.captions.filter(isLiveCaptionRecord)
      : [];
    const language = messagePayload.language === 'de' ? 'de' : messagePayload.language === 'en' ? 'en' : null;
    const chunkStart = typeof messagePayload.chunk_start === 'number'
      ? messagePayload.chunk_start
      : 0;
    if ((messagePayload.type === 'partial' || messagePayload.type === 'final') && language) {
      const subtitles: Subtitle[] = captions.map((caption) => ({
        id: caption.id,
        start: caption.start,
        end: caption.end,
        original: caption.original,
        translation: caption.translation,
        status: caption.status,
      }));
      saveLiveCaptions(
        videoKey,
        videoLabel,
        language,
        subtitles,
        chunkStart,
        messagePayload.type === 'partial',
      );

      if (timing && captions.length) {
        const latestCaption = captions.reduce((latest, caption) =>
          caption.audio_end > latest.audio_end ? caption : latest,
        );
        const delayMs = Math.max(
          0,
          performance.now() - timing.capturedAt +
            (timing.durationSeconds - latestCaption.audio_end) * 1000,
        );
        if (messagePayload.type === 'partial') {
          liveOriginalDelaysRef.current = [...liveOriginalDelaysRef.current, delayMs].slice(-5);
          setLiveOriginalDelayMs(
            liveOriginalDelaysRef.current.reduce((sum, value) => sum + value, 0) /
              liveOriginalDelaysRef.current.length,
          );
        } else {
          livePersianDelaysRef.current = [...livePersianDelaysRef.current, delayMs].slice(-5);
          setLivePersianDelayMs(
            livePersianDelaysRef.current.reduce((sum, value) => sum + value, 0) /
              livePersianDelaysRef.current.length,
          );
        }
      }
      setLiveStatus(messagePayload.type === 'partial'
        ? 'Speech recognized · Persian translation is processing locally.'
        : 'Listening · local-only English/German captions.');
      if (messagePayload.type === 'final') liveChunkTimingsRef.current.delete(chunkId);
      return;
    }
    if (messagePayload.type === 'chunk_done') {
      liveChunkTimingsRef.current.delete(chunkId);
      setLiveStatus('Listening · no finalized speech in the latest chunk.');
    }
  }

  async function startLiveCaptions() {
    if (source?.kind !== 'local' || !selectedVideoFile) {
      showMessage('Live Captions currently require a local MP4 or WebM video.');
      return;
    }
    if (!apiHealth?.offline_ready) {
      showMessage('Live Captions need the local Whisper and Persian translation models.');
      return;
    }
    if (liveSocketRef.current && liveSocketRef.current.readyState < WebSocket.CLOSING) return;
    const video = localVideoElement.current;
    if (!video) {
      showMessage('The local video player is not ready yet.');
      return;
    }
    let authToken: string;
    try {
      authToken = await acquireLocalApiToken();
    } catch (error) {
      setLiveStatus(`Could not authenticate with the local caption service: ${String(error)}`);
      showMessage(`Could not authenticate with the local caption service: ${String(error)}`);
      return;
    }

    liveGenerationRef.current = 0;
    livePendingChunksRef.current = [];
    liveChunkTimingsRef.current.clear();
    liveOriginalDelaysRef.current = [];
    livePersianDelaysRef.current = [];
    setLiveOriginalDelayMs(null);
    setLivePersianDelayMs(null);
    setCaptionWorkflow('live');
    setSidebarTab('transcript');
    setLiveStatus('Starting playback and connecting to the local caption service…');
    setIsLiveActive(true);
    void video.play().catch((error: unknown) => {
      setLiveStatus(`Video could not play: ${String(error)}`);
      showMessage(`Video could not play: ${String(error)}`);
    });

    let socket: WebSocket;
    try {
      socket = new WebSocket(
        `ws://127.0.0.1:8000/api/live-captions?access_token=${encodeURIComponent(authToken)}`,
      );
    } catch (error) {
      setIsLiveActive(false);
      setLiveStatus(`Could not connect to the local caption service: ${String(error)}`);
      return;
    }
    socket.binaryType = 'arraybuffer';
    liveSocketRef.current = socket;
    const videoKey = source.key;
    const videoLabel = selectedVideoFile.name;
    socket.onopen = () => {
      if (liveSocketRef.current !== socket) return;
      socket.send(JSON.stringify({
        type: 'start',
        generation: liveGenerationRef.current,
        sample_rate: LIVE_SAMPLE_RATE,
      }));
      const pending = livePendingChunksRef.current;
      livePendingChunksRef.current = [];
      for (const queued of pending) sendLiveChunk(queued);
      setLiveStatus('Loading offline models while video playback continues.');
    };
    socket.onmessage = (event) => {
      if (liveSocketRef.current === socket) {
        handleLiveSocketMessage(event, videoKey, videoLabel);
      }
    };
    socket.onerror = () => {
      if (liveSocketRef.current !== socket) return;
      setLiveStatus('Could not reach the local live caption service.');
      showMessage('Live Captions could not connect. Check that the local backend is running.');
      setIsLiveActive(false);
      void liveCaptureRef.current?.stop(false);
      liveSocketRef.current = null;
      socket.close();
    };
    socket.onclose = () => {
      if (liveSocketRef.current !== socket) return;
      liveStopAckRef.current?.();
      liveSocketRef.current = null;
      livePendingChunksRef.current = [];
      setIsLiveActive(false);
      setLiveStatus('Live caption connection closed.');
    };

    onLiveChunkRef.current = handleLiveChunk;
    onLiveEventRef.current = handleLiveCaptureEvent;
    try {
      if (liveCaptureVideoRef.current !== video) {
        if (liveCaptureRef.current) await liveCaptureRef.current.dispose();
        liveCaptureRef.current = new LiveAudioCapture(
          video,
          (chunk) => onLiveChunkRef.current(chunk),
          (event) => onLiveEventRef.current(event),
        );
        liveCaptureVideoRef.current = video;
      }
      const capture = liveCaptureRef.current;
      if (!capture) throw new Error('The audio capture controller could not be created.');
      await capture.start();
      if (video.paused) void video.play();
    } catch (error) {
      if (liveSocketRef.current === socket) liveSocketRef.current = null;
      socket.close();
      setIsLiveActive(false);
      setLiveStatus(`Audio capture could not start: ${String(error)}`);
      showMessage(`Live audio capture could not start: ${String(error)}`);
    }
  }

  async function stopLiveCaptions(flush = true) {
    const socket = liveSocketRef.current;
    const capture = liveCaptureRef.current;
    if (!socket && !isLiveActive) return;
    setLiveStatus(flush ? 'Finalizing the last local audio chunk…' : 'Stopping live audio capture…');
    try {
      await capture?.stop(flush);
    } catch (error) {
      console.error('Could not flush the final live audio chunk.', error);
    }
    if (flush && socket && await waitForWebSocketOpen(socket, 5000)) {
      const stopped = new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeout);
          liveStopAckRef.current = null;
          resolve();
        };
        const timeout = window.setTimeout(finish, 15_000);
        liveStopAckRef.current = finish;
      });
      socket.send(JSON.stringify({ type: 'stop' }));
      await stopped;
    }
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'Live captions stopped');
    if (liveSocketRef.current === socket) liveSocketRef.current = null;
    livePendingChunksRef.current = [];
    liveChunkTimingsRef.current.clear();
    setIsLiveActive(false);
    setLiveStatus(flush
      ? 'Live captions stopped. Saved captions remain available.'
      : 'Live captions stopped.');
  }

  function selectCaptionWorkflow(workflow: CaptionWorkflow) {
    setCaptionWorkflow(workflow);
    if (workflow === 'preprocess' && isLiveActive) void stopLiveCaptions();
  }

  async function importOriginal(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = parseSubtitleFile(await file.text(), file.name);
      const paired = parsed.map((subtitle, index) => ({
        ...subtitle,
        translation: translationCues?.[index]?.original ?? '',
      }));
      setActiveTrackId(null);
      setLearning((data) => ({ ...data, subtitles: paired }));
      showMessage(`Imported ${paired.length} original subtitle cues from ${file.name}.`);
    } catch (error) {
      showMessage(error instanceof Error ? error.message : 'Could not import this subtitle file.');
    }
  }

  async function importTranslation(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = parseSubtitleFile(await file.text(), file.name);
      setTranslationCues(parsed);
      if (!activeSubtitles.length) {
        showMessage('Import the original subtitle file first, then import its Persian translation.');
        return;
      }
      if (activeGeneratedTrack) {
        setGeneratedTracks((tracks) => tracks.map((track) => track.id === activeGeneratedTrack.id
          ? {
              ...track,
              subtitles: track.subtitles.map((subtitle, index) => ({
                ...subtitle,
                translation: parsed[index]?.original ?? '',
              })),
            }
          : track));
      } else {
        setLearning((data) => ({
          ...data,
          subtitles: data.subtitles.map((subtitle, index) => ({
            ...subtitle,
            translation: parsed[index]?.original ?? '',
          })),
        }));
      }
      showMessage(`Paired ${Math.min(parsed.length, activeSubtitles.length)} translation cues by order.`);
    } catch (error) {
      showMessage(error instanceof Error ? error.message : 'Could not import this subtitle file.');
    }
  }

  function toggleFavorite(subtitle: Subtitle) {
    setLearning((data) => ({
      ...data,
      favorites: data.favorites.some((favorite) => favorite.id === subtitle.id)
        ? data.favorites.filter((favorite) => favorite.id !== subtitle.id)
        : [...data.favorites, subtitle],
    }));
  }

  function updateTranslation(subtitleId: string, translation: string) {
    if (activeGeneratedTrack) {
      setGeneratedTracks((tracks) => tracks.map((track) => track.id === activeGeneratedTrack.id
        ? { ...track, subtitles: track.subtitles.map((subtitle) => subtitle.id === subtitleId ? { ...subtitle, translation } : subtitle) }
        : track));
    }
    setLearning((data) => ({
      ...data,
      subtitles: activeGeneratedTrack
        ? data.subtitles
        : data.subtitles.map((subtitle) => subtitle.id === subtitleId ? { ...subtitle, translation } : subtitle),
      favorites: data.favorites.map((subtitle) => subtitle.id === subtitleId ? { ...subtitle, translation } : subtitle),
    }));
  }

  function updateOriginal(subtitleId: string, original: string) {
    if (activeGeneratedTrack) {
      setGeneratedTracks((tracks) => tracks.map((track) => track.id === activeGeneratedTrack.id
        ? { ...track, subtitles: track.subtitles.map((subtitle) => subtitle.id === subtitleId ? { ...subtitle, original } : subtitle) }
        : track));
    }
    setLearning((data) => ({
      ...data,
      subtitles: activeGeneratedTrack
        ? data.subtitles
        : data.subtitles.map((subtitle) => subtitle.id === subtitleId ? { ...subtitle, original } : subtitle),
      favorites: data.favorites.map((subtitle) => subtitle.id === subtitleId ? { ...subtitle, original } : subtitle),
    }));
  }

  function seekTo(seconds: number) {
    if (timeoutRef.current !== undefined) window.clearTimeout(timeoutRef.current);
    setPracticePause(false);
    playerController.current?.seek(seconds);
  }

  function jumpSentence(offset: number) {
    if (!activeSubtitles.length) return;
    const targetIndex = Math.max(0, Math.min(activeSubtitles.length - 1, (activeIndex < 0 ? 0 : activeIndex) + offset));
    seekTo(activeSubtitles[targetIndex].start);
  }

  function addVocabulary(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const word = vocabularyInput.trim();
    if (!word || learning.vocabulary.includes(word)) return;
    setLearning((data) => ({ ...data, vocabulary: [...data.vocabulary, word] }));
    setVocabularyInput('');
  }

  function updateProgress(value: number) {
    playerController.current?.seek(value);
  }

  function changeSpeed(value: string) {
    const rate = Number(value);
    updatePreference('playbackRate', rate);
    playerController.current?.setRate(rate);
  }

  function setPauseDuration(value: string) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 15) {
      showMessage('Pause duration must be between 0 and 15 seconds.');
      return;
    }
    updatePreference('pauseSeconds', seconds);
  }

  function selectDemoSubtitles(subtitles: Subtitle[]) {
    setActiveTrackId(null);
    setLearning((data) => ({ ...data, subtitles }));
    setTranslationCues(null);
    showMessage('Loaded clearly labeled sample subtitle pairs. They are not from a video.');
  }

  const saveCurrentPosition = () => {
    if (!sourceKey || snapshot.currentTime < 1) return;
    setLearning((data) => ({
      ...data,
      positions: { ...data.positions, [sourceKey]: snapshot.currentTime },
    }));
  };

  const installerUrl = companionInstallerUrl();

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="ShadowLingua home">
          <span className="brand-mark">S<span>.</span></span>
          <span className="brand-copy"><strong>shadow<span>lingua</span></strong><small>VIDEO SHADOWING STUDIO</small></span>
        </a>
        <div className="topbar-center"><span className="status-dot" /> YOUR PERSONAL LANGUAGE STUDIO</div>
        <div className="topbar-actions">
          <span className="session-counter"><span className="tiny-star">✳</span>{learning.completedSessions} sessions</span>
          <button
            className="icon-button theme-button"
            type="button"
            aria-label="Toggle color theme"
            title="Toggle theme"
            onClick={() => updatePreference('theme', learning.preferences.theme === 'dark' ? 'light' : 'dark')}
          >
            {learning.preferences.theme === 'dark' ? '☼' : '◐'}
          </button>
          <div className="avatar">S</div>
        </div>
      </header>

      <div className="workspace">
        <nav className="mobile-tabs" aria-label="Workspace sections">
          <button className={mobileSection === 'player' ? 'selected' : ''} onClick={() => setMobileSection('player')}>Studio</button>
          <button className={mobileSection === 'library' ? 'selected' : ''} onClick={() => setMobileSection('library')}>My library</button>
        </nav>

        <section className={`studio-column ${mobileSection === 'library' ? 'mobile-hidden' : ''}`}>
          <div className="page-heading">
            <div><div className="eyebrow">YOUR IMMERSION SPACE</div><h1>Listening studio<span>.</span></h1></div>
            <button
              className="complete-session-button"
              type="button"
              onClick={() => {
                saveCurrentPosition();
                setLearning((data) => ({ ...data, completedSessions: data.completedSessions + 1 }));
              }}
            ><span>✓</span> Finish session</button>
          </div>

          <section className="source-bar panel">
            <div className="source-label"><span className="source-icon">↗</span><span><strong>Choose a video</strong><small>YouTube or a file on your device</small></span></div>
            <form className="youtube-form" onSubmit={loadYouTube}>
              <span className="youtube-icon">▶</span>
              <input value={youtubeUrl} onChange={(event) => setYoutubeUrl(event.target.value)} placeholder="Paste a YouTube link…" aria-label="YouTube video URL" />
              <button className="load-button" type="submit">Load video <span>→</span></button>
            </form>
            <label className="file-button"><span>＋</span> Open file<input type="file" accept="video/mp4,video/webm,.mp4,.webm" onChange={loadLocalVideo} /></label>
          </section>

          <section className={`caption-processing panel ${captionWorkflow === 'live' ? 'live-processing' : ''}`} aria-label="Caption processing">
            <div className="caption-workflow-switch" role="tablist" aria-label="Caption workflow">
              <button type="button" role="tab" aria-selected={captionWorkflow === 'preprocess'} className={captionWorkflow === 'preprocess' ? 'selected' : ''} onClick={() => selectCaptionWorkflow('preprocess')}>Preprocess</button>
              <button type="button" role="tab" aria-selected={captionWorkflow === 'live'} className={captionWorkflow === 'live' ? 'selected' : ''} onClick={() => selectCaptionWorkflow('live')}>Live Captions</button>
            </div>
            {captionWorkflow === 'preprocess' ? <>
              <div className="processing-description">
                <strong>Automatic captions</strong>
                <small>{apiHealth
                    ? apiHealth.offline_ready ? 'Offline models ready. Automatic never uses cloud without your consent.'
                      : apiHealth.model_installation.status === 'downloading'
                        ? 'Downloading offline models. Keep this page open while setup finishes.'
                        : 'Local caption companion connected. Offline models need installation.'
                    : 'Local caption companion is not connected.'}</small>
                <small>Choose a local MP4 or WebM. YouTube audio is not extracted.</small>
                <button type="button" className="setup-captions-link" onClick={() => setIsSetupPromptOpen(true)}>
                  Set up local captions
                </button>
              </div>
              <label className="processing-mode">
                <span>Processing mode</span>
                <select value={processingMode} disabled={isProcessing} onChange={(event) => setProcessingMode(event.target.value as ProcessingMode)}>
                  <option value="offline">Offline</option>
                  <option value="cloud">Cloud (Azure)</option>
                  <option value="automatic">Automatic</option>
                </select>
              </label>
              <button type="button" className="generate-captions-button" title={!selectedVideoFile ? 'Select a local MP4 or WebM video.' : undefined} disabled={!selectedVideoFile || isProcessing || !apiHealth} onClick={() => void generateCaptions()}>
                {isProcessing ? 'Processing…' : 'Generate captions'}
              </button>
              <div className="processing-status">
                {apiHealth ? <>
                  <span>{apiHealth.offline_models.whisper ? '✓ Whisper ready' : '○ Whisper missing'}</span>
                  <span>{apiHealth.offline_models.translation ? '✓ Persian model ready' : '○ Persian model missing'}</span>
                  <span>{apiHealth.cloud_configured ? 'Azure configured (consent required)' : 'Azure not configured'}</span>
                </> : <span>○ Local backend disconnected</span>}
              </div>
            </> : <>
              <div className="processing-description">
                <strong>Live captions · local only</strong>
                <small>Playback starts immediately; audio is processed in short offline chunks.</small>
                <small>Local MP4/WebM only. No cloud fallback or YouTube audio extraction.</small>
              </div>
              <div className="live-status-panel" role="status" aria-live="polite">
                <span>{liveStatus}</span>
                <small>Caption delay · original {formatDelay(liveOriginalDelayMs)} · Persian {formatDelay(livePersianDelayMs)}</small>
              </div>
              <button
                type="button"
                className="generate-captions-button"
                disabled={!isLiveActive && (source?.kind !== 'local' || !selectedVideoFile || !apiHealth?.offline_ready)}
                onClick={() => isLiveActive ? void stopLiveCaptions() : void startLiveCaptions()}
              >{isLiveActive ? 'Stop live' : 'Start Live Captions'}</button>
              <div className="processing-status">
                {apiHealth ? <>
                  <span>{apiHealth.offline_models.whisper ? '✓ Whisper ready' : '○ Whisper missing'}</span>
                  <span>{apiHealth.offline_models.translation ? '✓ Persian model ready' : '○ Persian model missing'}</span>
                  <span>Offline processing only · cached in backend memory</span>
                </> : <span>○ Local backend disconnected</span>}
              </div>
            </>}
          </section>

          <div className="player-frame panel" ref={stageRef}>
            <div className="player-topline">
              <div className="source-now"><span className="live-dot" />{source ? source.label : 'READY WHEN YOU ARE'}</div>
              <span className={`source-badge ${source?.kind ?? 'none'}`}>{source?.kind === 'youtube' ? 'YOUTUBE' : source?.kind === 'local' ? 'LOCAL FILE' : 'NO VIDEO'}</span>
            </div>
            <div className="video-stage">
              <PlayerStage source={source} onSnapshot={onSnapshot} onController={onController} onVideoElement={onVideoElement} onSupportedRates={onSupportedRates} onError={onPlayerError} />
              {source && activeSubtitle && !usingDemoSubtitles && (
                <div className={`video-captions ${activeSubtitle.status && activeSubtitle.status !== 'final' ? 'caption-provisional' : ''}`}>
                  {learning.preferences.showOriginal && !learning.preferences.hideOriginal && <div>{activeSubtitle.original}</div>}
                  {learning.preferences.showTranslation && !learning.preferences.hideTranslation && activeSubtitle.translation && (
                    <div dir="rtl" lang="fa">{activeSubtitle.translation}</div>
                  )}
                  {activeSubtitle.status === 'interim' && <small>Speech recognition is still settling.</small>}
                  {activeSubtitle.status === 'pending' && <small>Persian translation is processing locally.</small>}
                </div>
              )}
            </div>
            <div className="player-controls">
              <div className="timeline-row">
                <span>{formatTime(snapshot.currentTime)}</span>
                <input
                  className="timeline"
                  type="range"
                  min="0"
                  max={Math.max(1, snapshot.duration)}
                  step="0.1"
                  value={Math.min(snapshot.currentTime, snapshot.duration || 0)}
                  onChange={(event) => updateProgress(Number(event.target.value))}
                  aria-label="Video timeline"
                />
                <span>{formatTime(snapshot.duration)}</span>
              </div>
              <div className="control-row">
                <div className="control-group skip-controls">
                  {[-10, -5, -3].map((seconds) => <button key={seconds} type="button" disabled={!source} onClick={() => seekTo(snapshot.currentTime + seconds)} title={`Back ${Math.abs(seconds)} seconds`}>↶ {Math.abs(seconds)}</button>)}
                  <button className="play-button" type="button" disabled={!source} onClick={() => snapshot.paused ? playerController.current?.play() : playerController.current?.pause()} aria-label={snapshot.paused ? 'Play' : 'Pause'}>{snapshot.paused ? '▶' : 'Ⅱ'}</button>
                  {[3, 5, 10].map((seconds) => <button key={seconds} type="button" disabled={!source} onClick={() => seekTo(snapshot.currentTime + seconds)} title={`Forward ${seconds} seconds`}>{seconds} ↷</button>)}
                </div>
                <div className="control-group settings-controls">
                  <label className="volume-control" title="Volume"><span>◖</span><input type="range" min="0" max="1" step="0.01" value={learning.preferences.volume} onChange={(event) => { const next = Number(event.target.value); updatePreference('volume', next); playerController.current?.setVolume(next); }} aria-label="Volume" /></label>
                  <select value={learning.preferences.playbackRate} onChange={(event) => changeSpeed(event.target.value)} aria-label="Playback speed">
                    {PLAYBACK_RATES.map((rate) => <option key={rate} value={rate} disabled={source?.kind === 'youtube' && !supportedRates.includes(rate)}>{rate}×</option>)}
                  </select>
                  <button className="fullscreen-button" type="button" onClick={() => { void stageRef.current?.requestFullscreen().catch((error: unknown) => showMessage(`Could not enter full screen: ${String(error)}`)); }} aria-label="Full screen" title="Full screen">⛶</button>
                </div>
              </div>
            </div>
          </div>

          <section className="shadow-panel panel">
            <div className="section-heading"><div><span className="heading-icon">✳</span><div><h2>Shadowing practice</h2><p>Find your rhythm. Speak along. Make it yours.</p></div></div><span className="practice-pill">PRACTICE TOOLS</span></div>
            <div className="shadow-tools">
              <button type="button" className="tool-button repeat-tool" onClick={() => { if (activeSubtitle) { seekTo(activeSubtitle.start); playerController.current?.play(); } }} disabled={!source || !activeSubtitle}><span className="tool-icon">⟳</span><span><strong>Repeat sentence</strong><small>Hear it again</small></span><kbd>R</kbd></button>
              <button type="button" className="tool-button" onClick={() => jumpSentence(-1)} disabled={!source || !activeSubtitles.length}><span className="tool-icon">←</span><span><strong>Previous</strong><small>One sentence back</small></span></button>
              <button type="button" className="tool-button" onClick={() => jumpSentence(1)} disabled={!source || !activeSubtitles.length}><span className="tool-icon">→</span><span><strong>Next sentence</strong><small>Keep moving forward</small></span><kbd>→</kbd></button>
              <button type="button" className={`tool-button ${loopAB ? 'tool-active' : ''}`} disabled={!source} onClick={() => {
                if (loopAB) {
                  setLoopAB(false);
                  setAbMarking(false);
                  setAbRange({ a: snapshot.currentTime, b: null });
                } else if (!abMarking) {
                  setAbRange({ a: snapshot.currentTime, b: null });
                  setAbMarking(true);
                  showMessage(`A point set at ${formatTime(snapshot.currentTime)}. Set B to finish the loop.`);
                } else {
                  if (snapshot.currentTime <= abRange.a) {
                    showMessage('Set point B after point A to create a loop.');
                    return;
                  }
                  setAbRange({ ...abRange, b: snapshot.currentTime });
                  setLoopAB(true);
                  setAbMarking(false);
                  showMessage('A–B loop is on. Press A–B again to reset it.');
                }
              }}><span className="tool-icon">A↔B</span><span><strong>{loopAB ? 'Looping A–B' : 'A–B loop'}</strong><small>{abRange.b === null ? 'Mark start, then end' : `${formatTime(abRange.a)} — ${formatTime(abRange.b)}`}</small></span></button>
            </div>
            <div className="practice-settings">
              <label className="switch-setting"><input type="checkbox" checked={learning.preferences.pauseAfterSegment} onChange={(event) => updatePreference('pauseAfterSegment', event.target.checked)} /><span className="switch-track" /><span><strong>Pause after each sentence</strong><small>Take a breath between lines</small></span></label>
              <label className="pause-setting"><span>Pause length</span><select value={learning.preferences.pauseSeconds} onChange={(event) => setPauseDuration(event.target.value)}><option value={0}>0 sec</option><option value={1}>1 sec</option><option value={2}>2 sec</option><option value={3}>3 sec</option><option value={5}>5 sec</option><option value={8}>8 sec</option><option value={10}>10 sec</option><option value={15}>15 sec</option></select></label>
              <label className="switch-setting"><input type="checkbox" checked={learning.preferences.listenRepeat} onChange={(event) => updatePreference('listenRepeat', event.target.checked)} /><span className="switch-track" /><span><strong>Listen &amp; repeat</strong><small>Replay each line after a pause</small></span></label>
            </div>
            <div className="hide-tools">
              <span>FOCUS MODES</span>
              <button className={learning.preferences.hideTranslation ? 'mode-active' : ''} type="button" onClick={() => updatePreference('hideTranslation', !learning.preferences.hideTranslation)}>◉ {learning.preferences.hideTranslation ? 'Show' : 'Hide'} translation</button>
              <button className={learning.preferences.hideOriginal ? 'mode-active' : ''} type="button" onClick={() => updatePreference('hideOriginal', !learning.preferences.hideOriginal)}>◉ {learning.preferences.hideOriginal ? 'Show' : 'Hide'} original</button>
            </div>
          </section>

          <section className="captions-panel panel">
            <div className="captions-heading">
              <div><span className="eyebrow">FOLLOW ALONG</span><h2>Paired subtitles {usingDemoSubtitles && <span className="demo-badge">DEMO PAIRS</span>}</h2></div>
              <div className="caption-options">
                <label>Text size <input type="range" min="16" max="32" value={learning.preferences.fontSize} onChange={(event) => updatePreference('fontSize', Number(event.target.value))} aria-label="Subtitle font size" /></label>
                <label className="caption-toggle"><input type="checkbox" checked={learning.preferences.showOriginal} onChange={(event) => updatePreference('showOriginal', event.target.checked)} /><span>EN / DE</span></label>
                <label className="caption-toggle persian-toggle"><input type="checkbox" checked={learning.preferences.showTranslation} onChange={(event) => updatePreference('showTranslation', event.target.checked)} /><span>FA</span></label>
              </div>
            </div>
            <div className="subtitle-info">{activeGeneratedTrack
              ? activeGeneratedTrack.mode === 'live'
                ? `Live ${activeGeneratedTrack.sourceLanguage === 'en' ? 'English' : 'German'}–Persian captions · local-only · saved locally`
                : `AI-generated ${activeGeneratedTrack.sourceLanguage === 'en' ? 'English' : 'German'}–Persian captions · ${activeGeneratedTrack.mode} · saved locally`
              : usingDemoSubtitles
                ? 'Sample captions are for layout demonstration only. They are not generated from your video.'
                : captionWorkflow === 'live' && !activeSubtitles.length
                  ? 'Only recognized speech appears here; Live Captions does not create sample subtitles.'
                : activeSubtitles.length
                  ? 'Imported captions are paired with your video by timestamps. They are not generated from its audio.'
                  : 'No subtitles loaded. Generate captions or import an SRT or WebVTT track.'}</div>
            {generatedTracks.some((track) => track.videoKey === sourceKey) && (
              <label className="saved-track-picker">Generated track
                <select value={activeTrackId ?? ''} onChange={(event) => setActiveTrackId(event.target.value || null)}>
                  <option value="">Imported / sample subtitles</option>
                  {generatedTracks.filter((track) => track.videoKey === sourceKey).map((track) => (
                    <option key={track.id} value={track.id}>{track.mode === 'live' ? 'LIVE · ' : ''}{track.sourceLanguage.toUpperCase()} · {new Date(track.createdAt).toLocaleString()}</option>
                  ))}
                </select>
              </label>
            )}
            <div className="caption-display" style={{ '--caption-size': `${learning.preferences.fontSize}px` } as CSSProperties}>
              {activeSubtitle && (learning.preferences.showOriginal && !learning.preferences.hideOriginal) && <p className="caption-original">{activeSubtitle.original}</p>}
              {activeSubtitle && (learning.preferences.showTranslation && !learning.preferences.hideTranslation) && (
                <p className={`caption-translation ${activeSubtitle.status && activeSubtitle.status !== 'final' ? 'translation-pending' : ''}`} dir="rtl" lang="fa">
                  {activeSubtitle.translation || (activeSubtitle.status === 'interim'
                    ? 'جمله در حال تشخیص است…'
                    : activeSubtitle.status === 'pending'
                      ? 'ترجمه در حال پردازش محلی است…'
                      : 'ترجمه را در فهرست رونوشت اضافه کنید.')}
                </p>
              )}
              {!activeSubtitle && <p className="caption-placeholder">{captionWorkflow === 'live' && isLiveActive ? 'Waiting for recognized speech…' : 'Start a video to follow the subtitle timing.'}</p>}
              {activeSubtitle && activeSubtitle.status !== 'interim' && <button className={`caption-favorite ${learning.favorites.some((favorite) => favorite.id === activeSubtitle.id) ? 'is-favorite' : ''}`} type="button" title="Save sentence" onClick={() => toggleFavorite(activeSubtitle)}>{learning.favorites.some((favorite) => favorite.id === activeSubtitle.id) ? '★' : '☆'}</button>}
            </div>
            <div className="caption-bottom">
              <div className="subtitle-imports">
                <label className="subtle-button">＋ Original SRT / VTT<input type="file" accept=".srt,.vtt,text/vtt,application/x-subrip" onChange={importOriginal} /></label>
                <label className="subtle-button">＋ Persian translation<input type="file" accept=".srt,.vtt,text/vtt,application/x-subrip" onChange={importTranslation} /></label>
                <button className="subtle-button demo-reset" type="button" onClick={() => selectDemoSubtitles(SAMPLE_SUBTITLES)}>English demo</button>
                <button className="subtle-button demo-reset" type="button" onClick={() => selectDemoSubtitles(GERMAN_SAMPLE_SUBTITLES)}>German demo</button>
              </div>
              <span className="caption-lang">EN / DE <i>↔</i> فارسی</span>
            </div>
          </section>
        </section>

        <aside className={`library-column ${mobileSection === 'player' ? 'mobile-hidden' : ''}`}>
          <div className="library-top"><div><div className="eyebrow">YOUR LEARNING LIBRARY</div><h2>My workspace</h2></div><button type="button" className="library-more" title="Workspace options">···</button></div>
          <div className="video-card">
            <div className="video-card-art"><span className="art-lines">◌</span><span className="art-tag">NOW LEARNING</span><span className="art-duration">{formatTime(snapshot.duration)}</span></div>
            <div className="video-card-copy"><span className="video-language"><i />{source?.kind === 'youtube' ? 'YOUTUBE VIDEO' : source?.kind === 'local' ? 'LOCAL VIDEO' : 'YOUR NEXT VIDEO'}</span><strong>{source?.label ?? 'Bring your own video'}</strong><span>{source ? `${formatTime(snapshot.currentTime)} watched` : 'Load a video to begin'}</span></div>
          </div>
          <div className="library-tabs" role="tablist" aria-label="Learning library">
            {(['transcript', 'saved', 'vocabulary'] as SidebarTab[]).map((tab) => (
              <button role="tab" aria-selected={sidebarTab === tab} className={sidebarTab === tab ? 'active-tab' : ''} key={tab} onClick={() => setSidebarTab(tab)}>
                {tab === 'transcript' ? 'Transcript' : tab === 'saved' ? 'Saved' : 'Vocabulary'}
                {tab === 'saved' && learning.favorites.length > 0 && <span className="tab-count">{learning.favorites.length}</span>}
                {tab === 'vocabulary' && learning.vocabulary.length > 0 && <span className="tab-count">{learning.vocabulary.length}</span>}
              </button>
            ))}
          </div>
          <div className="library-content">
            {sidebarTab === 'transcript' && (
              activeSubtitles.length ? (
                <div className="transcript-list">
                  {activeSubtitles.map((subtitle, index) => (
                    <article className={`transcript-item ${index === activeIndex ? 'current-line' : ''}`} key={subtitle.id}>
                      <button className="transcript-time" type="button" onClick={() => seekTo(subtitle.start)}>{formatTime(subtitle.start)}<span>↗</span></button>
                      <button className="transcript-text" type="button" onClick={() => seekTo(subtitle.start)}>
                        <strong>{subtitle.original}</strong>
                        {subtitle.translation && <span dir="rtl" lang="fa">{subtitle.translation}</span>}
                        {!subtitle.translation && <span className="add-translation-hint">Add Persian in the field below ↴</span>}
                      </button>
                      <button className={`save-line ${learning.favorites.some((favorite) => favorite.id === subtitle.id) ? 'is-favorite' : ''}`} type="button" disabled={subtitle.status === 'interim'} onClick={() => toggleFavorite(subtitle)} aria-label="Save sentence">{learning.favorites.some((favorite) => favorite.id === subtitle.id) ? '★' : '☆'}</button>
                      <textarea
                        className="original-editor"
                        aria-label={`Original subtitle for ${subtitle.original}`}
                        placeholder="Edit recognized subtitle…"
                        value={subtitle.original}
                        readOnly={subtitle.status !== undefined && subtitle.status !== 'final'}
                        onChange={(event) => updateOriginal(subtitle.id, event.target.value)}
                      />
                      <textarea
                        className="translation-editor"
                        dir="rtl"
                        lang="fa"
                        aria-label={`Persian translation for ${subtitle.original}`}
                        placeholder="Add or edit Persian translation…"
                        value={subtitle.translation}
                        readOnly={subtitle.status !== undefined && subtitle.status !== 'final'}
                        onChange={(event) => updateTranslation(subtitle.id, event.target.value)}
                      />
                      <textarea
                        className="note-editor"
                        aria-label={`Personal note for ${subtitle.original}`}
                        placeholder="＋ Add a personal note…"
                        value={learning.notes[subtitle.id] ?? ''}
                        onChange={(event) => setLearning((data) => ({ ...data, notes: { ...data.notes, [subtitle.id]: event.target.value } }))}
                      />
                    </article>
                  ))}
                </div>
              ) : <div className="library-empty"><span>▤</span><strong>No transcript yet</strong><p>{captionWorkflow === 'live' ? 'Start Live Captions; recognized speech will appear here progressively.' : 'Import an SRT or WebVTT track to get started.'}</p></div>
            )}
            {sidebarTab === 'saved' && (
              learning.favorites.length ? (
                <div className="transcript-list">
                    {learning.favorites.map((subtitle) => (
                    <article className="saved-item" key={subtitle.id}>
                      <button className="transcript-time" type="button" onClick={() => seekTo(subtitle.start)}>{formatTime(subtitle.start)}<span>↗</span></button>
                      <p>{subtitle.original}</p>
                      {subtitle.translation && <p className="saved-translation" dir="rtl" lang="fa">{subtitle.translation}</p>}
                      <button className="remove-saved" type="button" onClick={() => toggleFavorite(subtitle)} aria-label="Remove saved sentence">×</button>
                    </article>
                  ))}
                </div>
              ) : <div className="library-empty"><span>☆</span><strong>Sentences you love</strong><p>Save a subtitle with the star to find it here.</p></div>
            )}
            {sidebarTab === 'vocabulary' && (
              <div className="vocabulary-panel">
                <p>Collect useful words and phrases as you learn.</p>
                <form className="vocabulary-form" onSubmit={addVocabulary}><input value={vocabularyInput} onChange={(event) => setVocabularyInput(event.target.value)} placeholder="Add a word or phrase…" aria-label="New vocabulary" /><button type="submit" aria-label="Add vocabulary">＋</button></form>
                {learning.vocabulary.length ? <ul className="vocabulary-list">{learning.vocabulary.map((word) => <li key={word}><span>◇</span>{word}<button type="button" onClick={() => setLearning((data) => ({ ...data, vocabulary: data.vocabulary.filter((item) => item !== word) }))} aria-label={`Remove ${word}`}>×</button></li>)}</ul> : <div className="library-empty compact"><span>◇</span><strong>Your word list is empty</strong><p>Keep new vocabulary close by.</p></div>}
              </div>
            )}
          </div>
          <div className="library-footer">          <div className="progress-topline"><span>SESSION PROGRESS</span><span>{source && activeIndex >= 0 ? activeIndex + 1 : 0} / {activeSubtitles.length}</span></div><div className="progress-track"><span style={{ width: `${source && activeSubtitles.length ? ((activeIndex + 1) / activeSubtitles.length) * 100 : 0}%` }} /></div><div className="progress-caption">Every sentence is a little step forward.</div></div>
        </aside>
      </div>

      <footer className="bottom-bar"><span><i /> CLOUD PROCESSING ONLY WITH YOUR APPROVAL</span><span>MADE FOR THE JOY OF UNDERSTANDING</span><span className="service-status">CAPTION BACKEND <b>{apiHealth ? apiHealth.offline_ready ? 'READY' : 'MODELS NEEDED' : 'NOT CONNECTED'}</b></span></footer>
      {isSetupPromptOpen && (
        <div className="setup-overlay">
          <section className="setup-dialog" role="dialog" aria-modal="true" aria-labelledby="setup-title">
            <button type="button" className="setup-close" aria-label="Close setup" onClick={dismissSetupPrompt}>×</button>
            <span className="setup-eyebrow">ONE-TIME LOCAL SETUP</span>
            <h2 id="setup-title">Enable automatic captions</h2>
            <p>
              Captioning runs on your computer. Install the companion once, then download the
              models directly from their publishers (about 3 GB). Your video stays on your computer
              unless you explicitly choose cloud processing.
            </p>
            {!apiHealth ? (
              <div className="setup-step">
                <strong>1. Install the local companion</strong>
                <small>It starts in the background when you sign in and lets this web app use your computer for captioning.</small>
                {installerUrl ? (
                  <a className="setup-primary" href={installerUrl} target="_blank" rel="noreferrer">
                    Download companion installer
                  </a>
                ) : (
                  <span className="setup-note">Installer downloads will be available after the project’s GitHub release is published.</span>
                )}
                <small>Once the companion is running, this page will detect it. Your browser may ask permission to connect to the local companion.</small>
              </div>
            ) : apiHealth.offline_ready ? (
              <div className="setup-ready" role="status">The local companion and both caption models are ready.</div>
            ) : apiHealth.model_installation.status === 'downloading' ? (
              <div className="setup-downloading" role="status">
                <strong>Downloading caption models…</strong>
                <small>This can take a while. Keep the companion running; the download can be retried if interrupted.</small>
              </div>
            ) : (
              <div className="setup-step">
                <strong>2. Download the caption models</strong>
                <small>The companion downloads Whisper and the Persian translation model from Hugging Face into your user data folder.</small>
                <small>The NLLB Persian translation model is licensed CC-BY-NC-4.0 and is not for commercial use.</small>
                {modelInstallError || apiHealth.model_installation.error ? (
                  <span className="setup-error" role="alert">{modelInstallError || apiHealth.model_installation.error}</span>
                ) : null}
                <button type="button" className="setup-primary" onClick={() => void startModelInstallation()}>
                  {apiHealth.model_installation.status === 'failed' ? 'Retry model download' : 'Download models (about 3 GB)'}
                </button>
              </div>
            )}
            <button type="button" className="setup-secondary" onClick={dismissSetupPrompt}>Not now</button>
          </section>
        </div>
      )}
      {(message || storageError || generatedStorageError || practicePause) && <div className={`toast ${storageError || generatedStorageError ? 'toast-error' : ''}`} role="status">{storageError || generatedStorageError || (practicePause ? 'Pause between sentences — get ready to repeat.' : message)}</div>}
    </main>
  );
}

export default App;
