/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ToolsOptions } from '@nocobase/client-v2';
import { RpcTarget, newMessagePortRpcSession, type RpcStub } from '../../runtime/capnweb.mjs';
import {
  sanitizeClientSearchConfig,
  validateActRequest,
  validateBrowserSnapshot,
  validateOpenRequest,
  validateSearchRequest,
  type BrowserActRequest,
  type BrowserFrameState,
  type BrowserOpenRequest,
  type BrowserPageSnapshot,
  type BrowserSearchRequest,
  type ClientSearchConfig,
  type SearchSource,
} from '../shared/browser-protocol';
import { NS, record } from '../shared/protocol';

type OriginLike = {
  isSameOrigin(other: OriginLike): boolean;
};

type OriginConstructor = {
  from(value: unknown): OriginLike;
};

const SEARCH_CONFIG_STORAGE_KEY = 'nb_ai_sandbox_browser_search_v1';

interface GuestBrowserRpc {
  search(req: BrowserSearchRequest, config: ClientSearchConfig): Promise<unknown>;
  open(req: BrowserOpenRequest): Promise<unknown>;
  act(req: BrowserActRequest): Promise<unknown>;
  getSnapshot(): Promise<unknown>;
}

export type ConsentChoice = 'session' | 'once' | 'reject';

export type PendingSearchConsent = {
  id: string;
  query: string;
  engine: SearchSource;
};

export type BrowserSessionViewState = {
  active: boolean;
  running: boolean;
  drawerOpen: boolean;
  consentMode: 'ask' | 'session';
  pendingConsent: PendingSearchConsent | null;
  frameState: BrowserFrameState;
  lastSnapshot: BrowserPageSnapshot | null;
  pinnedSnippets: string[];
  error?: string;
};

const INITIAL_FRAME_STATE: BrowserFrameState = {
  url: 'sandbox://ready',
  title: 'Browser Sandbox',
  view: 'idle',
  busy: false,
  step: 'Idle',
  canGoBack: false,
  pinnedCount: 0,
};

function isSameAppOrigin(candidateUrl: URL): boolean {
  try {
    if ('Origin' in globalThis) {
      const OriginApi = (globalThis as unknown as { Origin: OriginConstructor }).Origin;
      return OriginApi.from(candidateUrl).isSameOrigin(OriginApi.from(globalThis));
    }
  } catch {
    // Fall back to normalized URL tuple origin comparison when Origin.from is unsupported.
  }
  return candidateUrl.origin !== 'null' && candidateUrl.origin === window.location.origin;
}

