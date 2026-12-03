/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { RotateLeftOutlined, RotateRightOutlined, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { Alert, Spin } from 'antd';
import React, { useEffect, useId, useRef, useState } from 'react';
import { useT } from '../locale';
import type { OcrItem } from '../types';
import { getOverlayPoints, getRotatedDimensions, normalizeRotation, type RotationAngle } from './pdfGeometry';
import { fetchAuthenticatedPreview, resolvePreviewAuthUrl, type PreviewMediaKind } from './pdfSource';

type PdfViewport = { width: number; height: number };

type PdfPage = {
  rotate?: number;
  getViewport: (options: { scale: number; rotation?: number }) => PdfViewport;
  render: (options: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }) => {
    promise: Promise<unknown>;
  };
};

type PdfLoadingTask = {
  promise: Promise<{
    numPages: number;
    getPage: (number: number) => Promise<PdfPage>;
  }>;
  destroy: () => Promise<unknown>;
};

type PdfJsModule = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (options: {
    url?: string;
    data?: Uint8Array;
    httpHeaders?: Record<string, string>;
    withCredentials?: boolean;
  }) => PdfLoadingTask;
};

type LoadedPreviewSource = {
  kind: PreviewMediaKind;
  bytes: Uint8Array;
  objectUrl?: string;
};

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;
const DEFAULT_ZOOM_INDEX = 2;
const MAX_IMAGE_BASE_WIDTH = 800;

const TOOLBAR_STYLES = `
.ocr-verify-preview-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  background: #fff;
  border-bottom: 1px solid #e8e8e8;
}
.ocr-verify-preview-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ocr-verify-preview-sep {
  display: inline-block;
  block-size: 18px;
  border-inline-start: 1px solid #d9d9d9;
  margin-inline: 2px;
}
.ocr-verify-preview-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-inline-size: 28px;
  min-block-size: 28px;
  padding: 2px 8px;
  border: 1px solid #d9d9d9;
  border-radius: 6px;
  background: #fff;
  color: rgba(0, 0, 0, 0.88);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
@media (pointer: coarse) {
  .ocr-verify-preview-btn {
    min-inline-size: 40px;
    min-block-size: 40px;
  }
}
@media (hover: hover) {
  .ocr-verify-preview-btn:not([aria-disabled="true"]):hover {
    border-color: #1677ff;
    color: #1677ff;
  }
}
.ocr-verify-preview-btn:focus-visible {
  outline: 2px solid #1677ff;
  outline-offset: 2px;
}
.ocr-verify-preview-btn[aria-disabled="true"] {
  opacity: 0.45;
  cursor: not-allowed;
}
@media (forced-colors: active) {
  .ocr-verify-preview-btn {
    color: ButtonText;
    border-color: ButtonText;
  }
  .ocr-verify-preview-btn:focus-visible {
    outline-color: Highlight;
  }
}
`;

const SR_ONLY_STYLE: React.CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
};

