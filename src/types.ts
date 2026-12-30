export type Subtitle = {
  id: string;
  start: number;
  end: number;
  original: string;
  translation: string;
  status?: 'interim' | 'pending' | 'final';
};

export type VideoSource =
  | { kind: 'youtube'; videoId: string; label: string }
  | { kind: 'local'; url: string; label: string; key: string };

export type ProcessingMode = 'offline' | 'cloud' | 'automatic';

export type GeneratedSubtitleTrack = {
  id: string;
  videoKey: string;
  videoLabel: string;
  sourceLanguage: 'en' | 'de';
  mode: 'offline' | 'cloud' | 'live';
  createdAt: string;
  subtitles: Subtitle[];
};

export type CaptionProcessingResponse = {
  source_language: 'en' | 'de';
  mode: 'offline' | 'cloud';
  filename: string;
  subtitles: Subtitle[];
};

export type LocalApiHealth = {
  status: string;
  offline_models: { whisper: boolean; translation: boolean };
  offline_ready: boolean;
  cloud_configured: boolean;
  model_installation: {
    status: 'idle' | 'downloading' | 'ready' | 'failed';
    error: string | null;
  };
};

export type PlaybackSnapshot = {
  currentTime: number;
  duration: number;
  paused: boolean;
  ready: boolean;
};

export type PlaybackController = {
  play: () => void;
  pause: () => void;
  seek: (seconds: number) => void;
  setVolume: (volume: number) => void;
  setRate: (rate: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  isReady: () => boolean;
};

export type Preferences = {
  theme: 'dark' | 'light';
  fontSize: number;
  showOriginal: boolean;
  showTranslation: boolean;
  pauseAfterSegment: boolean;
  listenRepeat: boolean;
  pauseSeconds: number;
  playbackRate: number;
  volume: number;
  hideTranslation: boolean;
  hideOriginal: boolean;
};

export type StoredLearningData = {
  preferences: Preferences;
  subtitles: Subtitle[];
  favorites: Subtitle[];
  notes: Record<string, string>;
  vocabulary: string[];
  positions: Record<string, number>;
  completedSessions: number;
};

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'dark',
  fontSize: 22,
  showOriginal: true,
  showTranslation: true,
  pauseAfterSegment: false,
  listenRepeat: false,
  pauseSeconds: 2,
  playbackRate: 1,
  volume: 0.85,
  hideTranslation: false,
  hideOriginal: false,
};

export const SAMPLE_SUBTITLES: Subtitle[] = [
  {
    id: 'sample-1',
    start: 0,
    end: 4.2,
    original: 'Good morning. It is a beautiful day, isn’t it?',
    translation: 'صبح بخیر. روز زیبایی است، این‌طور نیست؟',
  },
  {
    id: 'sample-2',
    start: 4.2,
    end: 8.4,
    original: 'I usually take a short walk before I start work.',
    translation: 'من معمولاً پیش از شروع کار کمی پیاده‌روی می‌کنم.',
  },
  {
    id: 'sample-3',
    start: 8.4,
    end: 12.8,
    original: 'It helps me clear my mind and focus.',
    translation: 'این کار کمک می‌کند ذهنم را آرام کنم و تمرکز داشته باشم.',
  },
  {
    id: 'sample-4',
    start: 12.8,
    end: 17.2,
    original: 'Then I make some tea and plan my day.',
    translation: 'بعد چای درست می‌کنم و برای روزم برنامه می‌ریزم.',
  },
  {
    id: 'sample-5',
    start: 17.2,
    end: 22,
    original: 'Small routines can make a big difference.',
    translation: 'عادت‌های کوچک می‌توانند تفاوت بزرگی ایجاد کنند.',
  },
];

export const GERMAN_SAMPLE_SUBTITLES: Subtitle[] = [
  {
    id: 'sample-de-1',
    start: 0,
    end: 4.2,
    original: 'Guten Morgen. Es ist ein wunderschöner Tag, oder?',
    translation: 'صبح بخیر. روز بسیار زیبایی است، این‌طور نیست؟',
  },
  {
    id: 'sample-de-2',
    start: 4.2,
    end: 8.4,
    original: 'Ich gehe normalerweise spazieren, bevor ich mit der Arbeit beginne.',
    translation: 'من معمولاً پیش از شروع کار کمی پیاده‌روی می‌کنم.',
  },
  {
    id: 'sample-de-3',
    start: 8.4,
    end: 12.8,
    original: 'Es hilft mir, den Kopf frei zu bekommen und mich zu konzentrieren.',
    translation: 'این کمک می‌کند ذهنم را آرام کنم و تمرکز داشته باشم.',
  },
  {
    id: 'sample-de-4',
    start: 12.8,
    end: 17.2,
    original: 'Dann mache ich mir einen Tee und plane meinen Tag.',
    translation: 'بعد برای خودم چای درست می‌کنم و برای روزم برنامه می‌ریزم.',
  },
  {
    id: 'sample-de-5',
    start: 17.2,
    end: 22,
    original: 'Kleine Routinen können einen großen Unterschied machen.',
    translation: 'عادت‌های کوچک می‌توانند تفاوت بزرگی ایجاد کنند.',
  },
];

export const EMPTY_LEARNING_DATA: StoredLearningData = {
  preferences: DEFAULT_PREFERENCES,
  subtitles: SAMPLE_SUBTITLES,
  favorites: [],
  notes: {},
  vocabulary: [],
  positions: {},
  completedSessions: 0,
};
