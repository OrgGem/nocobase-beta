/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ChartType, FieldOption } from '@nocobase/plugin-data-visualization/client-v2';

import { tExpr } from '../locale';

export type DataRow = Record<string, unknown>;

export type AggregationMode = 'first' | 'last' | 'sum' | 'avg' | 'min' | 'max' | 'count';

export const CHART_PALETTE = [
  '#1677ff',
  '#13c2c2',
  '#52c41a',
  '#faad14',
  '#722ed1',
  '#eb2f96',
  '#fa541c',
  '#2f54eb',
] as const;

export const HEATMAP_PALETTES = {
  blue: ['#eff6ff', '#bfdbfe', '#60a5fa', '#2563eb', '#1e3a8a'],
  green: ['#f0fdf4', '#bbf7d0', '#4ade80', '#16a34a', '#14532d'],
  warm: ['#fffbeb', '#fde68a', '#fb923c', '#ea580c', '#9a3412'],
  purple: ['#faf5ff', '#e9d5ff', '#c084fc', '#9333ea', '#581c87'],
  diverging: ['#2563eb', '#93c5fd', '#f8fafc', '#fca5a5', '#dc2626'],
} as const;

export type HeatmapPaletteKey = keyof typeof HEATMAP_PALETTES;

export function hasNumericValue(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return Number.isFinite(Number(value));
  }
  return false;
}