function collectApiHeaders(api: {
  getHeaders?: () => Record<string, string | undefined>;
  auth?: { token?: string | null; role?: string | null; locale?: string | null; authenticator?: string | null };
}): Record<string, string> {
  const headers: Record<string, string> = {};
  const raw = api.getHeaders?.() || {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value.trim()) {
      headers[key] = value;
    }
  }
  if (api.auth?.token && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${api.auth.token}`;
  }
  if (api.auth?.role && !headers['X-Role'] && !headers['x-role']) {
    headers['X-Role'] = api.auth.role;
  }
  if (api.auth?.locale && !headers['X-Locale'] && !headers['x-locale']) {
    headers['X-Locale'] = api.auth.locale;
  }
  if (api.auth?.authenticator && !headers['X-Authenticator'] && !headers['x-authenticator']) {
    headers['X-Authenticator'] = api.auth.authenticator;
  }
  return headers;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image preview'));
    img.src = src;
  });
}

function drawRotatedImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  unrotatedWidth: number,
  unrotatedHeight: number,
  rotation: RotationAngle,
) {
  ctx.save();
  if (rotation === 90) {
    ctx.translate(unrotatedHeight, 0);
    ctx.rotate(Math.PI / 2);
  } else if (rotation === 180) {
    ctx.translate(unrotatedWidth, unrotatedHeight);
    ctx.rotate(Math.PI);
  } else if (rotation === 270) {
    ctx.translate(0, unrotatedWidth);
    ctx.rotate((3 * Math.PI) / 2);
  }
  ctx.drawImage(img, 0, 0, unrotatedWidth, unrotatedHeight);
  ctx.restore();
}

function useToolbarRovingFallback(toolbarRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || typeof HTMLElement === 'undefined' || 'focusGroup' in HTMLElement.prototype) {
      return;
    }
    const getItems = () => Array.from(bar.querySelectorAll<HTMLButtonElement>('button'));
    const initial = getItems();
    initial.forEach((btn, idx) => {
      btn.tabIndex = idx === 0 ? 0 : -1;
    });

    const handleFocusIn = (event: FocusEvent) => {
      const items = getItems();
      const target = event.target as HTMLButtonElement | null;
      if (target && items.includes(target)) {
        items.forEach((btn) => {
          btn.tabIndex = btn === target ? 0 : -1;
        });
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const items = getItems();
      if (!items.length) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      if (current < 0) return;

      const rtl = getComputedStyle(bar).direction === 'rtl';
      let nextIndex = -1;
      if (event.key === 'ArrowRight') {
        nextIndex = (current + (rtl ? -1 : 1) + items.length) % items.length;
      } else if (event.key === 'ArrowLeft') {
        nextIndex = (current + (rtl ? 1 : -1) + items.length) % items.length;
      } else if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = items.length - 1;
      }
      if (nextIndex >= 0) {
        event.preventDefault();
        items[nextIndex].focus();
      }
    };

    bar.addEventListener('focusin', handleFocusIn);
    bar.addEventListener('keydown', handleKeyDown);
    return () => {
      bar.removeEventListener('focusin', handleFocusIn);
      bar.removeEventListener('keydown', handleKeyDown);
    };
  }, [toolbarRef]);
}

function resolveOcrItemId(item: OcrItem): string {
  return item.path ?? String(item.id ?? item.key);
}

export function PdfJsViewer({
  url,
  attachmentId,
  filename,
  mimetype,
  pdfjsCdnUrl,
  pdfjsWorkerUrl,
  items,
  selected,
  onSelectItem,
  scale = 1.25,
}: {
  url?: string;
  attachmentId?: string | number | null;
  filename?: string;
  mimetype?: string;
  pdfjsCdnUrl?: string;
  pdfjsWorkerUrl?: string;
  items?: OcrItem[];
  selected?: OcrItem;
  onSelectItem?: (id: string) => void;
  scale?: number;
}) {
  const api = useApp().apiClient;
  const t = useT();
  const viewportId = useId();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [loadedSource, setLoadedSource] = useState<LoadedPreviewSource | null>(null);
  const [fetching, setFetching] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState('');
  const [renderVersion, setRenderVersion] = useState(0);
  const [zoomIndex, setZoomIndex] = useState(DEFAULT_ZOOM_INDEX);
  const [rotation, setRotation] = useState<RotationAngle>(0);
  const [announcement, setAnnouncement] = useState('');

  useToolbarRovingFallback(toolbarRef);

  const token = api.auth?.token;
  const role = api.auth?.role;
  const baseURL = api.axios?.defaults?.baseURL;
  const resolvedUrl = resolvePreviewAuthUrl({ url, attachmentId, baseURL });
  const zoom = ZOOM_STEPS[zoomIndex] ?? 1;
  const atMinZoom = zoomIndex <= 0;
  const atMaxZoom = zoomIndex >= ZOOM_STEPS.length - 1;

  useEffect(() => {
    setZoomIndex(DEFAULT_ZOOM_INDEX);
    setRotation(0);
    setAnnouncement('');
  }, [resolvedUrl]);

  useEffect(() => {
    if (!resolvedUrl) {
      setLoadedSource(null);
      setError('');
      return;
    }

    let cancelled = false;
    let createdObjectUrl: string | undefined;
    const controller = new AbortController();

    async function loadSource() {
      setFetching(true);
      setError('');
      setLoadedSource(null);
      try {
        const fetched = await fetchAuthenticatedPreview({
          url: resolvedUrl,
          origin: window.location.origin,
          headers: collectApiHeaders(api),
          mimetype,
          filename,
          signal: controller.signal,
        });
        if (cancelled) return;
        if (fetched.kind === 'image') {
          createdObjectUrl = URL.createObjectURL(fetched.blob);
        }
        setLoadedSource({
          kind: fetched.kind,
          bytes: fetched.bytes,
          objectUrl: createdObjectUrl,
        });
      } catch (failure) {
        if (!cancelled) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      } finally {
        if (!cancelled) {
          setFetching(false);
        }
      }
    }

    loadSource();
    return () => {
      cancelled = true;
      controller.abort();
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [api, resolvedUrl, mimetype, filename, token, role]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.replaceChildren();
    if (!loadedSource) return;

    const currentSource = loadedSource;
    let cancelled = false;
    let task: PdfLoadingTask | undefined;

    async function renderDocument() {
      setRendering(true);
      setError('');
      container.replaceChildren();
      try {
        if (currentSource.kind === 'image' && currentSource.objectUrl) {
          const img = await loadImageElement(currentSource.objectUrl);
          if (cancelled) return;
          const natWidth = img.naturalWidth || img.width || 1;
          const natHeight = img.naturalHeight || img.height || 1;
          const fitRatio = natWidth > MAX_IMAGE_BASE_WIDTH ? MAX_IMAGE_BASE_WIDTH / natWidth : 1;
          const unrotatedWidth = Math.max(1, Math.round(natWidth * fitRatio * zoom));
          const unrotatedHeight = Math.max(1, Math.round(natHeight * fitRatio * zoom));
          const pixelScale = unrotatedWidth / natWidth;
          const rotatedSize = getRotatedDimensions(unrotatedWidth, unrotatedHeight, rotation);

          const wrap = document.createElement('div');
          Object.assign(wrap.style, {
            position: 'relative',
            margin: '0 auto 16px',
            width: `${rotatedSize.width}px`,
            height: `${rotatedSize.height}px`,
          });
          wrap.dataset.page = '1';
          wrap.dataset.unrotatedWidth = String(unrotatedWidth);
          wrap.dataset.unrotatedHeight = String(unrotatedHeight);
          wrap.dataset.pixelScale = String(pixelScale);

          const canvas = document.createElement('canvas');
          canvas.width = rotatedSize.width;
          canvas.height = rotatedSize.height;
          canvas.style.display = 'block';
          const canvasContext = canvas.getContext('2d');
          if (!canvasContext) throw new Error(t('Canvas context is unavailable'));
          drawRotatedImage(canvasContext, img, unrotatedWidth, unrotatedHeight, rotation);
          wrap.appendChild(canvas);
          container.appendChild(wrap);
          return;
        }

        if (!pdfjsCdnUrl || !pdfjsWorkerUrl) {
          return;
        }
        const effectiveScale = scale * zoom;
        const pdfjs = (await import(/* webpackIgnore: true */ pdfjsCdnUrl)) as PdfJsModule;
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;
        task = pdfjs.getDocument({ data: currentSource.bytes.slice() });
        const pdf = await task.promise;
        for (let number = 1; number <= pdf.numPages; number += 1) {
          if (cancelled) return;
          const page = await pdf.getPage(number);
          const unrotatedViewport = page.getViewport({ scale: effectiveScale });
          const baseRotate = typeof page.rotate === 'number' ? page.rotate : 0;
          const viewport = page.getViewport({
            scale: effectiveScale,
            rotation: (baseRotate + rotation) % 360,
          });
          const wrap = document.createElement('div');
          Object.assign(wrap.style, {
            position: 'relative',
            margin: '0 auto 16px',
            width: `${viewport.width}px`,
            height: `${viewport.height}px`,
          });
          wrap.dataset.page = String(number);
          wrap.dataset.unrotatedWidth = String(unrotatedViewport.width);
          wrap.dataset.unrotatedHeight = String(unrotatedViewport.height);
          wrap.dataset.pixelScale = String(effectiveScale);

          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.style.display = 'block';
          const canvasContext = canvas.getContext('2d');
          if (!canvasContext) throw new Error(t('Canvas context is unavailable'));
          wrap.appendChild(canvas);
          await page.render({ canvasContext, viewport }).promise;
          if (cancelled) return;
          container.appendChild(wrap);
        }
      } catch (failure) {
        if (!cancelled) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      } finally {
        if (!cancelled) {
          setRenderVersion((version) => version + 1);
          setRendering(false);
        }
      }
    }

    renderDocument();
    return () => {
      cancelled = true;
      task?.destroy().catch(() => {});
      container.replaceChildren();
    };
  }, [loadedSource, pdfjsCdnUrl, pdfjsWorkerUrl, scale, zoom, rotation, t]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.querySelectorAll('.ocr-verify-overlay').forEach((node) => node.remove());

    const activeId = selected ? resolveOcrItemId(selected) : '';
    const allItems = items?.length ? items : selected ? [selected] : [];
    if (!allItems.length) return;

    const pages = Array.from(container.querySelectorAll<HTMLDivElement>('[data-page]'));
    for (const page of pages) {
      const pageNum = Number(page.dataset.page) || 1;
      const pageItems = allItems.filter((entry) => (entry.page || 1) === pageNum);
      if (!pageItems.length) continue;

      const unrotatedWidth = Number(page.dataset.unrotatedWidth) || page.clientWidth;
      const unrotatedHeight = Number(page.dataset.unrotatedHeight) || page.clientHeight;
      const pixelScale = Number(page.dataset.pixelScale) || scale * zoom;

      // Render non-selected boxes first so the active yellow box sits cleanly on top
      const ordered = [...pageItems].sort((a, b) => {
        const aSelected = resolveOcrItemId(a) === activeId ? 1 : 0;
        const bSelected = resolveOcrItemId(b) === activeId ? 1 : 0;
        return aSelected - bSelected;
      });

      const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      overlay.setAttribute('class', 'ocr-verify-overlay');
      overlay.setAttribute('width', String(page.clientWidth));
      overlay.setAttribute('height', String(page.clientHeight));
      Object.assign(overlay.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });

      let appendedCount = 0;
      for (const entry of ordered) {
        const points = getOverlayPoints(entry, unrotatedWidth, unrotatedHeight, pixelScale, rotation);
        if (!points) continue;
        const entryId = resolveOcrItemId(entry);
        const isActive = entryId === activeId;
        const isLowConf = entry.confidence != null && entry.confidence < 0.8;

        const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
        polygon.setAttribute('points', points);
        polygon.dataset.ocrItemId = entryId;
        if (isActive) {
          polygon.setAttribute('fill', 'rgba(255, 193, 7, 0.25)');
          polygon.setAttribute('stroke', '#faad14');
          polygon.setAttribute('stroke-width', '2.4');
        } else if (isLowConf) {
          polygon.setAttribute('fill', 'rgba(250, 140, 22, 0.10)');
          polygon.setAttribute('stroke', 'rgba(250, 140, 22, 0.72)');
          polygon.setAttribute('stroke-width', '1.5');
          polygon.setAttribute('stroke-dasharray', '4 2');
        } else {
          polygon.setAttribute('fill', 'rgba(22, 119, 255, 0.06)');
          polygon.setAttribute('stroke', 'rgba(22, 119, 255, 0.42)');
          polygon.setAttribute('stroke-width', '1.2');
        }

        if (onSelectItem) {
          polygon.style.pointerEvents = 'auto';
          polygon.style.cursor = 'pointer';
          const titleNode = document.createElementNS('http://www.w3.org/2000/svg', 'title');
          titleNode.textContent = `${entry.key}: ${entry.value == null ? '' : String(entry.value)}`;
          polygon.appendChild(titleNode);
          polygon.addEventListener('click', () => {
            onSelectItem(entryId);
          });
        }
        overlay.appendChild(polygon);
        appendedCount += 1;
      }

      if (appendedCount > 0) {
        page.appendChild(overlay);
      }
    }

    if (selected) {
      const selectedPage = container.querySelector<HTMLDivElement>(`[data-page="${selected.page || 1}"]`);
      selectedPage?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }
  }, [items, selected, onSelectItem, scale, zoom, rotation, renderVersion]);

  if (!resolvedUrl) {
    return <Alert type="warning" message={t('Attachment is missing')} />;
  }

  const handleZoomOut = () => {
    if (atMinZoom) return;
    const nextIdx = zoomIndex - 1;
    setZoomIndex(nextIdx);
    setAnnouncement(t('Zoom {{percent}}%', { percent: Math.round(ZOOM_STEPS[nextIdx] * 100) }));
  };

  const handleZoomIn = () => {
    if (atMaxZoom) return;
    const nextIdx = zoomIndex + 1;
    setZoomIndex(nextIdx);
    setAnnouncement(t('Zoom {{percent}}%', { percent: Math.round(ZOOM_STEPS[nextIdx] * 100) }));
  };

  const handleResetView = () => {
    setZoomIndex(DEFAULT_ZOOM_INDEX);
    setRotation(0);
    setAnnouncement(t('View reset'));
  };

  const handleRotateLeft = () => {
    const next = normalizeRotation(rotation - 90);
    setRotation(next);
    setAnnouncement(t('Rotated {{degrees}}°', { degrees: next }));
  };

  const handleRotateRight = () => {
    const next = normalizeRotation(rotation + 90);
    setRotation(next);
    setAnnouncement(t('Rotated {{degrees}}°', { degrees: next }));
  };

  const loading = fetching || rendering;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '70vh', border: '1px solid #f0f0f0' }}>
      <style>{TOOLBAR_STYLES}</style>
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label={t('Preview controls')}
        aria-controls={viewportId}
        className="ocr-verify-preview-toolbar"
        {...({ focusgroup: 'toolbar wrap' } as React.HTMLAttributes<HTMLDivElement>)}
      >
        <div role="group" aria-label={t('Zoom')} className="ocr-verify-preview-group">
          <button
            type="button"
            className="ocr-verify-preview-btn"
            aria-label={t('Zoom out')}
            title={t('Zoom out')}
            aria-disabled={atMinZoom ? 'true' : undefined}
            onClick={handleZoomOut}
          >
            <ZoomOutOutlined aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ocr-verify-preview-btn"
            aria-label={t('Reset view')}
            title={t('Reset view')}
            onClick={handleResetView}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="ocr-verify-preview-btn"
            aria-label={t('Zoom in')}
            title={t('Zoom in')}
            aria-disabled={atMaxZoom ? 'true' : undefined}
            onClick={handleZoomIn}
          >
            <ZoomInOutlined aria-hidden="true" />
          </button>
        </div>
        <span role="separator" aria-orientation="vertical" className="ocr-verify-preview-sep" />
        <div role="group" aria-label={t('Rotate')} className="ocr-verify-preview-group">
          <button
            type="button"
            className="ocr-verify-preview-btn"
            aria-label={t('Rotate left')}
            title={t('Rotate left')}
            onClick={handleRotateLeft}
          >
            <RotateLeftOutlined aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ocr-verify-preview-btn"
            aria-label={t('Rotate right')}
            title={t('Rotate right')}
            onClick={handleRotateRight}
          >
            <RotateRightOutlined aria-hidden="true" />
          </button>
        </div>
        {rotation !== 0 && (
          <span aria-hidden="true" style={{ fontSize: 12, color: '#666', marginInlineStart: 4 }}>
            {rotation}°
          </span>
        )}
      </div>
      <p role="status" aria-live="polite" style={SR_ONLY_STYLE}>
        {announcement}
      </p>
      <div
        id={viewportId}
        style={{ position: 'relative', flex: 1, overflow: 'auto', background: '#f5f5f5', padding: 16 }}
      >
        {loading && <Spin style={{ position: 'absolute', top: 16, right: 16, zIndex: 1 }} />}
        {error && (
          <Alert type="error" message={t('Preview render failed')} description={error} style={{ marginBottom: 12 }} />
        )}
        <div ref={containerRef} />
      </div>
    </div>
  );
}
