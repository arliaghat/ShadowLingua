import type { Subtitle } from '../types';

export interface LanguageDetector {
  detectLanguage(audio: Blob): Promise<'en' | 'de' | 'unknown'>;
}

export interface SpeechToTextService {
  transcribe(audio: Blob): Promise<Subtitle[]>;
}

export interface PersianTranslationService {
  translate(text: string, sourceLanguage: 'en' | 'de'): Promise<string>;
}

export interface VoiceRecordingService {
  startRecording(): Promise<void>;
  stopRecording(): Promise<Blob>;
}

export interface PronunciationAssessmentService {
  assess(recording: Blob, referenceText: string): Promise<number>;
}
