import type { AppDomElements } from './types.ts';

function requireElement<T extends Element>(
  doc: Document,
  id: string,
  ctor: abstract new (...args: never[]) => T
): T {
  const el = doc.getElementById(id);
  if (!(el instanceof ctor)) {
    throw new Error(`必要な要素が見つかりません: #${id}`);
  }
  return el;
}

export function collectAppDom(doc: Document): AppDomElements {
  const deltaButtons: HTMLButtonElement[] = [];
  for (const node of doc.querySelectorAll('[data-delta]')) {
    if (node instanceof HTMLButtonElement) {
      deltaButtons.push(node);
    }
  }
  return {
    screen: requireElement(doc, 'screen', HTMLElement),
    playback: requireElement(doc, 'playback', HTMLCanvasElement),
    capture: requireElement(doc, 'capture', HTMLVideoElement),
    status: requireElement(doc, 'status', HTMLElement),
    delayBadge: requireElement(doc, 'delayBadge', HTMLElement),
    overlay: requireElement(doc, 'overlay', HTMLElement),
    headline: requireElement(doc, 'headline', HTMLElement),
    detail: requireElement(doc, 'detail', HTMLElement),
    start: requireElement(doc, 'start', HTMLButtonElement),
    pause: requireElement(doc, 'pause', HTMLButtonElement),
    explain: requireElement(doc, 'explain', HTMLElement),
    minutes: requireElement(doc, 'minutes', HTMLInputElement),
    seconds: requireElement(doc, 'seconds', HTMLInputElement),
    audio: requireElement(doc, 'audio', HTMLInputElement),
    cameraName: requireElement(doc, 'cameraName', HTMLElement),
    camera: requireElement(doc, 'camera', HTMLButtonElement),
    tech: requireElement(doc, 'tech', HTMLElement),
    deltaButtons
  };
}
