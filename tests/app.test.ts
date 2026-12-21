import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const rootDir = path.resolve(import.meta.dirname, '..');

function loadBuiltScript(): string {
  const html = fs.readFileSync(path.join(rootDir, 'dist', 'index.html'), 'utf8');
  const match = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (match === null || match[1] === undefined) {
    throw new Error('dist/index.html からインラインスクリプトを取得できません。');
  }
  return match[1];
}

const flush = (ticks = 20): Promise<void> =>
  ticks <= 0 ? Promise.resolve() : Promise.resolve().then(() => flush(ticks - 1));

type Listener = (event?: unknown) => void;

class MockElement {
  readonly id: string;
  textContent = '';
  value = '';
  checked = false;
  disabled = false;
  hidden = false;
  dataset: Record<string, string> = {};
  readonly #classes = new Set<string>();
  readonly #listeners = new Map<string, Set<Listener>>();

  constructor(id = '') {
    this.id = id;
  }

  readonly classList = {
    toggle: (name: string, force?: boolean): boolean => {
      if (force === undefined) {
        if (this.#classes.has(name)) {
          this.#classes.delete(name);
          return false;
        }
        this.#classes.add(name);
        return true;
      }
      if (force) {
        this.#classes.add(name);
      } else {
        this.#classes.delete(name);
      }
      return force;
    },
    contains: (name: string): boolean => this.#classes.has(name)
  };

  addEventListener(type: string, fn: Listener): void {
    let set = this.#listeners.get(type);
    if (set === undefined) {
      set = new Set<Listener>();
      this.#listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.#listeners.get(type)?.delete(fn);
  }

  dispatch(type: string, event?: unknown): void {
    const set = this.#listeners.get(type);
    if (set === undefined) {
      return;
    }
    for (const fn of set) {
      fn(event);
    }
  }

  click(): void {
    this.dispatch('click');
  }
}

class MockButton extends MockElement {}
class MockInput extends MockElement {}

class MockCanvas extends MockElement {
  width = 1280;
  height = 720;
  drawCount = 0;

  getContext(): { fillStyle: string; fillRect: () => void; drawImage: () => void } {
    return {
      fillStyle: '',
      fillRect: (): void => {
        return;
      },
      drawImage: (): void => {
        this.drawCount++;
      }
    };
  }
}

class MockVideo extends MockElement {
  videoWidth = 1280;
  videoHeight = 720;
  readyState = 4;
  srcObject: MockStream | null = null;
  muted = true;
  #seq = 0;
  #queue = new Map<number, (now: number, meta: Record<string, never>) => void>();

  async play(): Promise<void> {
    await Promise.resolve();
  }

  pause(): void {
    return;
  }

  requestVideoFrameCallback(cb: (now: number, meta: Record<string, never>) => void): number {
    const handle = ++this.#seq;
    this.#queue.set(handle, cb);
    return handle;
  }

  cancelVideoFrameCallback(handle: number): void {
    this.#queue.delete(handle);
  }

  fireFrame(): void {
    const entries = [...this.#queue.entries()];
    this.#queue.clear();
    for (const [, cb] of entries) {
      cb(0, {});
    }
  }
}

class MockTrack {
  readonly kind: 'video' | 'audio';
  readonly id: string;
  readonly label: string;
  readyState: 'live' | 'ended' = 'live';
  stopped = false;
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #settings: { deviceId: string; facingMode: string; width: number; height: number };

  constructor(params: {
    kind?: 'video' | 'audio';
    id: string;
    label?: string;
    facingMode: string;
    settingsDeviceId?: string;
    width?: number;
    height?: number;
  }) {
    this.kind = params.kind ?? 'video';
    this.id = params.id;
    this.label = params.label ?? '';
    this.#settings = {
      deviceId: params.settingsDeviceId ?? params.id,
      facingMode: params.facingMode,
      width: params.width ?? 1280,
      height: params.height ?? 720
    };
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.#listeners.get(type);
    if (set === undefined) {
      set = new Set<Listener>();
      this.#listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.#listeners.get(type)?.delete(fn);
  }

  emitEnded(): void {
    const set = this.#listeners.get('ended');
    if (set !== undefined) {
      for (const fn of set) {
        fn();
      }
    }
  }

