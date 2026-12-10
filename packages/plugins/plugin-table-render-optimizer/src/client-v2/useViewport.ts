/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

export function useViewport(
  ref: RefObject<HTMLDivElement>,
  heightMode: string,
  maxHeight: number,
  height: unknown,
  ready: boolean,
) {
  const [size, setSize] = useState({ width: 800, height: maxHeight });
  const constrained = heightMode === 'specifyValue' || heightMode === 'fullHeight';
  const measureTableChrome = constrained && ready;
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    function measure(observedWidth?: number) {
      const rect = observedWidth === undefined || constrained ? root.getBoundingClientRect() : undefined;
      const header = measureTableChrome
        ? root.querySelector('.ant-table-thead')?.getBoundingClientRect().height || 0
        : 0;
      const pagination = measureTableChrome ? root.querySelector<HTMLElement>('.ant-pagination') : null;
      const paginationStyle = pagination ? getComputedStyle(pagination) : undefined;
      const footer =
        (pagination?.getBoundingClientRect().height || 0) +
        (Number.parseFloat(paginationStyle?.marginTop || '0') || 0) +
        (Number.parseFloat(paginationStyle?.marginBottom || '0') || 0);
      const next = {
        width: Math.max(1, (rect?.width ?? observedWidth) || 800),
        height: Math.max(1, constrained && rect?.height ? Math.floor(rect.height - header - footer) : maxHeight),
      };
      setSize((previous) => (previous.width === next.width && previous.height === next.height ? previous : next));
    }
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) =>
      measure(entries.find((entry) => entry.target === root)?.contentRect.width),
    );
    observer.observe(root);
    if (measureTableChrome) {
      for (const element of root.querySelectorAll('.ant-table-thead, .ant-pagination')) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [ref, constrained, heightMode, maxHeight, height, measureTableChrome]);
  return size;
}
