import type {
  ClippedAudioSlice,
  EncodeSize,
  PlaybackAnchor,
  RecordingInterval,
  ScheduledAudioSlice
} from './types.ts';

export const MAX_DELAY_SECONDS = 600;
export const BASE_WIDTH = 1280;
export const BASE_HEIGHT = 720;
export const BASE_BITRATE = 2_000_000;
export const MIN_BITRATE = 800_000;

export function logicalAt(raw: number, intervals: readonly RecordingInterval[]): number | null {
  for (let i = intervals.length - 1; i >= 0; i--) {
    const interval = intervals[i];
    if (interval !== undefined && raw >= interval.start && raw <= interval.end) {
      return interval.base + raw - interval.start;
    }
  }
  return null;
}

export function clipAudio(
  raw: number,
  count: number,
  rate: number,
  intervals: readonly RecordingInterval[]
): ClippedAudioSlice[] {
  const out: ClippedAudioSlice[] = [];
  for (const interval of intervals) {
    const startOffset = Math.max(0, Math.ceil((interval.start - raw) * rate - 1e-6));
    const endOffset = Math.min(count, Math.floor((interval.end - raw) * rate + 1e-6));
    if (endOffset > startOffset) {
      out.push({
        offset: startOffset,
        count: endOffset - startOffset,
        time: interval.base + raw + startOffset / rate - interval.start
      });
    }
  }
  return out;
}

export function playbackTime(anchor: PlaybackAnchor, clock: number): number {
  return anchor.pos + Math.max(0, clock - anchor.when);
}

export function scheduleSlice(
  start: number,
  count: number,
  rate: number,
  anchor: PlaybackAnchor,
  now: number
): ScheduledAudioSlice | null {
  const when = anchor.when + start - anchor.pos;
  const skip = Math.max(0, Math.ceil((now + 0.015 - when) * rate - 1e-6));
  if (skip >= count) {
    return null;
  }
  return {
    skip,
    count: count - skip,
    when: when + skip / rate
  };
}

export function keyIndex(
  chunks: readonly { readonly time: number; readonly key: boolean }[],
  targetTime: number
): number {
  let found = -1;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (chunk === undefined || chunk.time > targetTime) {
      break;
    }
    if (chunk.key) {
      found = i;
    }
  }
  return found;
}

export function computeEncodeSize(srcW: number, srcH: number): EncodeSize {
  const w = Number.isFinite(srcW) && srcW > 0 ? srcW : BASE_WIDTH;
  const h = Number.isFinite(srcH) && srcH > 0 ? srcH : BASE_HEIGHT;
  const longSide = Math.max(w, h);
  const shortSide = Math.min(w, h);
  const scale = Math.min(1, BASE_WIDTH / longSide, BASE_HEIGHT / shortSide);
  const width = Math.max(2, Math.floor((w * scale) / 2) * 2);
  const height = Math.max(2, Math.floor((h * scale) / 2) * 2);
  return {
    width,
    height,
    needsScale: width !== w || height !== h
  };
}

export function formatDelay(sec: number): string {
  const value = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  if (value < 60) {
    return `${value}秒 あと`;
  }
  if (value % 60 === 0) {
    return `${value / 60}分 あと`;
  }
  return `${Math.floor(value / 60)}分${value % 60}秒 あと`;
}

export function facingLabel(facing: string): string {
  if (facing === 'user') {
    return '（まえ）';
  }
  if (facing === 'environment') {
    return '（うしろ）';
  }
  return '';
}

export function computeBitrate(width: number, height: number): number {
  const scaled = Math.round((BASE_BITRATE * (width * height)) / (BASE_WIDTH * BASE_HEIGHT));
  return Math.max(MIN_BITRATE, Math.min(BASE_BITRATE, scaled));
}