export function toNumber(value: unknown, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

const NUMBER_LOCALE = 'en-US';

export function formatNumber(value: unknown, precision?: number, compact = false) {
  const numeric = toNumber(value);
  const options: Intl.NumberFormatOptions =
    typeof precision === 'number' && Number.isFinite(precision)
      ? { minimumFractionDigits: precision, maximumFractionDigits: precision }
      : { maximumFractionDigits: 2 };
  if (compact) {
    options.notation = 'compact';
    options.maximumFractionDigits = Math.min(options.maximumFractionDigits ?? 2, 2);
    options.minimumFractionDigits = Math.min(options.minimumFractionDigits ?? 0, 2);
  }
  try {
    return new Intl.NumberFormat(NUMBER_LOCALE, options).format(numeric);
  } catch {
    return String(numeric);
  }
}

export function formatMetric(
  value: unknown,
  options?: { precision?: number; compact?: boolean; prefix?: string; suffix?: string },
): string {
  if (!hasNumericValue(value)) {
    return '—';
  }
  const formatted = formatNumber(value, options?.precision, options?.compact);
  const prefix = options?.prefix ?? '';
  const suffix = options?.suffix ?? '';
  return `${prefix}${formatted}${suffix}`;
}

export function aggregateValues(values: number[], mode: AggregationMode = 'first'): number | null {
  if (!values.length) {
    return mode === 'count' ? 0 : null;
  }
  switch (mode) {
    case 'first':
      return values[0];
    case 'last':
      return values[values.length - 1];
    case 'sum':
      return values.reduce((acc, item) => acc + item, 0);
    case 'avg':
      return values.reduce((acc, item) => acc + item, 0) / values.length;
    case 'min':
      return Math.min(...values);
    case 'max':
      return Math.max(...values);
    case 'count':
      return values.length;
    default:
      return values[0];
  }
}

export function computeDelta(
  current: number,
  baseline: number,
): { diff: number; percent: number | null; direction: 'up' | 'down' | 'flat' } {
  const diff = current - baseline;
  const direction = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat';
  const percent = baseline !== 0 ? (diff / Math.abs(baseline)) * 100 : null;
  return { diff, percent, direction };
}

export function clampLimit(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = toNumber(value, fallback);
  return Math.max(0, Math.floor(parsed));
}

export function getFirstField(fields: FieldOption[] = []) {
  return fields[0]?.value;
}

export function getSecondField(fields: FieldOption[] = []) {
  return fields[1]?.value || fields[0]?.value;
}

export function getMeasureField(fields: FieldOption[] = [], measures?: { field: string | string[]; alias?: string }[]) {
  const measure = measures?.[0];
  if (measure?.alias) {
    return measure.alias;
  }
  if (Array.isArray(measure?.field)) {
    return measure.field.filter(Boolean).join('.');
  }
  return measure?.field || getSecondField(fields);
}

export function getDimensionField(
  fields: FieldOption[] = [],
  dimensions?: { field: string | string[]; alias?: string }[],
) {
  const dimension = dimensions?.[0];
  if (dimension?.alias) {
    return dimension.alias;
  }
  if (Array.isArray(dimension?.field)) {
    return dimension.field.filter(Boolean).join('.');
  }
  return dimension?.field || getFirstField(fields);
}

export function getSecondDimensionField(
  fields: FieldOption[] = [],
  dimensions?: { field: string | string[]; alias?: string }[],
) {
  const dimension = dimensions?.[1];
  if (dimension?.alias) {
    return dimension.alias;
  }
  if (Array.isArray(dimension?.field)) {
    return dimension.field.filter(Boolean).join('.');
  }
  if (dimension?.field) {
    return dimension.field;
  }
  const firstDim = getDimensionField(fields, dimensions);
  const distinct = fields.find((field) => field.value && field.value !== firstDim);
  return distinct?.value || fields[1]?.value || fields[0]?.value;
}

export function getFallbackTextField(fields: FieldOption[] = [], excludeField?: string) {
  const match = fields.find((field) => field.value && field.value !== excludeField);
  return match?.value || '';
}

export function sortRows(rows: DataRow[], field?: string, order: 'ascend' | 'descend' = 'descend') {
  if (!field) {
    return [...rows];
  }
  return [...rows].sort((a, b) => {
    const av = a[field];
    const bv = b[field];
    const an = toNumber(av, Number.NaN);
    const bn = toNumber(bv, Number.NaN);
    const result = Number.isNaN(an) || Number.isNaN(bn) ? String(av ?? '').localeCompare(String(bv ?? '')) : an - bn;
    return order === 'ascend' ? result : -result;
  });
}

export function fieldLabel(fieldProps: Record<string, { label?: string }> = {}, field?: string, fallback?: string) {
  if (!field) {
    return fallback || '';
  }
  return fieldProps[field]?.label || fallback || field;
}

export const fieldConfig = (name: string, title: string, required = true) => ({
  [name]: {
    title: tExpr(title),
    type: 'string',
    'x-decorator': 'FormItem',
    'x-component': 'Select',
    'x-reactions': '{{ useChartFields }}',
    required,
  },
});

export const inputConfig = (name: string, title: string, defaultValue?: string) => ({
  [name]: {
    title: tExpr(title),
    type: 'string',
    'x-decorator': 'FormItem',
    'x-component': 'Input',
    default: defaultValue,
  },
});

export const percentNumberConfig = (name: string, title: string, defaultValue?: number) => ({
  [name]: {
    title: tExpr(title),
    type: 'number',
    'x-decorator': 'FormItem',
    'x-component': 'InputNumber',
    default: defaultValue,
    'x-component-props': {
      min: 0,
      max: 100,
      addonAfter: '%',
    },
  },
});

export const numberConfig = (name: string, title: string, defaultValue?: number) => ({
  [name]: {
    title: tExpr(title),
    type: 'number',
    'x-decorator': 'FormItem',
    'x-component': 'InputNumber',
    default: defaultValue,
  },
});

export const numberRangeConfig = (name: string, title: string, defaultValue?: number, min?: number, max?: number) => ({
  [name]: {
    title: tExpr(title),
    type: 'number',
    'x-decorator': 'FormItem',
    'x-component': 'InputNumber',
    default: defaultValue,
    'x-component-props': {
      min,
      max,
    },
  },
});

export const selectConfig = (
  name: string,
  title: string,
  options: { label: string; value: string }[],
  defaultValue?: string,
) => ({
  [name]: {
    title: tExpr(title),
    type: 'string',
    'x-decorator': 'FormItem',
    'x-component': 'Select',
    default: defaultValue,
    enum: options.map((option) => ({
      ...option,
      label: option.label ? tExpr(option.label) : option.label,
    })),
  },
});

export const booleanConfig = (name: string, title: string, defaultValue = false) => ({
  [name]: {
    'x-content': tExpr(title),
    type: 'boolean',
    'x-decorator': 'FormItem',
    'x-component': 'Checkbox',
    default: defaultValue,
  },
});

const FALLBACK_PLOT_COLOR = '#30bf78';
const HEX_COLOR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR = /^rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(,\s*[\d.]+\s*)?\)$/i;
const NAMED_COLOR = /^[a-z]+$/i;

// Color values come from user-facing chart options, so anything that is not a plain CSS color string is dropped before reaching DOM/SVG styles.
export function isValidPlotColor(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const color = value.trim();
  return HEX_COLOR.test(color) || RGB_COLOR.test(color) || NAMED_COLOR.test(color);
}

