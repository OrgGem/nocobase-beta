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

function canonicalizeNode(node: Element): string {
  const attrs = Array.from(node.attributes)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((attr) => `${attr.name}=${JSON.stringify(attr.value)}`)
    .join(' ');
  const children = Array.from(node.childNodes)
    .map((child) => {
      if (child.nodeType === 1) return canonicalizeNode(child as Element);
      if (child.nodeType === 3) return (child.textContent || '').trim();
      return '';
    })
    .filter(Boolean)
    .join('');
  return `<${node.tagName}${attrs ? ` ${attrs}` : ''}>${children}</${node.tagName}>`;
}

// Compare draw.io diagram cells while ignoring volatile wrapper attributes (<mxfile host modified version>, <diagram id name>, <mxGraphModel dx dy>).
function diagramContentSignature(xml: string): string | null {
  if (typeof DOMParser === 'undefined') return null;
  const trimmed = xml.trim();
  if (!trimmed) return '<root><mxCell id="0"></mxCell><mxCell id="1" parent="0"></mxCell></root>';
  try {
    const doc = new DOMParser().parseFromString(trimmed, 'application/xml');
    if (doc.querySelector('parsererror')) return null;
    const root = doc.querySelector('mxGraphModel > root') || doc.querySelector('root');
    if (!root) return null;
    return canonicalizeNode(root);
  } catch {
    return null;
  }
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
        // A delayed acknowledgement must not replace a newer edit, while real draw.io may normalize wrapper attributes.
        if (!this.matchesExpectedXml(payload.xml)) return;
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

  private matchesExpectedXml(incoming: string): boolean {
    if (incoming === this.xml) return true;
    const expectedSig = diagramContentSignature(this.xml);
    const incomingSig = diagramContentSignature(incoming);
    return expectedSig !== null && incomingSig !== null && expectedSig === incomingSig;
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
