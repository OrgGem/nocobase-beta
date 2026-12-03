/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { OcrPoint, OcrRect } from '../../shared/types';

export type RotationAngle = 0 | 90 | 180 | 270;

export function normalizeRotation(degrees: number): RotationAngle {
  const normalized = (((Math.round(degrees / 90) * 90) % 360) + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

export function getRotatedDimensions(
  unrotatedWidth: number,
  unrotatedHeight: number,
  rotation = 0,
): { width: number; height: number } {
  const angle = normalizeRotation(rotation);
  return angle === 90 || angle === 270
    ? { width: unrotatedHeight, height: unrotatedWidth }
    : { width: unrotatedWidth, height: unrotatedHeight };
}

export function rotatePoint(
  x: number,
  y: number,
  unrotatedWidth: number,
  unrotatedHeight: number,
  rotation = 0,
): OcrPoint {
  const angle = normalizeRotation(rotation);
  if (angle === 90) {
    return { x: unrotatedHeight - y, y: x };
  }
  if (angle === 180) {
    return { x: unrotatedWidth - x, y: unrotatedHeight - y };
  }
  if (angle === 270) {
    return { x: y, y: unrotatedWidth - x };
  }
  return { x, y };
}

export function getOverlayPoints(
  item: { rect?: OcrRect; points?: OcrPoint[] },
  width: number,
  height: number,
  scale: number,
  rotation = 0,
): string {
  if (item.points?.length) {
    return item.points
      .map(({ x, y }) => {
        const px = x <= 1 ? x * width : x * scale;
        const py = y <= 1 ? y * height : y * scale;
        const rotated = rotatePoint(px, py, width, height, rotation);
        return `${rotated.x},${rotated.y}`;
      })
      .join(' ');
  }
  const rect = item.rect;
  if (!rect) return '';
  const factorX = rect.unit === 'normalized' ? width : scale;
  const factorY = rect.unit === 'normalized' ? height : scale;
  const x = rect.x * factorX;
  const y = rect.y * factorY;
  const right = x + rect.width * factorX;
  const bottom = y + rect.height * factorY;
  const corners: OcrPoint[] = [
    { x, y },
    { x: right, y },
    { x: right, y: bottom },
    { x, y: bottom },
  ];
  return corners
    .map((corner) => {
      const rotated = rotatePoint(corner.x, corner.y, width, height, rotation);
      return `${rotated.x},${rotated.y}`;
    })
    .join(' ');
}
