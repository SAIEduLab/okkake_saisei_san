export function ignoreCleanupError(action: () => void): boolean {
  try {
    action();
    return true;
  } catch {
    return false;
  }
}

export function ignorePromiseError(promise: Promise<unknown> | undefined): void {
  if (promise !== undefined) {
    promise.catch(() => false);
  }
}

export function describeError(err: unknown): { name: string; message: string } {
  if (err instanceof Error) {
    return { name: err.name, message: err.message };
  }
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) {
    return { name: err.name, message: err.message };
  }
  if (typeof err === 'object' && err !== null) {
    const record: Record<string, unknown> = Object.fromEntries(Object.entries(err));
    const name = typeof record['name'] === 'string' ? record['name'] : '';
    const message = typeof record['message'] === 'string' ? record['message'] : '';
    return { name, message };
  }
  if (typeof err === 'string') {
    return { name: '', message: err };
  }
  return { name: '', message: '' };
}

export function waitForVideoSize(videoEl: HTMLVideoElement, timeoutMs = 1000): Promise<boolean> {
  if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      videoEl.removeEventListener('loadedmetadata', onReady);
      videoEl.removeEventListener('resize', onReady);
      videoEl.removeEventListener('playing', onReady);
      resolve(ok);
    };
    const onReady = (): void => {
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        finish(true);
      }
    };
    const timer = setTimeout(() => {
      finish(videoEl.videoWidth > 0 && videoEl.videoHeight > 0);
    }, timeoutMs);
    videoEl.addEventListener('loadedmetadata', onReady);
    videoEl.addEventListener('resize', onReady);
    videoEl.addEventListener('playing', onReady);
  });
}

export function readOutputTimestamp(ctx: AudioContext): { contextTime: number; performanceTime: number } | null {
  if (typeof ctx.getOutputTimestamp !== 'function') {
    return null;
  }
  const timestamp = ctx.getOutputTimestamp();
  const contextTime = timestamp.contextTime;
  const performanceTime = timestamp.performanceTime;
  if (
    typeof contextTime === 'number' &&
    contextTime > 0 &&
    typeof performanceTime === 'number' &&
    performanceTime > 0
  ) {
    return { contextTime, performanceTime };
  }
  return null;
}

export function hasVideoFrameCallback(videoEl: HTMLVideoElement): boolean {
  return typeof videoEl.requestVideoFrameCallback === 'function';
}

export function hasScriptProcessor(ctx: AudioContext): boolean {
  return typeof ctx.createScriptProcessor === 'function';
}

export function hasWakeLock(nav: Navigator): boolean {
  return typeof nav.wakeLock?.request === 'function';
}