export function loadClientSearchConfig(): ClientSearchConfig {
  try {
    const raw = window.localStorage.getItem(SEARCH_CONFIG_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeClientSearchConfig(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveClientSearchConfig(config: ClientSearchConfig): ClientSearchConfig {
  const clean = sanitizeClientSearchConfig(config);
  try {
    window.localStorage.setItem(SEARCH_CONFIG_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota errors in restricted browsing modes.
  }
  return clean;
}

class HostBridgeTarget extends RpcTarget {
  constructor(
    private readonly handlers: {
      onReady: () => void;
      onStateChange: (raw: unknown) => void;
      onPinSnippet: (raw: unknown) => void;
    },
  ) {
    super();
  }

  onReady() {
    this.handlers.onReady();
  }

  onStateChange(raw: unknown) {
    this.handlers.onStateChange(raw);
  }

  onPinSnippet(raw: unknown) {
    this.handlers.onPinSnippet(raw);
  }
}

type ActiveRuntime = {
  frame: HTMLIFrameElement;
  backdrop: HTMLDivElement;
  panel: HTMLElement;
  channel: MessageChannel;
  stub: RpcStub<GuestBrowserRpc>;
  dispose: () => void;
};

let activeRuntime: ActiveRuntime | null = null;
let bootPromise: Promise<ActiveRuntime> | null = null;
let activeAbort: AbortController | null = null;
let consentResolver: ((choice: ConsentChoice) => void) | null = null;
let preApprovedTokens = 0;

let state: BrowserSessionViewState = {
  active: false,
  running: false,
  drawerOpen: false,
  consentMode: 'ask',
  pendingConsent: null,
  frameState: INITIAL_FRAME_STATE,
  lastSnapshot: null,
  pinnedSnippets: [],
};

const listeners = new Set<() => void>();

export function getBrowserSessionState(): BrowserSessionViewState {
  return state;
}

export function subscribeBrowserSession(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitState(patch: Partial<BrowserSessionViewState>) {
  state = { ...state, ...patch };
  syncDrawerVisibility();
  for (const listener of listeners) listener();
}

function syncDrawerVisibility() {
  if (!activeRuntime) return;
  const open = state.drawerOpen;
  activeRuntime.backdrop.style.opacity = open ? '1' : '0';
  activeRuntime.backdrop.style.pointerEvents = open ? 'auto' : 'none';
  activeRuntime.backdrop.setAttribute('aria-hidden', open ? 'false' : 'true');
  // Keep non-zero iframe dimensions off-screen when closed so ShadowRoot layout & scroll remain live without reloading the iframe.
  activeRuntime.panel.style.transform = open ? 'translateX(0)' : 'translateX(104%)';
  activeRuntime.panel.style.visibility = open ? 'visible' : 'hidden';
  activeRuntime.panel.style.pointerEvents = open ? 'auto' : 'none';
  activeRuntime.panel.setAttribute('aria-hidden', open ? 'false' : 'true');
}

export function setLiveDrawerOpen(open: boolean) {
  emitState({ drawerOpen: open });
}

export function grantPreApprovedSearch() {
  preApprovedTokens += 1;
}

export function setSearchConsentMode(mode: 'ask' | 'session') {
  emitState({ consentMode: mode });
}

export function resolvePendingSearchConsent(choice: ConsentChoice) {
  const resolver = consentResolver;
  consentResolver = null;
  if (choice === 'session') {
    emitState({ consentMode: 'session', pendingConsent: null });
  } else {
    emitState({ pendingConsent: null });
  }
  resolver?.(choice);
}

async function waitForSearchConsent(query: string, engine: SearchSource, signal?: AbortSignal): Promise<boolean> {
  if (state.consentMode === 'session') return true;
  if (preApprovedTokens > 0) {
    preApprovedTokens -= 1;
    return true;
  }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      if (consentResolver) {
        consentResolver = null;
        emitState({ pendingConsent: null });
      }
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    consentResolver = (choice) => {
      signal?.removeEventListener('abort', onAbort);
      resolve(choice !== 'reject');
    };
    emitState({ pendingConsent: { id, query, engine } });
  });
}

function buildPersistentDrawerDom(frameUrl: string) {
  const backdrop = document.createElement('div');
  backdrop.style.cssText =
    'position:fixed;inset:0;background:rgba(15,23,42,0.38);opacity:0;pointer-events:none;transition:opacity 180ms ease;z-index:1040;';
  backdrop.setAttribute('aria-hidden', 'true');
  backdrop.addEventListener('click', () => setLiveDrawerOpen(false));

  const panel = document.createElement('aside');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', 'AI Browser Sandbox Live View');
  panel.setAttribute('aria-hidden', 'true');
  panel.style.cssText =
    'position:fixed;top:0;right:0;bottom:0;width:min(880px,92vw);background:#ffffff;box-shadow:-8px 0 28px rgba(15,23,42,0.18);display:flex;flex-direction:column;transform:translateX(104%);visibility:hidden;pointer-events:none;transition:transform 200ms ease,visibility 200ms ease;z-index:1041;';

  const topBar = document.createElement('div');
  topBar.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;padding:10px 16px;border-bottom:1px solid #e2e8f0;background:#0f172a;color:#f8fafc;font-size:14px;font-weight:600;flex-shrink:0;';
  const titleSpan = document.createElement('span');
  titleSpan.textContent = 'AI Browser Sandbox — Live View (Isolated Client Origin)';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Live View');
  closeBtn.textContent = '✕';
  closeBtn.style.cssText =
    'background:transparent;border:1px solid rgba(248,250,252,0.3);color:#f8fafc;border-radius:6px;padding:2px 8px;cursor:pointer;font-size:13px;';
  closeBtn.addEventListener('click', () => setLiveDrawerOpen(false));
  topBar.append(titleSpan, closeBtn);

  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-scripts');
  frame.title = 'Isolated Browser Sandbox';
  frame.src = frameUrl;
  frame.style.cssText = 'flex:1;width:100%;border:0;display:block;background:#f8fafc;';

  panel.append(topBar, frame);
  document.body.append(backdrop, panel);

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && state.drawerOpen) {
      setLiveDrawerOpen(false);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  return {
    backdrop,
    panel,
    frame,
    removeDom: () => {
      window.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      panel.remove();
    },
  };
}

export async function ensureBrowserSandbox(frameUrl: string, bootTimeoutMs = 15_000): Promise<ActiveRuntime> {
  if (activeRuntime) return activeRuntime;
  if (bootPromise) return bootPromise;

  const parsedUrl = new URL(frameUrl, window.location.href);
  if (!isSameAppOrigin(parsedUrl)) {
    throw new Error('Invalid sandbox asset URL');
  }

  bootPromise = new Promise<ActiveRuntime>((resolve, reject) => {
    const { backdrop, panel, frame, removeDom } = buildPersistentDrawerDom(parsedUrl.href);
    const channel = new MessageChannel();
    let ready = false;
    let settled = false;

    const cleanup = () => {
      channel.port1.close();
      channel.port2.close();
      removeDom();
      if (activeRuntime?.frame === frame) {
        activeRuntime = null;
      }
    };

    const failBoot = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bootPromise = null;
      cleanup();
      emitState({ active: false, running: false, error: err.message });
      reject(err);
    };

    const hostTarget = new HostBridgeTarget({
      onReady: () => {
        if (settled || ready) return;
        ready = true;
        settled = true;
        clearTimeout(timer);
        const runtime: ActiveRuntime = {
          frame,
          backdrop,
          panel,
          channel,
          stub,
          dispose: cleanup,
        };
        activeRuntime = runtime;
        bootPromise = null;
        emitState({ active: true, error: undefined });
        syncDrawerVisibility();
        resolve(runtime);
      },
      onStateChange: (raw) => {
        const d = record(raw);
        const view = d.view === 'serp' || d.view === 'page' ? d.view : 'idle';
        emitState({
          frameState: {
            url: typeof d.url === 'string' ? d.url.slice(0, 2048) : state.frameState.url,
            title: typeof d.title === 'string' ? d.title.slice(0, 300) : state.frameState.title,
            view,
            busy: Boolean(d.busy),
            step: typeof d.step === 'string' ? d.step.slice(0, 120) : state.frameState.step,
            canGoBack: Boolean(d.canGoBack),
            pinnedCount: typeof d.pinnedCount === 'number' ? d.pinnedCount : state.frameState.pinnedCount,
          },
        });
      },
      onPinSnippet: (raw) => {
        const d = record(raw);
        const text = typeof d.text === 'string' ? d.text.trim().slice(0, 1000) : '';
        if (text && !state.pinnedSnippets.includes(text)) {
          emitState({ pinnedSnippets: [...state.pinnedSnippets.slice(-9), text] });
        }
      },
    });

    const stub = newMessagePortRpcSession<GuestBrowserRpc>(channel.port1, hostTarget);
    const timer = setTimeout(() => failBoot(new Error('Browser sandbox runtime failed to load')), bootTimeoutMs);

    frame.onload = () => {
      frame.contentWindow?.postMessage({ type: 'browser-sandbox:init' }, '*', [channel.port2]);
    };
    frame.onerror = () => failBoot(new Error('Browser sandbox runtime failed to load'));
    window.addEventListener('pagehide', () => resetBrowserSandbox(), { once: true });
  });

  return bootPromise;
}

async function runWithTimeout<T>(work: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Sandbox execution timed out')), timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Sandbox execution cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    work
      .then((value) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      })
      .catch((err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });
  });
}

