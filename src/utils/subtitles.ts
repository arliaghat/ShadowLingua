import type { Subtitle } from '../types';

function parseTimestamp(value: string): number {
  const normalized = value.trim().replace(',', '.');
  const parts = normalized.split(':');
  if (parts.length < 2 || parts.length > 3) {
    throw new Error(`Invalid subtitle timestamp: ${value}`);
  }
  const seconds = Number(parts.pop());
  const minutes = Number(parts.pop());
  const hours = parts.length ? Number(parts.pop()) : 0;
  if ([hours, minutes, seconds].some((part) => part === undefined || !Number.isFinite(part))) {
    throw new Error(`Invalid subtitle timestamp: ${value}`);
  }
  return hours * 3600 + minutes * 60 + seconds;
}

export function parseSubtitleFile(contents: string, fileName: string): Subtitle[] {
  const blocks = contents.replace(/^\uFEFF/, '').replace(/\r/g, '').trim().split(/\n\s*\n/);
  const parsed: Subtitle[] = [];

  for (const [blockIndex, block] of blocks.entries()) {
    const lines = block.split('\n').map((line) => line.trimEnd());
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex < 0) {
      if (blockIndex === 0 && /^WEBVTT\b/i.test(lines[0] ?? '')) continue;
      continue;
    }
    const timing = lines[timingIndex].split('-->');
    if (timing.length !== 2) throw new Error(`Invalid timing in subtitle block ${blockIndex + 1}`);
    const start = parseTimestamp(timing[0]);
    const end = parseTimestamp(timing[1].trim().split(/\s+/)[0]);
    if (end <= start) throw new Error(`Subtitle block ${blockIndex + 1} ends before it starts`);
    const text = lines.slice(timingIndex + 1).join('\n').replace(/<[^>]*>/g, '').trim();
    if (!text) continue;
    parsed.push({
      id: `${fileName}-${blockIndex}-${start}`,
      start,
      end,
      original: text,
      translation: '',
    });
  }

  if (!parsed.length) throw new Error('No valid subtitle cues were found in this file.');
  return parsed.sort((left, right) => left.start - right.start);
}

export function parseYouTubeId(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.hostname === 'youtu.be' || url.hostname === 'www.youtu.be') {
      return url.pathname.split('/').filter(Boolean)[0] ?? null;
    }
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) {
      if (url.pathname === '/watch') return url.searchParams.get('v');
      const match = url.pathname.match(/^\/(?:embed|shorts)\/([^/]+)/);
      return match?.[1] ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours ? `${pad(hours)}:${pad(minutes)}:${pad(remainder)}` : `${pad(minutes)}:${pad(remainder)}`;
}
