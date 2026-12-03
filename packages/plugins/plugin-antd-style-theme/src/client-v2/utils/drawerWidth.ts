// SPDX-License-Identifier: Apache-2.0

export const DRAWER_WIDTH_STORAGE_KEY = 'antd-style-theme:drawer-width';
export const MIN_DRAWER_WIDTH = 480;
export const DEFAULT_DRAWER_WIDTH = 780;

export const DRAWER_WIDTH_PRESETS = {
  compact: 580,
  wide: 780,
  xl: 1040,
} as const;

export type DrawerWidthPreset = keyof typeof DRAWER_WIDTH_PRESETS;

export function clampDrawerWidth(width: number): number {
  const viewportMax =
    typeof window !== 'undefined' && window.innerWidth > 0 ? Math.floor(window.innerWidth * 0.88) : 1280;
  const effectiveMax = Math.max(MIN_DRAWER_WIDTH, viewportMax);
  return Math.min(effectiveMax, Math.max(MIN_DRAWER_WIDTH, Math.round(width)));
}

export function getStoredDrawerWidth(): number {
  if (typeof window === 'undefined') {
    return DEFAULT_DRAWER_WIDTH;
  }
  try {
    const raw = window.localStorage.getItem(DRAWER_WIDTH_STORAGE_KEY);
    if (!raw) return clampDrawerWidth(DEFAULT_DRAWER_WIDTH);
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return clampDrawerWidth(DEFAULT_DRAWER_WIDTH);
    return clampDrawerWidth(parsed);
  } catch {
    return clampDrawerWidth(DEFAULT_DRAWER_WIDTH);
  }
}

export function setStoredDrawerWidth(width: number): number {
  const clamped = clampDrawerWidth(width);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(DRAWER_WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage quota or private mode errors
    }
  }
  return clamped;
}

export function matchDrawerWidthPreset(width: number): DrawerWidthPreset | undefined {
  if (Math.abs(width - DRAWER_WIDTH_PRESETS.compact) <= 24) return 'compact';
  if (Math.abs(width - DRAWER_WIDTH_PRESETS.wide) <= 24) return 'wide';
  if (Math.abs(width - DRAWER_WIDTH_PRESETS.xl) <= 24) return 'xl';
  return undefined;
}
