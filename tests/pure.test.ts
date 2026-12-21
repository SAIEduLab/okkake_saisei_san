import { describe, expect, it } from 'vitest';
import {
  BASE_BITRATE,
  MIN_BITRATE,
  clipAudio,
  computeBitrate,
  computeEncodeSize,
  facingLabel,
  formatDelay,
  keyIndex,
  logicalAt,
  playbackTime,
  scheduleSlice
} from '../src/pure.ts';

describe('logicalAt', () => {
  const intervals = [
    { start: 10, end: 15, base: 0 },
    { start: 20, end: Infinity, base: 5 }
  ];

  it('returns null outside recorded intervals', () => {
    expect(logicalAt(9, intervals)).toBeNull();
    expect(logicalAt(17, intervals)).toBeNull();
    expect(logicalAt(0, [])).toBeNull();
  });

  it('maps timestamps inside active intervals seamlessly across pauses', () => {
    expect(logicalAt(10, intervals)).toBe(0);
    expect(logicalAt(12.5, intervals)).toBe(2.5);
    expect(logicalAt(15, intervals)).toBe(5);
    expect(logicalAt(20, intervals)).toBe(5);
    expect(logicalAt(23, intervals)).toBe(8);
  });
});

describe('clipAudio', () => {
  const intervals = [
    { start: 10, end: 15, base: 0 },
    { start: 20, end: Infinity, base: 5 }
  ];

  it('clips a single overlapping interval', () => {
    const slices = clipAudio(14, 200, 100, intervals);
    expect(slices).toHaveLength(1);
    const first = slices[0];
    expect(first).toBeDefined();
    expect(first?.offset).toBe(0);
    expect(first?.count).toBe(100);
    expect(first?.time).toBeCloseTo(4, 9);
  });

  it('splits a block spanning a pause gap into multiple slices', () => {
    const slices = clipAudio(14, 700, 100, intervals);
    expect(slices).toHaveLength(2);
    expect(slices[0]?.count).toBe(100);
    expect(slices[1]?.offset).toBe(600);
    expect(slices[1]?.count).toBe(100);
    expect(slices[1]?.time).toBeCloseTo(5, 9);
  });

  it('returns empty array when completely inside a pause gap', () => {
    expect(clipAudio(16, 200, 100, intervals)).toEqual([]);
  });
});

describe('playbackTime', () => {
  it('clamps before anchor start time and advances afterwards', () => {
    expect(playbackTime({ pos: 10, when: 20 }, 19)).toBe(10);
    expect(playbackTime({ pos: 10, when: 20 }, 20)).toBe(10);
    expect(playbackTime({ pos: 10, when: 20 }, 22.5)).toBe(12.5);
  });
});

describe('scheduleSlice', () => {
  it('schedules full future buffer without skipping', () => {
    expect(scheduleSlice(10, 1000, 1000, { pos: 10, when: 20 }, 19)).toEqual({
      skip: 0,
      count: 1000,
      when: 20
    });
  });

  it('trims past samples when scheduling late', () => {
    const slice = scheduleSlice(10, 1000, 1000, { pos: 10, when: 20 }, 20.5);
    expect(slice).toEqual({
      skip: 515,
      count: 485,
      when: 20.515
    });
  });

  it('returns null when the entire slice is already in the past', () => {
    expect(scheduleSlice(10, 1000, 1000, { pos: 10, when: 20 }, 22)).toBeNull();
  });
});

describe('keyIndex', () => {
  const chunks = [
    { time: 0, key: true },
    { time: 0.5, key: false },
    { time: 1.0, key: true },
    { time: 1.5, key: false },
    { time: 2.0, key: true }
  ];

  it('finds latest keyframe at or before target time', () => {
    expect(keyIndex(chunks, -1)).toBe(-1);
    expect(keyIndex(chunks, 0.2)).toBe(0);
    expect(keyIndex(chunks, 1.0)).toBe(2);
    expect(keyIndex(chunks, 1.9)).toBe(2);
    expect(keyIndex(chunks, 5.0)).toBe(4);
  });
});