export function resolvePlotColor(value: unknown, fallback: string = FALLBACK_PLOT_COLOR) {
  return isValidPlotColor(value) ? value.trim() : fallback;
}

const SEMANTIC_STATUS_COLORS: Array<[RegExp, string]> = [
  [/^(success|done|completed|complete|approved|active|healthy|ok|pass|passed|paid|published|green)$/i, '#52c41a'],
  [/^(error|fail|failed|rejected|critical|danger|overdue|blocked|cancelled|canceled|red)$/i, '#ff4d4f'],
  [/^(warning|warn|pending|waiting|review|hold|paused|draft|amber|orange|yellow)$/i, '#faad14'],
  [/^(running|processing|in[_ -]?progress|open|new|info|started|blue)$/i, '#1677ff'],
];

export function resolveSemanticColor(value: unknown, fallback?: string): string | undefined {
  if (typeof value !== 'string' || !value.trim()) {
    return fallback;
  }
  const raw = value.trim();
  for (const [pattern, color] of SEMANTIC_STATUS_COLORS) {
    if (pattern.test(raw)) {
      return color;
    }
  }
  if (isValidPlotColor(raw)) {
    return raw;
  }
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) {
    hash = (hash * 31 + raw.charCodeAt(i)) >>> 0;
  }
  return CHART_PALETTE[hash % CHART_PALETTE.length];
}

export function parseColorRange(input: unknown): string[] | undefined {
  if (typeof input !== 'string' || !input.trim()) {
    return undefined;
  }
  const colors = input
    .split(',')
    .map((item) => item.trim())
    .filter((item) => isValidPlotColor(item));
  return colors.length >= 2 ? colors : undefined;
}

function parseHexToRgb(color: string): [number, number, number] | null {
  const trimmed = color.trim();
  if (!trimmed.startsWith('#')) {
    return null;
  }
  const hex = trimmed.slice(1);
  if (hex.length === 3 || hex.length === 4) {
    const r = Number.parseInt(hex[0] + hex[0], 16);
    const g = Number.parseInt(hex[1] + hex[1], 16);
    const b = Number.parseInt(hex[2] + hex[2], 16);
    return [r, g, b];
  }
  if (hex.length === 6 || hex.length === 8) {
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return [r, g, b];
  }
  return null;
}

function parseCssColorToRgb(color: string): [number, number, number] | null {
  const fromHex = parseHexToRgb(color);
  if (fromHex) {
    return fromHex;
  }
  const rgbMatch = color.trim().match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgbMatch) {
    return [
      Math.max(0, Math.min(255, Number(rgbMatch[1]))),
      Math.max(0, Math.min(255, Number(rgbMatch[2]))),
      Math.max(0, Math.min(255, Number(rgbMatch[3]))),
    ];
  }
  return null;
}

export function interpolateColorScale(ratio: number, stops: readonly string[]): string {
  if (!stops.length) {
    return '#1677ff';
  }
  if (stops.length === 1) {
    return stops[0];
  }
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const scaled = clamped * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(scaled));
  const localT = scaled - index;
  const startRgb = parseCssColorToRgb(stops[index]);
  const endRgb = parseCssColorToRgb(stops[index + 1]);
  if (!startRgb || !endRgb) {
    return localT < 0.5 ? stops[index] : stops[index + 1];
  }
  const r = Math.round(startRgb[0] + (endRgb[0] - startRgb[0]) * localT);
  const g = Math.round(startRgb[1] + (endRgb[1] - startRgb[1]) * localT);
  const b = Math.round(startRgb[2] + (endRgb[2] - startRgb[2]) * localT);
  return `rgb(${r}, ${g}, ${b})`;
}

export function getContrastTextColor(bgColor: string): '#1f2937' | '#ffffff' {
  const rgb = parseCssColorToRgb(bgColor);
  if (!rgb) {
    return '#1f2937';
  }
  const [r, g, b] = rgb.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : Math.pow((normalized + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.36 ? '#1f2937' : '#ffffff';
}

// `link` is rendered as `<a href>`, so anything that can execute script (e.g. `javascript:`) must be dropped before it reaches the DOM.
export function isSafeLink(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) {
    return false;
  }
  const link = value.trim();
  return !/^(javascript|data|vbscript):/i.test(link);
}

export type AdvancedChart = ChartType;
