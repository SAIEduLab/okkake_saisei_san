import {
  BASE_HEIGHT,
  BASE_WIDTH,
  MAX_DELAY_SECONDS,
  clipAudio,
  computeBitrate,
  computeEncodeSize,
  facingLabel,
  formatDelay,
  keyIndex,
  logicalAt,
  playbackTime,
  scheduleSlice
} from './pure.ts';
import {
  describeError,
  hasScriptProcessor,
  hasVideoFrameCallback,
  hasWakeLock,
  ignoreCleanupError,
  ignorePromiseError,
  readOutputTimestamp,
  waitForVideoSize
} from './media.ts';
import type {
  AppDomElements,
  AppMode,
  AppRuntimeState,
  AudioSampleChunk,
  BeginResult,
  CameraDeviceInfo,
  CameraTarget,
  EncodedClip,
  OkkakeApp,
  PlaybackAnchor,
  PreviewState,
  RecordingInterval,
  StartPreviewResult,
  StopSessionOptions
} from './types.ts';

export interface AppEnvironment {
  readonly appVersion: string;
  readonly isSecureContext: boolean;
  readonly win: Window;
  readonly doc: Document;
  readonly nav: Navigator;
  readonly now: () => number;
  readonly raf: (cb: FrameRequestCallback) => number;
  readonly caf: (id: number) => void;
  readonly createAudioContext: () => AudioContext;
  readonly createMediaStream: (tracks?: MediaStreamTrack[]) => MediaStream;
  readonly isVideoConfigSupported: (config: VideoEncoderConfig) => Promise<VideoEncoderSupport>;
  readonly createVideoEncoder: (init: VideoEncoderInit) => VideoEncoder;
  readonly createVideoDecoder: (init: VideoDecoderInit) => VideoDecoder;
  readonly createVideoFrame: (source: CanvasImageSource, init: VideoFrameInit) => VideoFrame;
  readonly hasVideoCodecs: () => boolean;
}

function createDefaultEnvironment(appVersion: string): AppEnvironment {
  return {
    appVersion,
    isSecureContext: window.isSecureContext,
    win: window,
    doc: document,
    nav: navigator,
    now: () => performance.now(),
    raf: (cb) => requestAnimationFrame(cb),
    caf: (id) => {
      cancelAnimationFrame(id);
    },
    createAudioContext: () => new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }),
    createMediaStream: (tracks) => (tracks === undefined ? new MediaStream() : new MediaStream(tracks)),
    isVideoConfigSupported: (config) => VideoEncoder.isConfigSupported(config),
    createVideoEncoder: (init) => new VideoEncoder(init),
    createVideoDecoder: (init) => new VideoDecoder(init),
    createVideoFrame: (source, init) => new VideoFrame(source, init),
    hasVideoCodecs: () =>
      typeof window.VideoEncoder === 'function' && typeof window.VideoDecoder === 'function'
  };
}

function readTrackDeviceId(track: MediaStreamTrack | undefined): string {
  const settings = track?.getSettings();
  return typeof settings?.deviceId === 'string' ? settings.deviceId : '';
}

function readTrackFacingMode(track: MediaStreamTrack | undefined): string {
  const settings = track?.getSettings();
  return typeof settings?.facingMode === 'string' ? settings.facingMode : '';
}

function buildVideoConstraints(requested: CameraTarget): MediaTrackConstraints {
  const base: MediaTrackConstraints = {
    width: { ideal: BASE_WIDTH },
    height: { ideal: BASE_HEIGHT },
    frameRate: { ideal: 30, max: 30 }
  };
  if (requested.deviceId !== undefined && requested.deviceId !== '') {
    base.deviceId = { exact: requested.deviceId };
    return base;
  }
  const facing = requested.facingMode !== undefined && requested.facingMode !== '' ? requested.facingMode : 'user';
  base.facingMode = requested.exactFacing === true ? { exact: facing } : facing;
  return base;
}

const trackEndedHandlers = new WeakMap<MediaStreamTrack, () => void>();

function clearTrackEndedHandler(track: MediaStreamTrack): void {
  const prev = trackEndedHandlers.get(track);
  if (prev !== undefined) {
    track.removeEventListener('ended', prev);
    trackEndedHandlers.delete(track);
  }
}

function setTrackEndedHandler(track: MediaStreamTrack, handler: () => void): void {
  clearTrackEndedHandler(track);
  trackEndedHandlers.set(track, handler);
  track.addEventListener('ended', handler);
}

function stopTracksQuietly(tracks: Iterable<MediaStreamTrack>): void {
  for (const track of tracks) {
    clearTrackEndedHandler(track);
    track.stop();
  }
}

