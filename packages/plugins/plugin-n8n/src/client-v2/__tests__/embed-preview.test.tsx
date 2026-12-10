// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { act, render, screen } from '@testing-library/react';
import * as client from '@nocobase/client-v2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildN8nOpenDiffCommand,
  buildN8nOpenExecutionPreviewCommand,
  buildN8nOpenWorkflowCommand,
  buildN8nTestRunnerWorkflowTemplate,
  extractWorkflowWebhooks,
  normalizeN8nPreviewDemoUrl,
  normalizeN8nPreviewDiffUrl,
  sanitizeN8nWorkflowWritePayload,
} from '../../shared/embed-preview';
import { N8nEmbeddedPreview } from '../components/N8nEmbeddedPreview';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('n8n 2.x embedded readonly preview builders & iframe postMessage bridge', () => {
  it('normalizes preview URLs into /workflows/demo and origin', () => {
    expect(normalizeN8nPreviewDemoUrl('http://localhost:5679')).toEqual({
      demoUrl: 'http://localhost:5679/workflows/demo',
      origin: 'http://localhost:5679',
    });
    expect(normalizeN8nPreviewDemoUrl('https://preview.example.com/workflows/demo/')).toEqual({
      demoUrl: 'https://preview.example.com/workflows/demo',
      origin: 'https://preview.example.com',
    });
    expect(normalizeN8nPreviewDemoUrl('')).toBeNull();
    expect(normalizeN8nPreviewDemoUrl('javascript:alert(1)')).toBeNull();
  });

  it('builds openExecutionPreview payload with inferred node schemas and execution statuses', () => {
    const template = buildN8nTestRunnerWorkflowTemplate();
    const cmd = buildN8nOpenExecutionPreviewCommand({
      id: '42',
      status: 'success',
      workflowData: template,
      data: {
        resultData: {
          lastNodeExecuted: 'Report Results to NocoBase',
          runData: {
            'Receive Test Manifest': [
              {
                executionTime: 4,
                executionStatus: 'success',
                data: {
                  main: [[{ json: { runId: 73, ok: true, tags: ['smoke'] } }]],
                },
              },
            ],
            'Probe Target System': [
              {
                executionTime: 18,
                executionStatus: 'error',
                error: { message: 'HTTP 502 Bad Gateway', description: 'Upstream failed' },
              },
            ],
          },
        },
      },
    });

    expect(cmd).not.toBeNull();
    expect(cmd?.command).toBe('openExecutionPreview');
    expect(cmd?.executionStatus).toBe('success');
    expect(cmd?.lastNodeExecuted).toBe('Report Results to NocoBase');
    expect(cmd?.nodeExecutionSchema['Receive Test Manifest']).toMatchObject({
      executionTime: 4,
      executionStatus: 'success',
      outputSchema: {
        itemCount: 1,
        fields: [
          { name: 'runId', type: 'number' },
          { name: 'ok', type: 'boolean' },
          { name: 'tags', type: 'array' },
        ],
      },
    });
    expect(cmd?.nodeExecutionSchema['Probe Target System']).toMatchObject({
      executionTime: 18,
      executionStatus: 'error',
      error: { message: 'HTTP 502 Bad Gateway', description: 'Upstream failed' },
    });
  });

  it('Completes n8nReady -> postMessage(JSON.stringify(command)) handshake with strict origin filtering', () => {
    const app = client.createMockClient();
    vi.spyOn(client, 'useApp').mockReturnValue(app);

    const command = buildN8nOpenWorkflowCommand({
      id: 'wf-1',
      name: 'Demo Runner',
      nodes: [{ id: '1', name: 'Start', type: 'n8n-nodes-base.webhook', position: [100, 100] }],
      connections: {},
    });

    render(
      <N8nEmbeddedPreview
        previewUrl="http://localhost:5679"
        command={command}
        externalUrl="http://localhost:5678/workflow/wf-1"
        title="Test n8n Embed"
      />,
    );

    const iframe = screen.getByTitle('Test n8n Embed') as HTMLIFrameElement;
    expect(iframe.getAttribute('src')).toBe('http://localhost:5679/workflows/demo');

    const postMessageSpy = vi.fn();
    Object.defineProperty(iframe, 'contentWindow', {
      value: { postMessage: postMessageSpy },
      configurable: true,
    });

    // Wrong origin should be ignored
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'http://untrusted.example.com',
          source: iframe.contentWindow,
          data: JSON.stringify({ command: 'n8nReady', version: '2.50.8' }),
        }),
      );
    });
    expect(postMessageSpy).not.toHaveBeenCalled();

    // Matching origin triggers openWorkflow JSON string payload
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'http://localhost:5679',
          source: iframe.contentWindow,
          data: JSON.stringify({ command: 'n8nReady', version: '2.50.8' }),
        }),
      );
    });
    expect(postMessageSpy).toHaveBeenCalledTimes(1);
    expect(postMessageSpy).toHaveBeenCalledWith(JSON.stringify(command), 'http://localhost:5679');
  });

  it('normalizes diff URLs, builds openDiff commands, extracts webhooks, and sanitizes workflow JSON', () => {
    expect(normalizeN8nPreviewDiffUrl('http://localhost:5679')).toEqual({
      diffUrl: 'http://localhost:5679/workflows/demo/diff',
      origin: 'http://localhost:5679',
    });
    expect(normalizeN8nPreviewDiffUrl('http://localhost:5679/workflows/demo/diff/')).toEqual({
      diffUrl: 'http://localhost:5679/workflows/demo/diff',
      origin: 'http://localhost:5679',
    });

    const wfV1 = { id: 'w1', name: 'Sample', nodes: [], connections: {} };
    const wfV2 = {
      id: 'w1',
      name: 'Sample',
      nodes: [
        {
          id: 'n1',
          name: 'Incoming Hook',
          type: 'n8n-nodes-base.webhook',
          parameters: { httpMethod: 'post', path: '/ci/trigger' },
        },
      ],
      connections: {},
    };
    const diffCmd = buildN8nOpenDiffCommand(wfV1, wfV2, true);
    expect(diffCmd).toMatchObject({
      command: 'openDiff',
      tidyUp: true,
    });
    expect(extractWorkflowWebhooks(wfV2)).toEqual([
      { nodeId: 'n1', nodeName: 'Incoming Hook', httpMethod: 'POST', path: 'ci/trigger' },
    ]);

    const cleanPayload = sanitizeN8nWorkflowWritePayload(
      {
        id: 'readonly-id',
        active: true,
        nodes: wfV2.nodes,
        connections: wfV2.connections,
        settings: { executionOrder: 'v1', unknownField: 'strip-me' },
        tags: [{ id: 't1', name: 'qa' }],
      },
      'Renamed Import',
    );
    expect(cleanPayload).toEqual({
      name: 'Renamed Import',
      nodes: wfV2.nodes,
      connections: wfV2.connections,
      settings: { executionOrder: 'v1' },
    });
    expect('id' in cleanPayload).toBe(false);
    expect('active' in cleanPayload).toBe(false);
  });

  it('renders /workflows/demo/diff and sends openDiff when mode="diff"', () => {
    const app = client.createMockClient();
    vi.spyOn(client, 'useApp').mockReturnValue(app);

    const diffCmd = buildN8nOpenDiffCommand(
      { id: 'w1', name: 'Old', nodes: [], connections: {} },
      { id: 'w1', name: 'New', nodes: [{ id: '1', name: 'Start', type: 'n8n-nodes-base.webhook' }], connections: {} },
    );

    render(
      <N8nEmbeddedPreview previewUrl="http://localhost:5679" mode="diff" command={diffCmd} title="Test n8n Diff" />,
    );

    const iframe = screen.getByTitle('Test n8n Diff') as HTMLIFrameElement;
    expect(iframe.getAttribute('src')).toBe('http://localhost:5679/workflows/demo/diff');

    const postMessageSpy = vi.fn();
    Object.defineProperty(iframe, 'contentWindow', {
      value: { postMessage: postMessageSpy },
      configurable: true,
    });

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'http://localhost:5679',
          source: iframe.contentWindow,
          data: JSON.stringify({ command: 'n8nReady', version: '2.50.8' }),
        }),
      );
    });
    expect(postMessageSpy).toHaveBeenCalledWith(JSON.stringify(diffCmd), 'http://localhost:5679');
  });
});
