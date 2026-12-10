/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useViewport } from '../useViewport';

function Fixture({ mode, ready }: { mode: string; ready: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useViewport(ref, mode, 600, 500, ready);
  return (
    <div ref={ref} data-testid="area">
      {ready && (
        <>
          <div className="ant-table-thead" />
          <div className="ant-pagination" />
        </>
      )}
      <output data-width={size.width}>{size.height}</output>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('table viewport lifecycle', () => {
  it('measures the header when columns finish loading and releases observers', () => {
    const disconnect = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe;
        disconnect = disconnect;
      },
    );
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.className === 'ant-table-thead' ? 40 : this.className === 'ant-pagination' ? 32 : 500;
      return { x: 0, y: 0, width: 800, height, top: 0, left: 0, right: 800, bottom: height, toJSON: () => ({}) };
    });
    const view = render(<Fixture mode="specifyValue" ready={false} />);
    expect(screen.getByRole('status').textContent).toBe('500');
    view.rerender(<Fixture mode="specifyValue" ready />);
    expect(screen.getByRole('status').textContent).toBe('428');
    view.unmount();
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(observe).toHaveBeenCalledTimes(4);
  });

  it('uses the configured cap in automatic-height mode', () => {
    render(<Fixture mode="auto" ready />);
    expect(screen.getByRole('status').textContent).toBe('600');
  });

  it('observes only the container in automatic mode without measuring layout on resize', () => {
    const observe = vi.fn();
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    let resize: ResizeObserverCallback;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = callback;
        }
        observe = observe;
        disconnect = vi.fn();
      },
    );

    const view = render(<Fixture mode="auto" ready={false} />);
    view.rerender(<Fixture mode="auto" ready />);
    const area = screen.getByTestId('area');
    expect(observe.mock.calls).toEqual([[area]]);
    measure.mockClear();
    const entry: ResizeObserverEntry = {
      target: area,
      contentRect: {
        x: 0,
        y: 0,
        width: 960,
        height: 500,
        top: 0,
        left: 0,
        right: 960,
        bottom: 500,
        toJSON: () => ({}),
      },
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
    };
    act(() => resize([entry], null));
    expect(measure).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('600');
    expect(screen.getByRole('status').getAttribute('data-width')).toBe('960');
  });
});