export function createOkkakeApp(
  dom: AppDomElements,
  envOverrides?: Partial<AppEnvironment>,
  appVersion = '0.2.0'
): OkkakeApp {
  const baseEnv = createDefaultEnvironment(appVersion);
  const env: AppEnvironment = envOverrides === undefined ? baseEnv : { ...baseEnv, ...envOverrides };

  const paintCtx = dom.playback.getContext('2d', { alpha: false });
  if (paintCtx === null) {
    throw new Error('キャンバス描画コンテキストを作成できません。');
  }
  const paint: CanvasRenderingContext2D = paintCtx;
  dom.playback.width = BASE_WIDTH;
  dom.playback.height = BASE_HEIGHT;

  let delay = 10;
  let mode: AppMode = 'idle';
  let epoch = 0;
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let input: MediaStreamAudioSourceNode | null = null;
  let work: ScriptProcessorNode | null = null;
  let encoder: VideoEncoder | null = null;
  let decoder: VideoDecoder | null = null;
  let decoderEpoch = 0;
  let intervals: RecordingInterval[] = [];
  let clips: EncodedClip[] = [];
  let sounds: AudioSampleChunk[] = [];
  let frames: VideoFrame[] = [];
  let bytes = 0;
  let audioBytes = 0;
  let clipID = 0;
  let audioID = 0;
  let decodeNext = 0;
  let audioNext = 0;
  let anchor: PlaybackAnchor | null = null;
  let pausedPos = 0;
  let paused = false;
  let busy = false;
  let cameras: CameraDeviceInfo[] = [];
  let cameraId = '';
  let captureHandle: number | null = null;
  let animation: number | null = null;
  let lastKey = -10;
  let lastFrameTime = -1;
  let lastPaint = -1;
  let lastTick = 0;
  let wake: WakeLockSentinel | null = null;
  const sourceNodes = new Set<AudioBufferSourceNode>();
  let playStartedAt = 0;
  let started = false;
  let pendingCaptureTracks = new Set<MediaStreamTrack>();
  let cameraListRequest = 0;
  let cameraSwitchRequest = 0;
  let switchingCamera = false;
  let cameraFacing = 'user';
  let encWidth = BASE_WIDTH;
  let encHeight = BASE_HEIGHT;
  let encNeedsScale = false;
  let scaleCanvas: HTMLCanvasElement | null = null;
  let scaleCtx: CanvasRenderingContext2D | null = null;
  let previewState: PreviewState = 'off';
  let previewEpoch = 0;
  let previewHandle: number | null = null;
  let previewRaf: number | null = null;
  let frozenFrameReady = false;
  let delayChangedWhilePaused = false;

  const recordNow = (): number | null => (ctx !== null ? logicalAt(ctx.currentTime, intervals) : null);
  const tail = (): number => {
    const last = clips[clips.length - 1];
    return last !== undefined ? last.time : 0;
  };
  const soundTail = (): number => {
    const last = sounds[sounds.length - 1];
    if (last === undefined || ctx === null) {
      return 0;
    }
    return last.time + last.data.length / ctx.sampleRate;
  };
  const availableEnd = (): number => (dom.audio.checked ? Math.min(tail(), soundTail()) : tail());

  const message = (text: string): void => {
    dom.explain.textContent = text;
  };

  const paintBlank = (): void => {
    paint.fillStyle = '#172b3a';
    paint.fillRect(0, 0, dom.playback.width, dom.playback.height);
  };

  const syncCanvasSize = (w: number, h: number): boolean => {
    if (dom.playback.width !== w || dom.playback.height !== h) {
      dom.playback.width = w;
      dom.playback.height = h;
      return true;
    }
    return false;
  };

  const updateEncodeGeometry = (): void => {
    const videoTrack = stream?.getVideoTracks()[0];
    const settings = videoTrack?.getSettings();
    const srcW =
      dom.capture.videoWidth > 0
        ? dom.capture.videoWidth
        : typeof settings?.width === 'number' && settings.width > 0
          ? settings.width
          : BASE_WIDTH;
    const srcH =
      dom.capture.videoHeight > 0
        ? dom.capture.videoHeight
        : typeof settings?.height === 'number' && settings.height > 0
          ? settings.height
          : BASE_HEIGHT;
    const size = computeEncodeSize(srcW, srcH);
    encWidth = size.width;
    encHeight = size.height;
    encNeedsScale = size.needsScale;
    if (encNeedsScale) {
      if (scaleCanvas === null) {
        scaleCanvas = env.doc.createElement('canvas');
        scaleCtx = scaleCanvas.getContext('2d', { alpha: false });
      }
      if (scaleCanvas.width !== encWidth || scaleCanvas.height !== encHeight) {
        scaleCanvas.width = encWidth;
        scaleCanvas.height = encHeight;
      }
    }
  };

  const captureCurrentFrameToCanvas = (): boolean => {
    if (dom.capture.readyState < 2 || dom.capture.videoWidth <= 0 || dom.capture.videoHeight <= 0) {
      return false;
    }
    updateEncodeGeometry();
    syncCanvasSize(encWidth, encHeight);
    try {
      paint.drawImage(dom.capture, 0, 0, encWidth, encHeight);
      return true;
    } catch {
      return false;
    }
  };

  const outputClock = (): number => {
    if (ctx === null) {
      return 0;
    }
    const ts = readOutputTimestamp(ctx);
    if (ts !== null) {
      return Math.min(ctx.currentTime, ts.contextTime + Math.max(0, (env.now() - ts.performanceTime) / 1000));
    }
    const outLatency = Number.isFinite(ctx.outputLatency) ? ctx.outputLatency : 0;
    const baseLatency = Number.isFinite(ctx.baseLatency) ? ctx.baseLatency : 0;
    return Math.max(0, ctx.currentTime - outLatency - baseLatency);
  };

  const currentPosition = (): number => (anchor !== null ? playbackTime(anchor, outputClock()) : pausedPos);

  const clearAudio = (): void => {
    for (const node of sourceNodes) {
      ignoreCleanupError(() => {
        node.stop();
      });
      node.disconnect();
    }
    sourceNodes.clear();
  };

  const closeDecoder = (): void => {
    decoderEpoch++;
    const current = decoder;
    decoder = null;
    if (current !== null) {
      ignoreCleanupError(() => {
        current.close();
      });
    }
    for (const frame of frames) {
      frame.close();
    }
    frames = [];
  };

  const stopPreviewLoop = (): void => {
    previewEpoch++;
    if (previewHandle !== null) {
      if (hasVideoFrameCallback(dom.capture)) {
        dom.capture.cancelVideoFrameCallback(previewHandle);
      }
      previewHandle = null;
    }
    if (previewRaf !== null) {
      env.caf(previewRaf);
      previewRaf = null;
    }
  };

  const draw = (): void => {
    const idle = mode === 'idle' || mode === 'error';
    const frosted = !paused && (mode === 'waiting' || (mode === 'playing' && lastPaint < 0));
    dom.screen.classList.toggle('frosted', frosted);
    dom.start.textContent = idle ? '▶ はじめる' : '■ おわる';
    dom.pause.textContent = paused ? '▶ つづける' : 'Ⅱ とめる';
    dom.pause.disabled = idle || busy || (!started && !paused);
    const hasMedia = typeof env.nav.mediaDevices?.getUserMedia === 'function';
    dom.camera.disabled = busy || switchingCamera || !hasMedia;
    dom.camera.textContent = switchingCamera ? '◷ かえているよ' : '⇄ カメラをかえる';
    dom.audio.disabled = busy;
    dom.minutes.value = String(Math.floor(delay / 60));
    dom.seconds.value = String(delay % 60);
    dom.delayBadge.textContent = formatDelay(delay);
    dom.status.textContent =
      mode === 'error'
        ? '● たしかめてね'
        : mode === 'idle'
          ? previewState === 'live'
            ? '● いまのカメラ（まだためていないよ）'
            : previewState === 'starting'
              ? '◷ カメラをじゅんび中'
              : '● はじめる前'
          : busy
            ? '◷ じゅんび中'
            : paused
              ? 'Ⅱ おやすみ中'
              : frosted
                ? '◷ ためているよ'
                : '● あとから見ているよ';
    const cameraIndex = cameras.findIndex((c) => c.deviceId === cameraId);
    const side = stream !== null ? facingLabel(cameraFacing) : '';
    dom.cameraName.textContent =
      cameraIndex >= 0
        ? `カメラ ${cameraIndex + 1} / ${cameras.length}${side}`
        : stream !== null
          ? `カメラを つかっているよ${side}`
          : 'カメラを たしかめるよ';
    dom.overlay.hidden = (mode === 'idle' && previewState === 'live') || (mode === 'playing' && lastPaint >= 0) || paused;
    if (frosted && !busy) {
      const firstClip = clips[0];
      const firstTime = firstClip !== undefined ? firstClip.time : 0;
      const remaining = Math.max(0, Math.ceil(delay - (availableEnd() - firstTime)));
      dom.headline.textContent = `あと ${remaining} 秒`;
      dom.detail.textContent = 'どうがを ためているよ。';
    }
    dom.tech.textContent = `${env.appVersion} 同一時計 ${encWidth}x${encHeight} / ${(bytes / 1048576).toFixed(1)}MB + 音 ${(audioBytes / 1048576).toFixed(1)}MB`;
  };

  const startPreviewLoop = (): void => {
    stopPreviewLoop();
    const token = previewEpoch;
    if (hasVideoFrameCallback(dom.capture)) {
      const step = (): void => {
        if (mode !== 'idle' || token !== previewEpoch || stream === null) {
          return;
        }
        previewHandle = dom.capture.requestVideoFrameCallback(step);
        if (captureCurrentFrameToCanvas() && previewState !== 'live') {
          previewState = 'live';
          draw();
        }
      };
      previewHandle = dom.capture.requestVideoFrameCallback(step);
      return;
    }
    const step = (): void => {
      if (mode !== 'idle' || token !== previewEpoch || stream === null) {
        return;
      }
      previewRaf = env.raf(step);
      if (captureCurrentFrameToCanvas() && previewState !== 'live') {
        previewState = 'live';
        draw();
      }
    };
    previewRaf = env.raf(step);
  };

  const attachPreviewEndedHandler = (track: MediaStreamTrack): void => {
    setTrackEndedHandler(track, (): void => {
      if (mode === 'idle' && stream?.getVideoTracks()[0] === track) {
        stream = null;
        stopPreviewLoop();
        previewState = 'unavailable';
        paintBlank();
        dom.headline.textContent = 'カメラが とまったよ';
        dom.detail.textContent = '「はじめる」か「カメラをかえる」を おしてね。';
        message('カメラが とまったよ。もういちど えらんでね。');
        draw();
      }
    });
  };

  const stopSession = (options?: StopSessionOptions): void => {
    const preserveSwitch = options?.preserveSwitch ?? false;
    const keepTracks = options?.keepTracks ?? new Set<MediaStreamTrack>();
    const keepPreview = options?.keepPreview ?? false;
    const resetMessage = options?.resetMessage ?? true;
    const clearCanvas = options?.clearCanvas ?? true;

    if (!preserveSwitch) {
      cameraSwitchRequest++;
      switchingCamera = false;
    }
    epoch++;
    stopPreviewLoop();
    const liveVideo = keepPreview
      ? (stream?.getVideoTracks().find((track) => track.readyState === 'live') ?? null)
      : null;
    const retained = new Set<MediaStreamTrack>(keepTracks);
    if (liveVideo !== null) {
      retained.add(liveVideo);
    }
    mode = 'idle';
    busy = false;
    paused = false;
    started = false;
    delayChangedWhilePaused = false;
    anchor = null;
    frozenFrameReady = false;
    clearAudio();
    if (animation !== null) {
      env.caf(animation);
      animation = null;
    }
    if (captureHandle !== null) {
      if (hasVideoFrameCallback(dom.capture)) {
        dom.capture.cancelVideoFrameCallback(captureHandle);
      }
      captureHandle = null;
    }
    const activeEncoder = encoder;
    encoder = null;
    if (activeEncoder !== null) {
      ignoreCleanupError(() => {
        activeEncoder.close();
      });
    }
    closeDecoder();
    if (!(keepPreview && liveVideo !== null)) {
      dom.capture.pause();
      dom.capture.srcObject = null;
    }
    const tracksToCheck = new Set<MediaStreamTrack>(pendingCaptureTracks);
    if (stream !== null) {
      for (const track of stream.getTracks()) {
        tracksToCheck.add(track);
      }
    }
    for (const track of tracksToCheck) {
      if (!retained.has(track)) {
        clearTrackEndedHandler(track);
        track.stop();
      }
    }
    pendingCaptureTracks = new Set<MediaStreamTrack>(keepTracks);
    ignoreCleanupError(() => {
      input?.disconnect();
      work?.disconnect();
      if (work !== null) {
        work.onaudioprocess = null;
      }
    });
    input = null;
    work = null;
    const activeCtx = ctx;
    ctx = null;
    if (activeCtx !== null) {
      ignorePromiseError(activeCtx.close());
    }
    const activeWake = wake;
    wake = null;
    if (activeWake !== null) {
      ignorePromiseError(activeWake.release());
    }
    clips = [];
    sounds = [];
    intervals = [];
    bytes = 0;
    audioBytes = 0;
    clipID = 0;
    audioID = 0;
    lastFrameTime = -1;
    lastKey = -10;
    lastPaint = -1;
    pausedPos = 0;
    if (keepPreview && liveVideo !== null) {
      stream = env.createMediaStream([liveVideo]);
      attachPreviewEndedHandler(liveVideo);
      dom.capture.srcObject = stream;
      dom.capture.muted = true;
      ignorePromiseError(dom.capture.play());
      previewState = 'live';
      startPreviewLoop();
      if (resetMessage) {
        message('おしまい。ためた どうがは のこさないよ。うつりかたを たしかめてね。');
      }
    } else {
      stream = null;
      previewState = 'off';
      if (clearCanvas) {
        paintBlank();
        dom.headline.textContent = 'じぶんの うごきを 見よう！';
        dom.detail.textContent = '「はじめる」を おしてね。';
      }
      if (resetMessage) {
        message('おしまい。ためた どうがは のこさないよ。');
      }
    }
    draw();
  };

  const fail = (err: unknown, preserveSwitch = false): void => {
    const info = describeError(err);
    const messages: Record<string, string> = {
      NotAllowedError: 'カメラやマイクの「許可」を先生とたしかめてね。',
      NotFoundError: 'カメラが見つからないよ。',
      NotReadableError: 'ほかのカメラアプリを とじてみてね。',
      OverconstrainedError: 'つかえるカメラを えらんでね。'
    };
    const mapped = messages[info.name];
    const text = mapped !== undefined ? mapped : info.message !== '' ? info.message : 'うまくうごかなかったよ。';
    stopSession({ preserveSwitch, keepPreview: false, resetMessage: false, clearCanvas: true });
    mode = 'error';
    dom.headline.textContent = '先生と たしかめよう';
    dom.detail.textContent = text;
    message(text);
    draw();
  };

  const listCameras = async (): Promise<boolean> => {
    const request = ++cameraListRequest;
    try {
      if (typeof env.nav.mediaDevices?.enumerateDevices !== 'function') {
        return false;
      }
      const devices = await env.nav.mediaDevices.enumerateDevices();
      if (request !== cameraListRequest) {
        return false;
      }
      const seen = new Set<string>();
      const nextList: CameraDeviceInfo[] = [];
      for (const device of devices) {
        if (device.kind === 'videoinput' && device.deviceId !== '' && !seen.has(device.deviceId)) {
          seen.add(device.deviceId);
          nextList.push({ deviceId: device.deviceId, label: device.label });
        }
      }
      cameras = nextList;
      draw();
      return true;
    } catch {
      return false;
    }
  };

  const startPreview = async (
    target: CameraTarget = { deviceId: cameraId, facingMode: cameraFacing },
    preserveSwitch = false
  ): Promise<StartPreviewResult> => {
    if (mode === 'waiting' || mode === 'playing') {
      return { ok: false };
    }
    if (!preserveSwitch && switchingCamera) {
      return { ok: false };
    }
    if (!env.isSecureContext || typeof env.nav.mediaDevices?.getUserMedia !== 'function') {
      previewState = 'unavailable';
      paintBlank();
      dom.headline.textContent = 'カメラをつかえないよ';
      dom.detail.textContent = 'このブラウザでは カメラをひらけないよ。先生とたしかめてね。';
      draw();
      return { ok: false };
    }
    const requested: CameraTarget = { ...target };
    const oldVideo = stream?.getVideoTracks()[0];
    const oldDeviceId = readTrackDeviceId(oldVideo);
    const reuseVideo =
      oldVideo !== undefined &&
      oldVideo.readyState === 'live' &&
      requested.exactFacing !== true &&
      requested.deviceId !== undefined &&
      requested.deviceId !== '' &&
      oldDeviceId === requested.deviceId
        ? oldVideo
        : null;
    if (reuseVideo !== null) {
      mode = 'idle';
      captureCurrentFrameToCanvas();
      previewState = 'live';
      startPreviewLoop();
      await listCameras();
      draw();
      return { ok: true, epoch };
    }
    if (!preserveSwitch) {
      cameraSwitchRequest++;
      switchingCamera = false;
    }
    const token = ++epoch;
    stopPreviewLoop();
    mode = 'idle';
    if (stream !== null) {
      dom.capture.pause();
      dom.capture.srcObject = null;
      stopTracksQuietly(stream.getTracks());
      stream = null;
    }
    previewState = 'starting';
    paintBlank();
    dom.headline.textContent = 'カメラを かくにん中';
    dom.detail.textContent = 'カメラをつかう「許可」をえらんでね。';
    draw();

    let acquired: MediaStream | null = null;
    const releaseAcquired = (): void => {
      if (acquired === null) {
        return;
      }
      if (stream === acquired) {
        dom.capture.pause();
        dom.capture.srcObject = null;
        stream = null;
      }
      stopTracksQuietly(acquired.getTracks());
      acquired = null;
    };

    try {
      const videoRequest = buildVideoConstraints(requested);
      acquired = await env.nav.mediaDevices.getUserMedia({ video: videoRequest, audio: false });
      if (token !== epoch || mode !== 'idle') {
        releaseAcquired();
        return { ok: false, epoch };
      }
      const videoTrack = acquired.getVideoTracks()[0];
      if (videoTrack === undefined) {
        releaseAcquired();
        throw new Error('カメラが見つからないよ。');
      }
      const settingsDeviceId = readTrackDeviceId(videoTrack);
      const settingsFacing = readTrackFacingMode(videoTrack);
      if (
        requested.deviceId !== undefined &&
        requested.deviceId !== '' &&
        settingsDeviceId !== '' &&
        settingsDeviceId !== requested.deviceId
      ) {
        releaseAcquired();
        throw new Error('えらんだカメラに かえられなかったよ。');
      }
      if (
        requested.exactFacing === true &&
        requested.previousDeviceId !== undefined &&
        requested.previousDeviceId !== '' &&
        settingsDeviceId === requested.previousDeviceId
      ) {
        releaseAcquired();
        throw new Error('べつのカメラが 見つからなかったよ。');
      }
      if (
        requested.exactFacing === true &&
        settingsFacing !== '' &&
        requested.facingMode !== undefined &&
        settingsFacing !== requested.facingMode
      ) {
        releaseAcquired();
        throw new Error('べつのカメラが 見つからなかったよ。');
      }
      cameraId = settingsDeviceId !== '' ? settingsDeviceId : (requested.deviceId ?? '');
      cameraFacing = settingsFacing !== '' ? settingsFacing : (requested.facingMode ?? 'user');
      stream = acquired;
      dom.capture.srcObject = stream;
      dom.capture.muted = true;
      await dom.capture.play();
      if (token !== epoch || mode !== 'idle') {
        releaseAcquired();
        return { ok: false, epoch };
      }
      await waitForVideoSize(dom.capture, 1000);
      if (token !== epoch || mode !== 'idle') {
        releaseAcquired();
        return { ok: false, epoch };
      }
      attachPreviewEndedHandler(videoTrack);
      captureCurrentFrameToCanvas();
      previewState = 'live';
      startPreviewLoop();
      await listCameras();
      if (token !== epoch || mode !== 'idle') {
        releaseAcquired();
        return { ok: false, epoch };
      }
      message('うつりかたを たしかめて、「はじめる」を おしてね。');
      draw();
      return { ok: true, epoch: token };
    } catch (err: unknown) {
      releaseAcquired();
      if (token !== epoch || mode !== 'idle') {
        return { ok: false, epoch };
      }
      previewState = 'unavailable';
      paintBlank();
      const info = describeError(err);
      const messages: Record<string, string> = {
        NotAllowedError: 'カメラの「許可」を先生とたしかめてから、「はじめる」をおしてね。',
        NotFoundError: 'カメラが見つからないよ。つないであるか たしかめてね。',
        NotReadableError: 'ほかのカメラアプリを とじてから、「はじめる」をおしてね。',
        OverconstrainedError: 'つかえるカメラを えらんでね。'
      };
      const mapped = messages[info.name];
      const text = mapped !== undefined ? mapped : info.message !== '' ? info.message : 'カメラを たしかめられなかったよ。';
      dom.headline.textContent = 'カメラを たしかめてね';
      dom.detail.textContent = text;
      message(text);
      draw();
      return { ok: false, epoch: token, error: err };
    }
  };

  const trim = (): void => {
    if (paused || clips.length === 0 || ctx === null) {
      return;
    }
    const cutoff = Math.min(tail() - delay - 3, anchor !== null ? currentPosition() - 3 : Infinity);
    const k = keyIndex(clips, cutoff);
    if (k > 0) {
      for (const clip of clips.splice(0, k)) {
        bytes -= clip.chunk.byteLength;
      }
    }
    const firstClip = clips[0];
    const before = firstClip !== undefined ? firstClip.time : 0;
    while (sounds.length > 0) {
      const headSound = sounds[0];
      if (headSound === undefined || headSound.time + headSound.data.length / ctx.sampleRate >= before) {
        break;
      }
      const removed = sounds.shift();
      if (removed !== undefined) {
        audioBytes -= removed.data.byteLength;
      }
    }
    if (bytes > 210 * 1048576 || audioBytes > 125 * 1048576) {
      fail(new Error('メモリがたりなくなったよ。ほかのタブをとじてね。'));
    }
  };

  const feedVideo = (targetTime: number): void => {
    const activeDecoder = decoder;
    if (activeDecoder === null) {
      return;
    }
    for (const clip of clips) {
      if (clip.id < decodeNext) {
        continue;
      }
      if (clip.time > targetTime + 0.35 || activeDecoder.decodeQueueSize >= 10 || frames.length >= 18) {
        break;
      }
      activeDecoder.decode(clip.chunk);
      decodeNext = clip.id + 1;
    }
  };

  const scheduleAudio = (): void => {
    const activeCtx = ctx;
    if (!dom.audio.checked || anchor === null || activeCtx === null) {
      return;
    }
    for (const sound of sounds) {
      if (sound.id < audioNext) {
        continue;
      }
      const when = anchor.when + sound.time - anchor.pos;
      if (when > activeCtx.currentTime + 0.35) {
        break;
      }
      audioNext = sound.id + 1;
      const part = scheduleSlice(sound.time, sound.data.length, activeCtx.sampleRate, anchor, activeCtx.currentTime);
      if (part === null) {
        continue;
      }
      const buffer = activeCtx.createBuffer(1, part.count, activeCtx.sampleRate);
      const dst = buffer.getChannelData(0);
      for (let i = 0; i < part.count; i++) {
        const sample = sound.data[i + part.skip];
        dst[i] = sample !== undefined ? sample / 32768 : 0;
      }
      const node = activeCtx.createBufferSource();
      node.buffer = buffer;
      node.connect(activeCtx.destination);
      sourceNodes.add(node);
      node.addEventListener(
        'ended',
        (): void => {
          sourceNodes.delete(node);
          node.disconnect();
        },
        { once: true }
      );
      node.start(part.when);
    }
  };

  const resetPlayback = (pos: number): boolean => {
    const activeCtx = ctx;
    if (activeCtx === null) {
      return false;
    }
    clearAudio();
    closeDecoder();
    const k = keyIndex(clips, pos);
    const keyClip = k >= 0 ? clips[k] : undefined;
    if (keyClip === undefined) {
      return false;
    }
    const de = decoderEpoch;
    const token = epoch;
    decoder = env.createVideoDecoder({
      output(frame: VideoFrame): void {
        if (token !== epoch || de !== decoderEpoch) {
          frame.close();
          return;
        }
        frames.push(frame);
        if (frames.length > 24) {
          const dropped = frames.shift();
          dropped?.close();
        }
      },
      error(err: DOMException): void {
        if (token === epoch && de === decoderEpoch) {
          fail(err);
        }
      }
    });
    decoder.configure({ codec: 'vp8', codedWidth: encWidth, codedHeight: encHeight });
    decodeNext = keyClip.id;
    const matchingSound = sounds.find((s) => s.time + s.data.length / activeCtx.sampleRate > pos);
    audioNext = matchingSound !== undefined ? matchingSound.id : audioID;
    anchor = { pos, when: activeCtx.currentTime + 0.2 };
    lastPaint = -1;
    playStartedAt = activeCtx.currentTime;
    started = true;
    mode = 'playing';
    return true;
  };

  const tick = (): void => {
    if (mode === 'idle' || mode === 'error') {
      return;
    }
    animation = env.raf(tick);
    if (busy || paused || ctx === null) {
      return;
    }
    if (mode === 'waiting') {
      const firstClip = clips[0];
      const firstTime = firstClip !== undefined ? firstClip.time : 0;
      if (availableEnd() - firstTime >= delay + 0.1) {
        resetPlayback(availableEnd() - delay);
      }
    }
    if (mode === 'playing' && anchor !== null) {
      const targetTime = currentPosition();
      feedVideo(targetTime);
      scheduleAudio();
      let selected: VideoFrame | null = null;
      while (frames.length > 0) {
        const nextFrame = frames[0];
        if (nextFrame === undefined || nextFrame.timestamp / 1e6 > targetTime + 0.008) {
          break;
        }
        selected?.close();
        selected = frames.shift() ?? null;
      }
      if (selected !== null) {
        const wasFirst = lastPaint < 0;
        syncCanvasSize(encWidth, encHeight);
        paint.drawImage(selected, 0, 0, encWidth, encHeight);
        lastPaint = selected.timestamp / 1e6;
        selected.close();
        if (wasFirst) {
          draw();
        }
      }
      if (ctx.currentTime - playStartedAt > 1 && (lastPaint < 0 || targetTime - lastPaint > 0.5)) {
        fail(new Error('音とどうがを そろえられなくなったよ。ほかのタブをとじてね。'));
        return;
      }
    }
    if (env.now() - lastTick > 350) {
      draw();
      lastTick = env.now();
    }
  };

  const begin = async (
    target: CameraTarget = { deviceId: cameraId, facingMode: cameraFacing },
    preserveSwitch = false
  ): Promise<BeginResult | undefined> => {
    const requested: CameraTarget = { ...target };
    const wantAudio = dom.audio.checked;
    const oldVideo = stream?.getVideoTracks()[0];
    const oldAudio = stream?.getAudioTracks()[0];
    const oldDeviceId = readTrackDeviceId(oldVideo);
    const oldFacing = readTrackFacingMode(oldVideo);
    const matchesOldVideo =
      requested.exactFacing !== true &&
      (requested.deviceId !== undefined && requested.deviceId !== ''
        ? oldDeviceId === requested.deviceId
        : requested.facingMode === undefined || requested.facingMode === '' || oldFacing === '' || oldFacing === requested.facingMode);
    const keepVideo = oldVideo !== undefined && oldVideo.readyState === 'live' && matchesOldVideo ? oldVideo : null;
    const sameCamera = keepVideo !== null;
    const hadLiveVideo =
      ((mode === 'idle' && previewState === 'live') || mode === 'waiting' || mode === 'playing') &&
      dom.capture.readyState >= 2 &&
      dom.capture.videoWidth > 0;
    let capturedFreeze = false;
    if (hadLiveVideo && sameCamera) {
      stopPreviewLoop();
      capturedFreeze = captureCurrentFrameToCanvas();
    }
    const keepAudio = wantAudio && oldAudio !== undefined && oldAudio.readyState === 'live' ? oldAudio : null;
    const retained = new Set<MediaStreamTrack>();
    if (keepVideo !== null) {
      retained.add(keepVideo);
    }
    if (keepAudio !== null) {
      retained.add(keepAudio);
    }
    stopSession({
      preserveSwitch,
      keepTracks: retained,
      keepPreview: false,
      resetMessage: false,
      clearCanvas: !capturedFreeze
    });
    const token = epoch;
    mode = 'waiting';
    busy = true;
    frozenFrameReady = capturedFreeze;
    dom.headline.textContent = capturedFreeze ? 'じゅんびしているよ' : 'カメラを じゅんびしているよ';
    dom.detail.textContent = wantAudio ? 'マイクやカメラの「許可」をえらんでね。' : 'カメラをつかう「許可」をえらんでね。';
    draw();
    try {
      if (
        !env.isSecureContext ||
        typeof env.nav.mediaDevices?.getUserMedia !== 'function' ||
        !env.hasVideoCodecs() ||
        !hasVideoFrameCallback(dom.capture)
      ) {
        throw new Error('このChromeではつかえないよ。先生とブラウザをたしかめてね。');
      }
      const nextCtx = env.createAudioContext();
      ctx = nextCtx;
      if (wantAudio && !hasScriptProcessor(nextCtx)) {
        throw new Error('このChromeでは音をつかえないよ。');
      }
      await nextCtx.resume();
      if (token !== epoch) {
        return undefined;
      }
      const videoRequest: boolean | MediaTrackConstraints =
        keepVideo !== null ? false : buildVideoConstraints(requested);
      const audioRequest: boolean | MediaTrackConstraints =
        wantAudio && keepAudio === null
          ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
          : false;
      const acquired =
        videoRequest !== false || audioRequest !== false
          ? await env.nav.mediaDevices.getUserMedia({ video: videoRequest, audio: audioRequest })
          : env.createMediaStream();
      if (token !== epoch) {
        stopTracksQuietly(acquired.getTracks());
        return undefined;
      }
      for (const track of retained) {
        if (track.readyState !== 'live') {
          stopTracksQuietly(acquired.getTracks());
          throw new Error('カメラかマイクが とまったよ。');
        }
        acquired.addTrack(track);
        pendingCaptureTracks.delete(track);
      }
      stream = acquired;
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack === undefined) {
        throw new Error('カメラが見つからないよ。');
      }
      const settingsDeviceId = readTrackDeviceId(videoTrack);
      const settingsFacing = readTrackFacingMode(videoTrack);
      if (
        requested.deviceId !== undefined &&
        requested.deviceId !== '' &&
        settingsDeviceId !== '' &&
        settingsDeviceId !== requested.deviceId
      ) {
        throw new Error('えらんだカメラに かえられなかったよ。');
      }
      if (
        requested.exactFacing === true &&
        requested.previousDeviceId !== undefined &&
        requested.previousDeviceId !== '' &&
        settingsDeviceId === requested.previousDeviceId
      ) {
        throw new Error('べつのカメラが 見つからなかったよ。');
      }
      if (
        requested.exactFacing === true &&
        settingsFacing !== '' &&
        requested.facingMode !== undefined &&
        settingsFacing !== requested.facingMode
      ) {
        throw new Error('べつのカメラが 見つからなかったよ。');
      }
      cameraId = settingsDeviceId !== '' ? settingsDeviceId : (requested.deviceId ?? '');
      cameraFacing = settingsFacing !== '' ? settingsFacing : (requested.facingMode ?? 'user');
      for (const track of stream.getTracks()) {
        setTrackEndedHandler(track, (): void => {
          if (token === epoch) {
            fail(new Error('カメラかマイクが とまったよ。'));
          }
        });
      }
      dom.capture.srcObject = stream;
      dom.capture.muted = true;
      await dom.capture.play();
      if (token !== epoch) {
        return undefined;
      }
      await waitForVideoSize(dom.capture, 1000);
      if (token !== epoch) {
        return undefined;
      }
      updateEncodeGeometry();
      const sizeChanged = syncCanvasSize(encWidth, encHeight);
      if (!frozenFrameReady || sizeChanged) {
        if (captureCurrentFrameToCanvas()) {
          frozenFrameReady = true;
        }
      }
      const config: VideoEncoderConfig = {
        codec: 'vp8',
        width: encWidth,
        height: encHeight,
        bitrate: computeBitrate(encWidth, encHeight),
        framerate: 30,
        latencyMode: 'realtime'
      };
      const support = await env.isVideoConfigSupported(config);
      if (token !== epoch) {
        return undefined;
      }
      if (support.supported !== true) {
        throw new Error(`${encWidth}x${encHeight}のどうがをつくれないよ。`);
      }
      await listCameras();
      if (token !== epoch) {
        return undefined;
      }
      const activeEncoder = env.createVideoEncoder({
        output(chunk: EncodedVideoChunk): void {
          if (token !== epoch) {
            return;
          }
          clips.push({
            id: clipID++,
            chunk,
            time: chunk.timestamp / 1e6,
            key: chunk.type === 'key'
          });
          bytes += chunk.byteLength;
          trim();
        },
        error(err: DOMException): void {
          if (token === epoch) {
            fail(err);
          }
        }
      });
      activeEncoder.configure(config);
      encoder = activeEncoder;
      if (dom.audio.checked) {
        const processor = nextCtx.createScriptProcessor(2048, 1, 1);
        processor.onaudioprocess = (event: AudioProcessingEvent): void => {
          if (token !== epoch || ctx === null) {
            return;
          }
          const samples = event.inputBuffer.getChannelData(0);
          const rate = event.inputBuffer.sampleRate;
          const raw = event.playbackTime - (2 * samples.length) / rate;
          event.outputBuffer.getChannelData(0).fill(0);
          for (const slice of clipAudio(raw, samples.length, rate, intervals)) {
            const data = new Int16Array(slice.count);
            for (let i = 0; i < slice.count; i++) {
              const sampleValue = samples[slice.offset + i] ?? 0;
              data[i] = Math.max(-32768, Math.min(32767, Math.round(sampleValue * 32768)));
            }
            sounds.push({ id: audioID++, time: slice.time, data });
            audioBytes += data.byteLength;
          }
          trim();
        };
        const source = nextCtx.createMediaStreamSource(stream);
        source.connect(processor);
        processor.connect(nextCtx.destination);
        input = source;
        work = processor;
      }
      intervals = [{ start: nextCtx.currentTime, end: Infinity, base: 0 }];
      busy = false;
      lastTick = env.now();
      const captureFrame = (): void => {
        if (token !== epoch) {
          return;
        }
        captureHandle = dom.capture.requestVideoFrameCallback(captureFrame);
        if (paused) {
          return;
        }
        if (!frozenFrameReady && captureCurrentFrameToCanvas()) {
          frozenFrameReady = true;
        }
        const logical = recordNow();
        if (logical === null || encoder === null) {
          return;
        }
        if (encoder.encodeQueueSize > 6) {
          fail(new Error('処理がおいつかないよ。ほかのタブをとじてね。'));
          return;
        }
        const stamp = Math.max(lastFrameTime + 1, Math.round(logical * 1e6));
        lastFrameTime = stamp;
        const frame =
          encNeedsScale && scaleCanvas !== null && scaleCtx !== null
            ? ((): VideoFrame => {
                scaleCtx.drawImage(dom.capture, 0, 0, encWidth, encHeight);
                return env.createVideoFrame(scaleCanvas, { timestamp: stamp });
              })()
            : env.createVideoFrame(dom.capture, { timestamp: stamp });
        try {
          const isKey = logical - lastKey >= 1;
          encoder.encode(frame, { keyFrame: isKey });
          if (isKey) {
            lastKey = logical;
          }
        } finally {
          frame.close();
        }
      };
      captureHandle = dom.capture.requestVideoFrameCallback(captureFrame);
      animation = env.raf(tick);
      message(
        dom.audio.checked
          ? '音がくりかえし入るときは イヤホンをつかってね。'
          : 'うごいてから、画面にもどって 見てみよう。'
      );
      if (hasWakeLock(env.nav)) {
        const wakePromise = env.nav.wakeLock
          .request('screen')
          .then((sentinel) => {
            if (token === epoch) {
              wake = sentinel;
            } else {
              ignorePromiseError(sentinel.release());
            }
          });
        ignorePromiseError(wakePromise);
      }
      draw();
      return { ok: true, epoch: token };
    } catch (err: unknown) {
      if (token === epoch) {
        fail(err, preserveSwitch);
        return { ok: false, epoch };
      }
      return undefined;
    }
  };

  const changeCamera = async (): Promise<void> => {
    if (busy || switchingCamera) {
      return;
    }
    switchingCamera = true;
    if (mode === 'idle' && previewState === 'starting') {
      epoch++;
      stopPreviewLoop();
      previewState = 'off';
    }
    const operation = ++cameraSwitchRequest;
    const token = epoch;
    let probe: MediaStream | null = null;
    draw();
    try {
      await listCameras();
      if (token !== epoch || operation !== cameraSwitchRequest) {
        return;
      }
      const recording = mode === 'waiting' || mode === 'playing';
      const hasStream = stream !== null;
      if (!hasStream && cameras.length < 2) {
        message('カメラを たしかめるよ。「許可」をえらんでね。');
        probe = await env.nav.mediaDevices.getUserMedia({ video: true, audio: false });
        if (token !== epoch || operation !== cameraSwitchRequest) {
          return;
        }
        const probeTrack = probe.getVideoTracks()[0];
        cameraId = readTrackDeviceId(probeTrack);
        const probeFacing = readTrackFacingMode(probeTrack);
        cameraFacing = probeFacing !== '' ? probeFacing : 'user';
        await listCameras();
        if (token !== epoch || operation !== cameraSwitchRequest) {
          return;
        }
        stopTracksQuietly(probe.getTracks());
        probe = null;
      }
      const previous: CameraTarget = { deviceId: cameraId, facingMode: cameraFacing };
      let current = cameras.findIndex((c) => c.deviceId === cameraId);
      if (current < 0) {
        const activeLabel = stream?.getVideoTracks()[0]?.label ?? '';
        if (activeLabel !== '') {
          current = cameras.findIndex((c) => c.label === activeLabel);
        }
      }
      const next = cameras.length > 1 ? cameras[(current + 1) % cameras.length] : undefined;
      if (next === undefined && !hasStream) {
        if (mode === 'idle' && stream === null && (cameraId !== '' || cameraFacing !== '')) {
          await startPreview({ deviceId: cameraId, facingMode: cameraFacing }, true);
          if (operation !== cameraSwitchRequest) {
            return;
          }
        }
        message('いま見つかったカメラは1つだよ。もう1つ使うには、先生と端末のカメラと許可をたしかめてね。');
        return;
      }
      const target: CameraTarget =
        next !== undefined
          ? { deviceId: next.deviceId }
          : {
              facingMode: cameraFacing === 'environment' ? 'user' : 'environment',
              exactFacing: true,
              previousDeviceId: cameraId
            };
      if (!recording) {
        const res = await startPreview(target, true);
        if (operation !== cameraSwitchRequest) {
          return;
        }
        if (res.ok) {
          message('カメラをかえたよ。うつりかたを たしかめてね。');
          return;
        }
        if ((previous.deviceId !== undefined && previous.deviceId !== '') || (previous.facingMode !== undefined && previous.facingMode !== '')) {
          const restored = await startPreview(previous, true);
          if (operation !== cameraSwitchRequest) {
            return;
          }
          if (restored.ok) {
            message('べつのカメラに かえられなかったよ。もとのカメラにもどしたよ。');
          }
        }
        return;
      }
      const success = await begin(target, true);
      if (operation !== cameraSwitchRequest) {
        return;
      }
      if (success !== undefined && success.ok && success.epoch === epoch) {
        message('カメラをかえたよ。どうがを はじめから ためるよ。');
        return;
      }
      if (success !== undefined && !success.ok && success.epoch === epoch && mode === 'error') {
        const restored = await begin(previous, true);
        if (operation !== cameraSwitchRequest) {
          return;
        }
        if (restored !== undefined && restored.ok && restored.epoch === epoch) {
          message('べつのカメラに かえられなかったよ。もとのカメラで ためなおすよ。');
        }
      }
    } catch (err: unknown) {
      if (token === epoch && operation === cameraSwitchRequest) {
        const info = describeError(err);
        const reason =
          info.name === 'NotAllowedError'
            ? 'カメラの許可を先生とたしかめてね。'
            : info.name === 'NotReadableError'
              ? 'ほかのカメラアプリを とじてから、もう一度おしてね。'
              : 'カメラをたしかめられなかったよ。もう一度おしてね。';
        message(reason);
      }
    } finally {
      if (probe !== null) {
        stopTracksQuietly(probe.getTracks());
      }
      if (operation === cameraSwitchRequest) {
        switchingCamera = false;
        draw();
      }
    }
  };

  const pauseAll = (): void => {
    if (ctx === null || paused || busy) {
      return;
    }
    const lastInterval = intervals[intervals.length - 1];
    if (lastInterval !== undefined) {
      lastInterval.end = Math.max(lastInterval.start, ctx.currentTime);
    }
    pausedPos = anchor !== null ? currentPosition() : 0;
    anchor = null;
    clearAudio();
    paused = true;
    message('うつすのも見るのも おやすみ。じっくり見てね。');
    draw();
  };

  const resumeAll = async (): Promise<void> => {
    const activeContext = ctx;
    if (activeContext === null || !paused) {
      return;
    }
    const token = epoch;
    try {
      await activeContext.resume();
      if (token !== epoch || ctx !== activeContext || !paused) {
        return;
      }
      const prev = intervals[intervals.length - 1];
      const nextBase = prev !== undefined ? prev.base + prev.end - prev.start : 0;
      intervals.push({
        start: activeContext.currentTime + (started && !delayChangedWhilePaused ? 0.2 : 0),
        end: Infinity,
        base: nextBase
      });
      paused = false;
      if (delayChangedWhilePaused) {
        delayChangedWhilePaused = false;
        clearAudio();
        closeDecoder();
        lastPaint = -1;
        started = false;
        const firstClip = clips[0];
        const firstTime = firstClip !== undefined ? firstClip.time : 0;
        if (availableEnd() - firstTime >= delay + 0.1) {
          if (!resetPlayback(availableEnd() - delay)) {
            mode = 'waiting';
          }
        } else {
          mode = 'waiting';
        }
        message('あたらしい時間に あわせて つづけるよ。');
      } else if (started) {
        if (!resetPlayback(pausedPos)) {
          throw new Error('つづきのどうがを見つけられなかったよ。はじめから やりなおしてね。');
        }
        message('とめたところの つづきから見るよ。');
      } else {
        mode = 'waiting';
        message('とめたところの つづきから見るよ。');
      }
      draw();
    } catch (err: unknown) {
      if (token === epoch) {
        fail(err);
      }
    }
  };

  const changeDelay = (value: number): void => {
    const old = delay;
    const rounded = Math.round(Number.isFinite(value) && value !== 0 ? value : 1);
    delay = Math.max(1, Math.min(MAX_DELAY_SECONDS, rounded));
    if (delay !== old && ctx !== null) {
      if (paused) {
        delayChangedWhilePaused = true;
        message('あたらしい時間に したよ。「つづける」で あわせるよ。');
      } else {
        clearAudio();
        anchor = null;
        closeDecoder();
        started = false;
        lastPaint = -1;
        mode = 'waiting';
        const firstClip = clips[0];
        const firstTime = firstClip !== undefined ? firstClip.time : 0;
        if (availableEnd() - firstTime >= delay + 0.1) {
          resetPlayback(availableEnd() - delay);
        }
        message('あたらしい時間に あわせるよ。');
      }
    }
    draw();
  };

  const handleStartClick = (): void => {
    if (mode === 'idle' || mode === 'error') {
      ignorePromiseError(begin());
    } else {
      stopSession({ keepPreview: true });
    }
  };

  const handlePauseClick = (): void => {
    if (paused) {
      ignorePromiseError(resumeAll());
    } else {
      pauseAll();
    }
  };

  const handleDelayInput = (): void => {
    const mins = Number(dom.minutes.value);
    const secs = Number(dom.seconds.value);
    changeDelay(mins * 60 + secs);
  };

  const handleAudioChange = (): void => {
    if (mode !== 'idle' && mode !== 'error') {
      ignorePromiseError(begin());
    }
  };

  const handleCameraClick = (): void => {
    ignorePromiseError(changeCamera());
  };

  const handleDeviceChange = (): void => {
    ignorePromiseError(listCameras());
  };

  const handlePageHide = (): void => {
    stopSession({ keepPreview: false, resetMessage: false });
  };

  const handleVisibilityChange = (): void => {
    if (env.doc.hidden && ctx !== null) {
      pauseAll();
    } else if (!env.doc.hidden) {
      ignorePromiseError(listCameras());
    }
  };

  const deltaHandlers: { button: HTMLButtonElement; handler: () => void }[] = [];
  let listenersBound = false;

  const bindListeners = (): void => {
    if (listenersBound) {
      return;
    }
    listenersBound = true;
    dom.start.addEventListener('click', handleStartClick);
    dom.pause.addEventListener('click', handlePauseClick);
    for (const button of dom.deltaButtons) {
      const handler = (): void => {
        const delta = Number(button.dataset['delta']);
        changeDelay(delay + (Number.isFinite(delta) ? delta : 0));
      };
      deltaHandlers.push({ button, handler });
      button.addEventListener('click', handler);
    }
    dom.minutes.addEventListener('change', handleDelayInput);
    dom.minutes.addEventListener('blur', handleDelayInput);
    dom.seconds.addEventListener('change', handleDelayInput);
    dom.seconds.addEventListener('blur', handleDelayInput);
    dom.audio.addEventListener('change', handleAudioChange);
    dom.camera.addEventListener('click', handleCameraClick);
    env.nav.mediaDevices?.addEventListener('devicechange', handleDeviceChange);
    env.win.addEventListener('pagehide', handlePageHide);
    env.doc.addEventListener('visibilitychange', handleVisibilityChange);
  };

  const dispose = (): void => {
    if (listenersBound) {
      listenersBound = false;
      dom.start.removeEventListener('click', handleStartClick);
      dom.pause.removeEventListener('click', handlePauseClick);
      for (const entry of deltaHandlers) {
        entry.button.removeEventListener('click', entry.handler);
      }
      deltaHandlers.length = 0;
      dom.minutes.removeEventListener('change', handleDelayInput);
      dom.minutes.removeEventListener('blur', handleDelayInput);
      dom.seconds.removeEventListener('change', handleDelayInput);
      dom.seconds.removeEventListener('blur', handleDelayInput);
      dom.audio.removeEventListener('change', handleAudioChange);
      dom.camera.removeEventListener('click', handleCameraClick);
      env.nav.mediaDevices?.removeEventListener('devicechange', handleDeviceChange);
      env.win.removeEventListener('pagehide', handlePageHide);
      env.doc.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    stopSession({ keepPreview: false, resetMessage: false });
  };

  const init = (): void => {
    bindListeners();
    stopSession({ keepPreview: false, resetMessage: false });
    ignorePromiseError(listCameras());
    ignorePromiseError(startPreview());
  };

  const getState = (): AppRuntimeState => ({
    mode,
    previewState,
    delay,
    cameraId,
    cameraFacing,
    switchingCamera,
    busy,
    paused,
    started,
    hasStream: stream !== null,
    activeTrack: stream?.getVideoTracks()[0] ?? null,
    cameras: cameras.map((c) => ({ deviceId: c.deviceId, label: c.label })),
    frozenFrameReady,
    epoch,
    cameraSwitchRequest,
    encWidth,
    encHeight
  });

  return {
    init,
    getState,
    startPreview,
    changeCamera,
    begin,
    stopSession,
    pauseAll,
    resumeAll,
    changeDelay,
    fail,
    dispose
  };
}