  getSettings(): { deviceId: string; facingMode: string; width: number; height: number } {
    return { ...this.#settings };
  }

  stop(): void {
    this.stopped = true;
    this.readyState = 'ended';
  }
}

class MockStream {
  readonly #tracks: MockTrack[];

  constructor(tracks: MockTrack[] = []) {
    this.#tracks = [...tracks];
  }

  getTracks(): MockTrack[] {
    return [...this.#tracks];
  }

  getVideoTracks(): MockTrack[] {
    return this.#tracks.filter((t) => t.kind === 'video');
  }

  getAudioTracks(): MockTrack[] {
    return this.#tracks.filter((t) => t.kind === 'audio');
  }

  addTrack(track: MockTrack): void {
    this.#tracks.push(track);
  }
}

interface MockDevice {
  kind: 'videoinput' | 'audioinput';
  deviceId: string;
  label: string;
}

interface MockVideoConstraints {
  deviceId?: { exact?: string };
  facingMode?: string | { exact?: string };
}

interface MockGetUserMediaArgs {
  video?: boolean | MockVideoConstraints;
  audio?: boolean | Record<string, boolean | number>;
}

interface MockAppHarness {
  get(id: string): MockElement;
  canvas: MockCanvas;
  video: MockVideo;
  gUMCalls: MockGetUserMediaArgs[];
  createdTracks: MockTrack[];
  liveTracks(): MockTrack[];
  advanceTime(seconds: number): void;
  fireRaf(): void;
  emitPageHide(): void;
}

function makeDomError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

function createHarness(params: {
  enumerateImpl: () => MockDevice[];
  getUserMediaImpl: (constraints: MockGetUserMediaArgs) => MockTrack | MockStream | Promise<MockTrack | MockStream>;
}): MockAppHarness {
  const elements = new Map<string, MockElement>();
  const plainIds = [
    'screen',
    'status',
    'delayBadge',
    'overlay',
    'headline',
    'detail',
    'explain',
    'cameraName',
    'tech'
  ];
  for (const id of plainIds) {
    elements.set(id, new MockElement(id));
  }
  const canvas = new MockCanvas('playback');
  const video = new MockVideo('capture');
  elements.set('playback', canvas);
  elements.set('capture', video);
  for (const id of ['start', 'pause', 'camera']) {
    elements.set(id, new MockButton(id));
  }
  for (const id of ['minutes', 'seconds', 'audio']) {
    elements.set(id, new MockInput(id));
  }

  const gUMCalls: MockGetUserMediaArgs[] = [];
  const createdTracks: MockTrack[] = [];
  const rafQueue = new Map<number, () => void>();
  let rafSeq = 0;
  let nowSec = 0;
  let activeEncoderOutput: ((chunk: { timestamp: number; type: 'key' | 'delta'; byteLength: number }) => void) | null = null;
  let activeDecoderOutput: ((frame: { timestamp: number; close: () => void }) => void) | null = null;
  const winListeners = new Map<string, Set<Listener>>();
  const docListeners = new Map<string, Set<Listener>>();

  class MockAudioContext {
    currentTime = 0;
    sampleRate = 48000;
    outputLatency = 0;
    baseLatency = 0;
    constructor() {
      this.currentTime = nowSec;
      activeCtxList.push(this);
    }
    async resume(): Promise<void> {
      await Promise.resolve();
    }
    async close(): Promise<void> {
      await Promise.resolve();
    }
    getOutputTimestamp(): { contextTime: number; performanceTime: number } {
      return { contextTime: this.currentTime, performanceTime: nowSec * 1000 };
    }
    createScriptProcessor(): { connect: () => void; disconnect: () => void; onaudioprocess: null } {
      return {
        connect: (): void => {
          return;
        },
        disconnect: (): void => {
          return;
        },
        onaudioprocess: null
      };
    }
    createMediaStreamSource(): { connect: () => void; disconnect: () => void } {
      return {
        connect: (): void => {
          return;
        },
        disconnect: (): void => {
          return;
        }
      };
    }
    createBuffer(): { getChannelData: () => Float32Array } {
      return { getChannelData: (): Float32Array => new Float32Array(1) };
    }
    createBufferSource(): {
      buffer: unknown;
      connect: () => void;
      disconnect: () => void;
      start: () => void;
      stop: () => void;
      addEventListener: () => void;
      removeEventListener: () => void;
    } {
      return {
        buffer: null,
        connect: (): void => {
          return;
        },
        disconnect: (): void => {
          return;
        },
        start: (): void => {
          return;
        },
        stop: (): void => {
          return;
        },
        addEventListener: (): void => {
          return;
        },
        removeEventListener: (): void => {
          return;
        }
      };
    }
  }
  const activeCtxList: MockAudioContext[] = [];

  class MockVideoEncoder {
    encodeQueueSize = 0;
    constructor(init: { output: (chunk: { timestamp: number; type: 'key' | 'delta'; byteLength: number }) => void }) {
      activeEncoderOutput = init.output;
    }
    static async isConfigSupported(): Promise<{ supported: boolean }> {
      await Promise.resolve();
      return { supported: true };
    }
    configure(): void {
      return;
    }
    encode(_frame: MockVideoFrame, opts: { keyFrame?: boolean }): void {
      if (activeEncoderOutput !== null) {
        activeEncoderOutput({
          timestamp: _frame.timestamp,
          type: opts.keyFrame === true ? 'key' : 'delta',
          byteLength: 1024
        });
      }
    }
    close(): void {
      return;
    }
  }

  class MockVideoDecoder {
    decodeQueueSize = 0;
    constructor(init: { output: (frame: { timestamp: number; close: () => void }) => void }) {
      activeDecoderOutput = init.output;
    }
    configure(): void {
      return;
    }
    decode(chunk: { timestamp: number }): void {
      if (activeDecoderOutput !== null) {
        activeDecoderOutput({
          timestamp: chunk.timestamp,
          close: (): void => {
            return;
          }
        });
      }
    }
    close(): void {
      return;
    }
  }

  class MockVideoFrame {
    readonly timestamp: number;
    constructor(_source: unknown, init: { timestamp: number }) {
      this.timestamp = init.timestamp;
    }
    close(): void {
      return;
    }
  }

  const mediaDevices = {
    enumerateDevices: async (): Promise<MockDevice[]> => {
      await Promise.resolve();
      return params.enumerateImpl();
    },
    getUserMedia: async (constraints: MockGetUserMediaArgs): Promise<MockStream> => {
      gUMCalls.push(constraints);
      const result = await params.getUserMediaImpl(constraints);
      if (result instanceof MockStream) {
        for (const t of result.getTracks()) {
          createdTracks.push(t);
        }
        return result;
      }
      createdTracks.push(result);
      return new MockStream([result]);
    },
    addEventListener: (): void => {
      return;
    },
    removeEventListener: (): void => {
      return;
    }
  };

  const sandbox = {
    console,
    Math,
    Number,
    String,
    Set,
    Map,
    Promise,
    Error,
    Int16Array,
    Float32Array,
    Object,
    Array,
    isFinite,
    setTimeout,
    clearTimeout,
    performance: { now: (): number => nowSec * 1000 },
    navigator: { mediaDevices, wakeLock: undefined },
    document: {
      hidden: false,
      getElementById: (id: string): MockElement | null => elements.get(id) ?? null,
      querySelectorAll: (): MockButton[] => [],
      createElement: (tag: string): MockElement => (tag === 'canvas' ? new MockCanvas() : new MockElement()),
      addEventListener: (type: string, fn: Listener): void => {
        let set = docListeners.get(type);
        if (set === undefined) {
          set = new Set<Listener>();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: Listener): void => {
        docListeners.get(type)?.delete(fn);
      }
    },
    window: {
      isSecureContext: true,
      VideoEncoder: MockVideoEncoder,
      VideoDecoder: MockVideoDecoder,
      addEventListener: (type: string, fn: Listener): void => {
        let set = winListeners.get(type);
        if (set === undefined) {
          set = new Set<Listener>();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: Listener): void => {
        winListeners.get(type)?.delete(fn);
      }
    },
    HTMLElement: MockElement,
    HTMLCanvasElement: MockCanvas,
    HTMLVideoElement: MockVideo,
    HTMLButtonElement: MockButton,
    HTMLInputElement: MockInput,
    MediaStream: MockStream,
    AudioContext: MockAudioContext,
    VideoEncoder: MockVideoEncoder,
    VideoDecoder: MockVideoDecoder,
    VideoFrame: MockVideoFrame,
    requestAnimationFrame: (cb: () => void): number => {
      const id = ++rafSeq;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number): void => {
      rafQueue.delete(id);
    }
  };

  vm.runInContext(loadBuiltScript(), vm.createContext(sandbox), { filename: 'dist/index.html' });

  return {
    get: (id: string): MockElement => {
      const el = elements.get(id);
      if (el === undefined) {
        throw new Error(`Missing mock element: ${id}`);
      }
      return el;
    },
    canvas,
    video,
    gUMCalls,
    createdTracks,
    liveTracks: (): MockTrack[] => createdTracks.filter((t) => !t.stopped),
    advanceTime: (seconds: number): void => {
      nowSec += seconds;
      for (const ctx of activeCtxList) {
        ctx.currentTime = nowSec;
      }
    },
    fireRaf: (): void => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) {
        cb();
      }
    },
    emitPageHide: (): void => {
      const set = winListeners.get('pagehide');
      if (set !== undefined) {
        for (const fn of set) {
          fn();
        }
      }
    }
  };
}

function readRequestedDeviceId(constraints: MockGetUserMediaArgs | undefined): string {
  if (constraints === undefined || typeof constraints.video !== 'object' || constraints.video === null) {
    return '';
  }
  return constraints.video.deviceId?.exact ?? '';
}

function readRequestedFacing(constraints: MockGetUserMediaArgs | undefined): string {
  if (constraints === undefined || typeof constraints.video !== 'object' || constraints.video === null) {
    return '';
  }
  const fm = constraints.video.facingMode;
  if (typeof fm === 'string') {
    return fm;
  }
  return fm?.exact ?? '';
}

describe('Okkake Saisei San built app integration', () => {
  it('switches between two deviceId cameras during live preview and stops old tracks', async () => {
    const devices: MockDevice[] = [
      { kind: 'videoinput', deviceId: 'cam1', label: 'Front' },
      { kind: 'videoinput', deviceId: 'cam2', label: 'Back' }
    ];
    const h = createHarness({
      enumerateImpl: () => devices,
      getUserMediaImpl: (c) =>
        readRequestedDeviceId(c) === 'cam2'
          ? new MockTrack({ id: 'cam2', label: 'Back', facingMode: 'environment' })
          : new MockTrack({ id: 'cam1', label: 'Front', facingMode: 'user' })
    });
    await flush();
    expect(h.get('status').textContent).toBe('● いまのカメラ（まだためていないよ）');
    expect(h.get('cameraName').textContent).toBe('カメラ 1 / 2（まえ）');
    const drawBefore = h.canvas.drawCount;

    h.get('camera').click();
    await flush();
    expect(h.get('cameraName').textContent).toBe('カメラ 2 / 2（うしろ）');
    expect(h.canvas.drawCount).toBeGreaterThan(drawBefore);
    expect(h.liveTracks()).toHaveLength(1);

    h.get('camera').click();
    await flush();
    expect(h.get('cameraName').textContent).toBe('カメラ 1 / 2（まえ）');
    expect(h.liveTracks()).toHaveLength(1);
  });

  it('switches via exact facingMode when enumerateDevices returns empty deviceIds', async () => {
    const devices: MockDevice[] = [
      { kind: 'videoinput', deviceId: '', label: '' },
      { kind: 'videoinput', deviceId: '', label: '' }
    ];
    const h = createHarness({
      enumerateImpl: () => devices,
      getUserMediaImpl: (c) =>
        readRequestedFacing(c) === 'environment'
          ? new MockTrack({ id: 'env', settingsDeviceId: '', facingMode: 'environment' })
          : new MockTrack({ id: 'usr', settingsDeviceId: '', facingMode: 'user' })
    });
    await flush();
    expect(h.get('cameraName').textContent).toContain('（まえ）');

    h.get('camera').click();
    await flush();
    expect(readRequestedFacing(h.gUMCalls[1])).toBe('environment');
    expect(h.get('cameraName').textContent).toContain('（うしろ）');
    expect(h.liveTracks()).toHaveLength(1);

    h.get('camera').click();
    await flush();
    expect(readRequestedFacing(h.gUMCalls[2])).toBe('user');
    expect(h.liveTracks()).toHaveLength(1);
  });

  it('restores original camera when preview switch fails', async () => {
    const devices: MockDevice[] = [
      { kind: 'videoinput', deviceId: 'cam1', label: 'Front' },
      { kind: 'videoinput', deviceId: 'cam2', label: 'Back' }
    ];
    const h = createHarness({
      enumerateImpl: () => devices,
      getUserMediaImpl: (c) => {
        if (readRequestedDeviceId(c) === 'cam2') {
          throw makeDomError('NotReadableError');
        }
        return new MockTrack({ id: 'cam1', label: 'Front', facingMode: 'user' });
      }
    });
    await flush();
    h.get('camera').click();
    await flush();
    expect(h.get('cameraName').textContent).toBe('カメラ 1 / 2（まえ）');
    expect(h.get('explain').textContent).toBe('べつのカメラに かえられなかったよ。もとのカメラにもどしたよ。');
    expect(h.liveTracks()).toHaveLength(1);
  });

  it('recovers from true error mode (after failed begin) when switching camera', async () => {
    const devices: MockDevice[] = [
      { kind: 'videoinput', deviceId: 'cam1', label: 'Front' },
      { kind: 'videoinput', deviceId: 'cam2', label: 'Back' }
    ];
    let failCam1 = false;
    const h = createHarness({
      enumerateImpl: () => devices,
      getUserMediaImpl: (c) => {
        if (readRequestedDeviceId(c) === 'cam2') {
          return new MockTrack({ id: 'cam2', label: 'Back', facingMode: 'environment' });
        }
        if (failCam1) {
          throw makeDomError('NotReadableError');
        }
        return new MockTrack({ id: 'cam1', label: 'Front', facingMode: 'user' });
      }
    });
    await flush();
    failCam1 = true;
    const cam1Track = h.liveTracks()[0];
    if (cam1Track !== undefined) {
      cam1Track.emitEnded();
    }
    await flush();
    h.get('start').click();
    await flush();
    expect(h.get('status').textContent).toBe('● たしかめてね');

    h.get('camera').click();
    await flush();
    expect(h.get('status').textContent).toBe('● いまのカメラ（まだためていないよ）');
    expect(h.get('cameraName').textContent).toBe('カメラ 2 / 2（うしろ）');
  });

  it('falls back to track.label when getSettings().deviceId is empty', async () => {
    const devices: MockDevice[] = [
      { kind: 'videoinput', deviceId: 'cam1', label: 'Integrated Front' },
      { kind: 'videoinput', deviceId: 'cam2', label: 'USB Rear' }
    ];
    const h = createHarness({
      enumerateImpl: () => devices,
      getUserMediaImpl: (c) =>
        readRequestedDeviceId(c) === 'cam2'
          ? new MockTrack({ id: 't2', settingsDeviceId: '', label: 'USB Rear', facingMode: 'environment' })
          : new MockTrack({ id: 't1', settingsDeviceId: '', label: 'Integrated Front', facingMode: 'user' })
    });
    await flush();
    h.get('camera').click();
    await flush();
    expect(readRequestedDeviceId(h.gUMCalls[1])).toBe('cam2');
    expect(h.liveTracks()).toHaveLength(1);
  });

  it('avoids races and leaked tracks when switching during initial pending preview', async () => {
    const devices: MockDevice[] = [
      { kind: 'videoinput', deviceId: 'cam1', label: 'Front' },
      { kind: 'videoinput', deviceId: 'cam2', label: 'Back' }
    ];
    const deferred: { resolve: ((track: MockTrack) => void) | null } = { resolve: null };
    let first = true;
    const h = createHarness({
      enumerateImpl: () => devices,
      getUserMediaImpl: (c) => {
        if (first) {
          first = false;
          return new Promise<MockTrack>((resolve) => {
            deferred.resolve = resolve;
          });
        }
        return readRequestedDeviceId(c) === 'cam2'
          ? new MockTrack({ id: 'cam2', label: 'Back', facingMode: 'environment' })
          : new MockTrack({ id: 'cam1', label: 'Front', facingMode: 'user' });
      }
    });
    await flush();
    expect(h.get('status').textContent).toBe('◷ カメラをじゅんび中');
    h.get('camera').click();
    await flush();
    if (deferred.resolve !== null) {
      deferred.resolve(new MockTrack({ id: 'stale-cam1', settingsDeviceId: 'cam1', facingMode: 'user' }));
    }
    await flush();
    const stale = h.createdTracks.find((t) => t.id === 'stale-cam1');
    expect(stale?.stopped).toBe(true);
    expect(h.get('status').textContent).toBe('● いまのカメラ（まだためていないよ）');
    expect(h.liveTracks()).toHaveLength(1);
  });

  it('switches cameras during recording and recovers original camera on failure', async () => {
    const devices: MockDevice[] = [
      { kind: 'videoinput', deviceId: 'cam1', label: 'Front' },
      { kind: 'videoinput', deviceId: 'cam2', label: 'Back' }
    ];
    let failCam2 = false;
    const h = createHarness({
      enumerateImpl: () => devices,
      getUserMediaImpl: (c) => {
        if (readRequestedDeviceId(c) === 'cam2') {
          if (failCam2) {
            throw makeDomError('NotReadableError');
          }
          return new MockTrack({ id: 'cam2', label: 'Back', facingMode: 'environment' });
        }
        return new MockTrack({ id: 'cam1', label: 'Front', facingMode: 'user' });
      }
    });
    await flush();
    h.get('start').click();
    await flush();
    expect(h.get('screen').classList.contains('frosted')).toBe(true);

    h.get('camera').click();
    await flush();
    expect(h.get('cameraName').textContent).toBe('カメラ 2 / 2（うしろ）');
    expect(h.get('explain').textContent).toBe('カメラをかえたよ。どうがを はじめから ためるよ。');
    expect(h.liveTracks()).toHaveLength(1);

    h.get('camera').click();
    await flush();
    failCam2 = true;
    h.get('camera').click();
    await flush();
    expect(h.get('cameraName').textContent).toBe('カメラ 1 / 2（まえ）');
    expect(h.get('explain').textContent).toBe('べつのカメラに かえられなかったよ。もとのカメラで ためなおすよ。');
    expect(h.liveTracks()).toHaveLength(1);
  });

  it('freezes frame with frost on start, clears frost on first delayed paint, resyncs delay changed while paused, and returns to preview on stop', async () => {
    const devices: MockDevice[] = [{ kind: 'videoinput', deviceId: 'cam1', label: 'Front' }];
    const h = createHarness({
      enumerateImpl: () => devices,
      getUserMediaImpl: () => new MockTrack({ id: 'cam1', label: 'Front', facingMode: 'user' })
    });
    await flush();
    h.get('minutes').value = '0';
    h.get('seconds').value = '2';
    h.get('seconds').dispatch('change');
    expect(h.get('delayBadge').textContent).toBe('2秒 あと');

    const drawBeforeStart = h.canvas.drawCount;
    h.get('start').click();
    await flush();
    expect(h.canvas.drawCount).toBeGreaterThan(drawBeforeStart);
    expect(h.get('screen').classList.contains('frosted')).toBe(true);
    expect(h.get('overlay').hidden).toBe(false);

    // Record frames at 0.0s, 1.1s, 2.2s
    h.video.fireFrame();
    h.advanceTime(1.1);
    h.video.fireFrame();
    h.advanceTime(1.1);
    h.video.fireFrame();

    // Waiting -> playing transition
    h.fireRaf();
    // Advance past anchor.when (+0.2s) so first delayed frame renders and clears frost
    h.advanceTime(0.3);
    h.fireRaf();
    expect(h.get('status').textContent).toBe('● あとから見ているよ');
    expect(h.get('screen').classList.contains('frosted')).toBe(false);
    expect(h.get('overlay').hidden).toBe(true);

    // Pause, change delay to 5s (insufficient buffer), resume -> back to waiting frosted
    h.get('pause').click();
    expect(h.get('status').textContent).toBe('Ⅱ おやすみ中');
    h.get('seconds').value = '5';
    h.get('seconds').dispatch('change');
    expect(h.get('explain').textContent).toBe('あたらしい時間に したよ。「つづける」で あわせるよ。');
    h.get('pause').click();
    await flush();
    expect(h.get('screen').classList.contains('frosted')).toBe(true);
    expect(h.get('explain').textContent).toBe('あたらしい時間に あわせて つづけるよ。');

    // Stop -> keep live preview
    h.get('start').click();
    await flush();
    expect(h.get('status').textContent).toBe('● いまのカメラ（まだためていないよ）');
    expect(h.get('screen').classList.contains('frosted')).toBe(false);
    expect(h.liveTracks()).toHaveLength(1);

    // pagehide -> stop all tracks
    h.emitPageHide();
    expect(h.liveTracks()).toHaveLength(0);
  });
});