describe('computeEncodeSize', () => {
  it('keeps 720p landscape and portrait sizes unchanged', () => {
    expect(computeEncodeSize(1280, 720)).toEqual({ width: 1280, height: 720, needsScale: false });
    expect(computeEncodeSize(720, 1280)).toEqual({ width: 720, height: 1280, needsScale: false });
    expect(computeEncodeSize(640, 480)).toEqual({ width: 640, height: 480, needsScale: false });
  });

  it('scales larger resolutions down into even 720p bounds', () => {
    expect(computeEncodeSize(1920, 1080)).toEqual({ width: 1280, height: 720, needsScale: true });
    expect(computeEncodeSize(1080, 1920)).toEqual({ width: 720, height: 1280, needsScale: true });
    const odd = computeEncodeSize(1001, 751);
    expect(odd.width % 2).toBe(0);
    expect(odd.height % 2).toBe(0);
    expect(Math.max(odd.width, odd.height)).toBeLessThanOrEqual(1280);
    expect(Math.min(odd.width, odd.height)).toBeLessThanOrEqual(720);
    expect(odd.needsScale).toBe(true);
  });

  it('falls back to 1280x720 for non-positive or non-finite input', () => {
    expect(computeEncodeSize(0, 0)).toEqual({ width: 1280, height: 720, needsScale: false });
    expect(computeEncodeSize(Number.NaN, -10)).toEqual({ width: 1280, height: 720, needsScale: false });
  });
});

describe('formatDelay', () => {
  it('formats seconds, whole minutes, mixed values, and invalid numbers', () => {
    expect(formatDelay(1)).toBe('1秒 あと');
    expect(formatDelay(10)).toBe('10秒 あと');
    expect(formatDelay(60)).toBe('1分 あと');
    expect(formatDelay(95)).toBe('1分35秒 あと');
    expect(formatDelay(600)).toBe('10分 あと');
    expect(formatDelay(-5)).toBe('0秒 あと');
    expect(formatDelay(Number.NaN)).toBe('0秒 あと');
  });
});

describe('facingLabel', () => {
  it('returns Japanese labels for known facing modes', () => {
    expect(facingLabel('user')).toBe('（まえ）');
    expect(facingLabel('environment')).toBe('（うしろ）');
    expect(facingLabel('left')).toBe('');
    expect(facingLabel('')).toBe('');
  });
});

import {
  describeError,
  ignoreCleanupError,
  ignorePromiseError
} from '../src/media.ts';

describe('computeBitrate', () => {
  it('scales bitrate proportionally with clamping', () => {
    expect(computeBitrate(1280, 720)).toBe(BASE_BITRATE);
    expect(computeBitrate(640, 480)).toBe(MIN_BITRATE);
    expect(computeBitrate(1920, 1080)).toBe(BASE_BITRATE);
    expect(computeBitrate(960, 720)).toBe(1_500_000);
  });
});

describe('media helpers', () => {
  it('returns boolean status from ignoreCleanupError and handles rejected promises', async () => {
    expect(
      ignoreCleanupError(() => {
        return;
      })
    ).toBe(true);
    expect(
      ignoreCleanupError(() => {
        throw new Error('boom');
      })
    ).toBe(false);
    ignorePromiseError(undefined);
    ignorePromiseError(Promise.reject(new Error('rejected')));
    await Promise.resolve();
  });

  it('normalizes Error, plain objects, strings, and unknown values in describeError', () => {
    const err = new Error('msg');
    err.name = 'CustomError';
    expect(describeError(err)).toEqual({ name: 'CustomError', message: 'msg' });
    expect(describeError({ name: 'ObjErr', message: 'hello' })).toEqual({ name: 'ObjErr', message: 'hello' });
    expect(describeError('plain')).toEqual({ name: '', message: 'plain' });
    expect(describeError(42)).toEqual({ name: '', message: '' });
  });
});
