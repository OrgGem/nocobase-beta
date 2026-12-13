// SPDX-License-Identifier: Apache-2.0

interface BridgeCallbacks {
  onInit?: () => void;
  onLoad?: (xml: string) => void;
  onSave?: (xml: string) => void;
  onAutosave?: (xml: string) => void;
}

export function buildDrawioEmbedUrl(baseUrl: string, options: { ui?: string } = {}) {
  const url = new URL(baseUrl, window.location.origin);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid draw.io editor URL');
  for (const [key, value] of Object.entries({
    embed: '1',
    proto: 'json',
    spin: '1',
    libraries: '1',
    noExitBtn: '1',
    ui: options.ui || 'kennedy',
  }))
    url.searchParams.set(key, value);
  return url.href;
}

/** https://www.drawio.com/docs/reference/embed-mode/ */
export class DrawioBridge {
  private iframe?: HTMLIFrameElement;
  private callbacks: BridgeCallbacks = {};
  private ready = false;
  private xml = '';
  private readonly origin: string;
  private retryTimer?: number;

  constructor({ baseUrl }: { baseUrl: string }) {
    this.origin = new URL(buildDrawioEmbedUrl(baseUrl)).origin;
  }

  private readonly onMessage = (event: MessageEvent) => {
    if (!this.iframe?.contentWindow || event.source !== this.iframe.contentWindow || event.origin !== this.origin)
      return;
    let payload: unknown;
    try {
      payload = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
    } catch {
      return;
    }
    if (!payload || typeof payload !== 'object' || !('event' in payload)) return;
    if (payload.event === 'init') {
      this.ready = true;
      this.sendLoad();
      this.callbacks.onInit?.();
    } else if ('xml' in payload && typeof payload.xml === 'string') {
      if (payload.event === 'load') {
        // A delayed acknowledgement must not replace a newer edit.
        if (payload.xml !== this.xml) return;
        this.cancelRetry();
        this.callbacks.onLoad?.(payload.xml);
      } else if (payload.event === 'save' || payload.event === 'autosave') {
        this.cancelRetry();
        this.xml = payload.xml;
        if (payload.event === 'save') this.callbacks.onSave?.(payload.xml);
        else this.callbacks.onAutosave?.(payload.xml);
      }
    }
  };

  attach(iframe: HTMLIFrameElement, callbacks: BridgeCallbacks, xml: string) {
    this.detach();
    this.iframe = iframe;
    this.callbacks = callbacks;
    this.xml = xml;
    window.addEventListener('message', this.onMessage);
  }

  load(xml: string) {
    if (xml === this.xml) return;
    this.xml = xml;
    if (this.ready) this.sendLoad();
  }

  private sendLoad() {
    this.cancelRetry();
    const post = () => {
      this.iframe?.contentWindow?.postMessage(
        JSON.stringify({ action: 'load', xml: this.xml, autosave: 1 }),
        this.origin,
      );
    };
    post();
    // Retry just once if the open editor did not acknowledge the latest XML.
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = undefined;
      post();
    }, 1500);
  }

  private cancelRetry() {
    if (this.retryTimer === undefined) return;
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  detach() {
    this.cancelRetry();
    window.removeEventListener('message', this.onMessage);
    this.iframe = undefined;
    this.callbacks = {};
    this.ready = false;
  }
}
