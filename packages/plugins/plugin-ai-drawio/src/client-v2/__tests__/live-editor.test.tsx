// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DrawioBlock } from '../DrawioBlock';
import { getDiagram, setDiagram } from '../diagramStore';
import { wrapWithMxFile } from '../runtime/xml-utils';

vi.mock('@nocobase/client-v2', () => ({ useApp: () => ({ apiClient: {} }) }));
vi.mock('../locale', () => ({ useT: () => (key: string) => key }));

const origin = 'https://drawio.example';
const xml = (label: string) => wrapWithMxFile(`<mxCell id="node" parent="1" vertex="1" value="${label}" />`);

function openEditor() {
  vi.useFakeTimers();
  setDiagram('diagram', 'Demo', xml('A'));
  const view = render(<DrawioBlock baseUrlOverride={origin} />);
  const iframe = screen.getByTitle<HTMLIFrameElement>('drawio-editor');
  const source = iframe.contentWindow;
  if (!source) throw new Error('Missing draw.io window');
  const post = vi.spyOn(source, 'postMessage').mockImplementation(() => {});
  const receive = (event: string, label?: string) => {
    act(() => {
      const data = JSON.stringify({ event, xml: label && xml(label) });
      window.dispatchEvent(new MessageEvent('message', { source, origin, data }));
    });
  };
  const edit = (label: string) => act(() => setDiagram('diagram', 'Demo', xml(label)));
  const sent = () => post.mock.calls.map(([data]) => JSON.parse(String(data)).xml);
  receive('init');
  receive('load', 'A');
  post.mockClear();
  return { edit, receive, sent, unmount: view.unmount };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AI edits while the draw.io popup stays open', () => {
  it('retries an unacknowledged edit once on the same iframe', () => {
    const { edit, sent } = openEditor();
    edit('B');
    expect(sent()).toEqual([xml('B')]);
    vi.advanceTimersByTime(10000);
    expect(sent()).toEqual([xml('B'), xml('B')]);
  });

  it('does not skip a revert after a late load response', () => {
    const { edit, receive, sent } = openEditor();
    edit('B');
    receive('load', 'B');
    receive('load', 'A');
    edit('A');
    receive('load', 'A');
    vi.advanceTimersByTime(10000);
    expect(sent()).toEqual([xml('B'), xml('A')]);
  });

  it('only retries the latest edit and ignores an older acknowledgement', () => {
    const { edit, receive, sent } = openEditor();
    edit('B');
    edit('C');
    receive('load', 'B');
    vi.advanceTimersByTime(10000);
    expect(sent()).toEqual([xml('B'), xml('C'), xml('C')]);
  });

  it.each(['save', 'autosave'])('preserves a manual %s without sending it back', (event) => {
    const { edit, receive, sent } = openEditor();
    edit('B');
    receive(event, 'manual');
    vi.advanceTimersByTime(10000);
    expect(getDiagram()?.xml).toBe(xml('manual'));
    expect(sent()).toEqual([xml('B')]);
  });

  it('cancels an outstanding retry on close', () => {
    const { edit, sent, unmount } = openEditor();
    edit('B');
    unmount();
    vi.advanceTimersByTime(10000);
    expect(sent()).toEqual([xml('B')]);
  });

  it('accepts load acknowledgements when draw.io normalizes wrapper attributes without triggering a duplicate reload', () => {
    const { edit, sent } = openEditor();
    const iframe = screen.getByTitle<HTMLIFrameElement>('drawio-editor');
    const source = iframe.contentWindow;
    if (!source) throw new Error('Missing draw.io window');
    edit('B');
    const normalizedReply =
      '<mxfile host="embed.diagrams.net" modified="2026-12-14T00:00:00.000Z" version="24.0.0">' +
      '<diagram id="page-1" name="Page-1">' +
      '<mxGraphModel dx="1024" dy="768" grid="1">' +
      '<root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="node" value="B" vertex="1" parent="1"/></root>' +
      '</mxGraphModel></diagram></mxfile>';
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source,
          origin,
          data: JSON.stringify({ event: 'load', xml: normalizedReply }),
        }),
      );
    });
    vi.advanceTimersByTime(10000);
    expect(sent()).toEqual([xml('B')]);
  });
});
