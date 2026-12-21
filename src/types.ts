export type AppMode = 'idle' | 'waiting' | 'playing' | 'error';

export type PreviewState = 'off' | 'starting' | 'live' | 'unavailable';

export interface RecordingInterval {
  start: number;
  end: number;
  base: number;
}

export interface ClippedAudioSlice {
  offset: number;
  count: number;
  time: number;
}

export interface PlaybackAnchor {
  pos: number;
  when: number;
}

export interface ScheduledAudioSlice {
  skip: number;
  count: number;
  when: number;
}

export interface EncodedClip {
  id: number;
  chunk: EncodedVideoChunk;
  time: number;
  key: boolean;
}

export interface AudioSampleChunk {
  id: number;
  time: number;
  data: Int16Array;
}

export interface EncodeSize {
  width: number;
  height: number;
  needsScale: boolean;
}

export interface CameraTarget {
  deviceId?: string | undefined;
  facingMode?: string | undefined;
  exactFacing?: boolean | undefined;
  previousDeviceId?: string | undefined;
}

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
}

export interface StartPreviewResult {
  ok: boolean;
  epoch?: number | undefined;
  error?: unknown;
}

export interface BeginResult {
  ok: boolean;
  epoch: number;
}

export interface StopSessionOptions {
  preserveSwitch?: boolean | undefined;
  keepTracks?: Set<MediaStreamTrack> | undefined;
  keepPreview?: boolean | undefined;
  resetMessage?: boolean | undefined;
  clearCanvas?: boolean | undefined;
}

export interface AppDomElements {
  screen: HTMLElement;
  playback: HTMLCanvasElement;
  capture: HTMLVideoElement;
  status: HTMLElement;
  delayBadge: HTMLElement;
  overlay: HTMLElement;
  headline: HTMLElement;
  detail: HTMLElement;
  start: HTMLButtonElement;
  pause: HTMLButtonElement;
  explain: HTMLElement;
  minutes: HTMLInputElement;
  seconds: HTMLInputElement;
  audio: HTMLInputElement;
  cameraName: HTMLElement;
  camera: HTMLButtonElement;
  tech: HTMLElement;
  deltaButtons: readonly HTMLButtonElement[];
}

export interface AppRuntimeState {
  mode: AppMode;
  previewState: PreviewState;
  delay: number;
  cameraId: string;
  cameraFacing: string;
  switchingCamera: boolean;
  busy: boolean;
  paused: boolean;
  started: boolean;
  hasStream: boolean;
  activeTrack: MediaStreamTrack | null;
  cameras: readonly CameraDeviceInfo[];
  frozenFrameReady: boolean;
  epoch: number;
  cameraSwitchRequest: number;
  encWidth: number;
  encHeight: number;
}

export interface OkkakeApp {
  init(): void;
  getState(): AppRuntimeState;
  startPreview(target?: CameraTarget, preserveSwitch?: boolean): Promise<StartPreviewResult>;
  changeCamera(): Promise<void>;
  begin(target?: CameraTarget, preserveSwitch?: boolean): Promise<BeginResult | undefined>;
  stopSession(options?: StopSessionOptions): void;
  pauseAll(): void;
  resumeAll(): Promise<void>;
  changeDelay(value: number): void;
  fail(err: unknown, preserveSwitch?: boolean): void;
  dispose(): void;
}