export async function runBrowserSandboxSearch(
  frameUrl: string,
  rawArgs: unknown,
  options: { signal?: AbortSignal; requireConsent?: boolean; config?: ClientSearchConfig } = {},
): Promise<BrowserPageSnapshot> {
  const req = validateSearchRequest(rawArgs);
  if (options.requireConsent !== false) {
    const allowed = await waitForSearchConsent(req.query, req.engine, options.signal);
    if (!allowed) {
      throw new Error('User declined browser search');
    }
  }
  const runtime = await ensureBrowserSandbox(frameUrl);
  const config = options.config ?? loadClientSearchConfig();
  const rawSnapshot = await runWithTimeout(runtime.stub.search(req, config), req.timeoutMs + 2000, options.signal);
  const snapshot = validateBrowserSnapshot(rawSnapshot);
  emitState({ lastSnapshot: snapshot, error: snapshot.error });
  return snapshot;
}

export async function runBrowserSandboxOpen(
  frameUrl: string,
  rawArgs: unknown,
  options: { signal?: AbortSignal } = {},
): Promise<BrowserPageSnapshot> {
  const req = validateOpenRequest(rawArgs);
  const runtime = await ensureBrowserSandbox(frameUrl);
  const rawSnapshot = await runWithTimeout(runtime.stub.open(req), req.timeoutMs + 2000, options.signal);
  const snapshot = validateBrowserSnapshot(rawSnapshot);
  emitState({ lastSnapshot: snapshot, error: snapshot.error });
  return snapshot;
}

export async function runBrowserSandboxAct(
  frameUrl: string,
  rawArgs: unknown,
  options: { signal?: AbortSignal } = {},
): Promise<BrowserPageSnapshot> {
  const req = validateActRequest(rawArgs);
  const runtime = await ensureBrowserSandbox(frameUrl);
  const rawSnapshot = await runWithTimeout(runtime.stub.act(req), req.timeoutMs + 2000, options.signal);
  const snapshot = validateBrowserSnapshot(rawSnapshot);
  emitState({ lastSnapshot: snapshot, error: snapshot.error });
  return snapshot;
}

export function cancelActiveBrowserOperation() {
  activeAbort?.abort();
  if (consentResolver) {
    resolvePendingSearchConsent('reject');
  }
}

export function resetBrowserSandbox() {
  cancelActiveBrowserOperation();
  if (activeRuntime) {
    activeRuntime.dispose();
    activeRuntime = null;
  }
  bootPromise = null;
  state = {
    active: false,
    running: false,
    drawerOpen: false,
    consentMode: state.consentMode,
    pendingConsent: null,
    frameState: INITIAL_FRAME_STATE,
    lastSnapshot: null,
    pinnedSnippets: [],
  };
  for (const listener of listeners) listener();
}

function getBrowserFrameAssetUrl(app: Parameters<NonNullable<ToolsOptions['invoke']>>[0]): string {
  return app.apiClient.axios.getUri({
    url: 'aiSandbox:asset',
    params: { name: 'frame-browser.html', v: '0.3.0' },
  });
}

async function executeFrontendBrowserTool(
  app: Parameters<NonNullable<ToolsOptions['invoke']>>[0],
  runner: (frameUrl: string, signal: AbortSignal) => Promise<BrowserPageSnapshot>,
) {
  const t = (key: string) => app.i18n.t(key, { ns: NS });
  if (state.running) {
    return { status: 'error' as const, content: t('A browser sandbox operation is already running') };
  }
  const controller = new AbortController();
  activeAbort = controller;
  emitState({ running: true, error: undefined });
  try {
    const snapshot = await runner(getBrowserFrameAssetUrl(app), controller.signal);
    return {
      status: snapshot.ok ? ('success' as const) : ('error' as const),
      content: JSON.stringify({
        runtime: 'capnweb-0.13.1',
        location: 'browser-client-only',
        ...snapshot,
      }),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Sandbox worker failed';
    emitState({ error: msg });
    return { status: 'error' as const, content: t(msg) };
  } finally {
    if (activeAbort === controller) activeAbort = null;
    emitState({ running: false });
  }
}

export const invokeBrowserSearch: NonNullable<ToolsOptions['invoke']> = (app, params: unknown) =>
  executeFrontendBrowserTool(app, (frameUrl, signal) =>
    runBrowserSandboxSearch(frameUrl, params, { signal, requireConsent: true }),
  );

export const invokeBrowserOpen: NonNullable<ToolsOptions['invoke']> = (app, params: unknown) =>
  executeFrontendBrowserTool(app, (frameUrl, signal) => runBrowserSandboxOpen(frameUrl, params, { signal }));

export const invokeBrowserAct: NonNullable<ToolsOptions['invoke']> = (app, params: unknown) =>
  executeFrontendBrowserTool(app, (frameUrl, signal) => runBrowserSandboxAct(frameUrl, params, { signal }));
