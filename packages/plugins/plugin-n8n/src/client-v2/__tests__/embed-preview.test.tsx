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
import { WorkflowCanvas } from '../components/WorkflowCanvas';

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

  it('renders WorkflowCanvas SVG connector links with non-zero viewport bounds across main, AI sub-nodes, and activeVersion fallbacks', () => {
    const app = client.createMockClient();
    vi.spyOn(client, 'useApp').mockReturnValue(app);

    const workflow = {
      id: 'wf-ai',
      name: 'AI Agent Pipeline',
      nodes: [
        { id: 'n1', name: 'Webhook Trigger', type: 'n8n-nodes-base.webhook', position: [-120, 200] },
        { id: 'n2', name: 'AI Agent', type: '@n8n/n8n-nodes-langchain.agent', position: [180, 200] },
        { id: 'n3', name: 'OpenAI Model', type: '@n8n/n8n-nodes-langchain.lmChatOpenAi', position: [180, 360] },
        { id: 'n4', name: 'Notify HTTP', type: 'n8n-nodes-base.httpRequest', position: [480, 200] },
      ],
      connections: {
        'Webhook Trigger': {
          main: [[{ node: 'AI Agent', type: 'main', index: 0 }]],
        },
        'AI Agent': {
          main: [[{ node: 'Notify HTTP', type: 'main', index: 0 }]],
        },
        'OpenAI Model': {
          ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
        },
      },
      // Simulate activeVersion present with empty connections object to verify fallback to top-level connections
      activeVersion: {
        nodes: [
          { id: 'n1', name: 'Webhook Trigger', type: 'n8n-nodes-base.webhook', position: [-120, 200] },
          { id: 'n2', name: 'AI Agent', type: '@n8n/n8n-nodes-langchain.agent', position: [180, 200] },
          { id: 'n3', name: 'OpenAI Model', type: '@n8n/n8n-nodes-langchain.lmChatOpenAi', position: [180, 360] },
          { id: 'n4', name: 'Notify HTTP', type: 'n8n-nodes-base.httpRequest', position: [480, 200] },
        ],
        connections: {},
      },
    };

    const { unmount } = render(
      <div>
        <WorkflowCanvas workflow={workflow} />
        <WorkflowCanvas workflow={workflow} />
      </div>,
    );

    const svgs = screen.getAllByTestId('n8n-workflow-canvas-edges');
    expect(svgs).toHaveLength(2);

    const firstSvg = svgs[0];
    expect(Number(firstSvg.getAttribute('width'))).toBeGreaterThan(400);
    expect(Number(firstSvg.getAttribute('height'))).toBeGreaterThan(300);
    expect(firstSvg.getAttribute('viewBox')).toBeTruthy();

    const paths = firstSvg.querySelectorAll('path');
    // 2 main edges + 1 ai_languageModel dashed edge = 3 connector paths
    expect(paths).toHaveLength(3);
    const dashedPaths = Array.from(paths).filter((p) => p.getAttribute('stroke-dasharray') === '5,4');
    expect(dashedPaths).toHaveLength(1);

    // Marker IDs must be unique across multiple mounted canvases so hidden tabs/drawers never shadow arrowheads
    const markerIds0 = Array.from(svgs[0].querySelectorAll('marker')).map((m) => m.id);
    const markerIds1 = Array.from(svgs[1].querySelectorAll('marker')).map((m) => m.id);
    expect(markerIds0[0]).not.toBe(markerIds1[0]);

    const openCmd = buildN8nOpenWorkflowCommand(workflow);
    expect(Object.keys(openCmd?.workflow.connections || {})).toEqual(['Webhook Trigger', 'AI Agent', 'OpenAI Model']);

    unmount();
  });
});

describe('generated n8n smoke callback', () => {
  const smokeCase = { caseCode: 'app.info', suiteKind: 'api', endpointPath: '/api/app:getInfo', httpMethod: 'GET' };

  function evaluate(cases: (typeof smokeCase)[], probe: Record<string, unknown>) {
    const template = buildN8nTestRunnerWorkflowTemplate();
    const nodes = template.nodes as Array<{ name: string; parameters: { jsCode: string } }>;
    const code = nodes.find((node) => node.name === 'Evaluate Test Cases')?.parameters.jsCode;
    if (!code) throw new Error('Missing n8n evaluator');
    const manifest = {
      runId: 42,
      groupId: 'webhook:smoke',
      attempt: 2,
      scopedCallbackToken: 'scoped-token',
      callbackUrl: 'http://qa/api/testManager:ingestResults',
      cases,
    };
    const run = new Function('$', '$input', '$workflow', '$execution', code);
    const [result] = run(
      () => ({ first: () => ({ json: { body: { manifest } } }) }),
      { first: () => ({ json: probe }) },
      { id: '31', name: 'Smoke' },
      { id: '105' },
    );
    return result.json;
  }

  it('sends the v2 envelope and credits only the API it actually called', () => {
    const report = evaluate(
      [
        smokeCase,
        { ...smokeCase, caseCode: 'orders.list', endpointPath: '/api/orders' },
        { ...smokeCase, caseCode: 'app.update', httpMethod: 'POST' },
        { ...smokeCase, caseCode: 'app.ui', suiteKind: 'e2e_ui' },
      ],
      { statusCode: 200, body: { data: { version: '2.0.0' } } },
    );
    expect(report).toMatchObject({
      callbackToken: 'scoped-token',
      ingestUrl: 'http://qa/api/testManager:ingestResults',
      payload: {
        runId: 42,
        groupId: 'webhook:smoke',
        attempt: 2,
        reportId: 'n8n-exec-105',
        sequence: 1,
        groupFinished: true,
        format: 'native',
        cases: [
          { caseCode: 'app.info', status: 'passed', actualOutput: { status: 200, version: '2.0.0' } },
          { caseCode: 'orders.list', status: 'failed' },
          { caseCode: 'app.update', status: 'failed' },
          { caseCode: 'app.ui', status: 'failed' },
        ],
      },
    });
    expect(report.payload.cases[1]).not.toHaveProperty('actualOutput');
  });

  it('does not invent successful cases or responses for missing input', () => {
    const empty = evaluate([], { statusCode: 200 });
    expect(empty.payload.cases).toHaveLength(0);
    expect(empty.payload.runnerError).toBeTruthy();
    expect(evaluate([smokeCase], {}).payload.cases[0].status).toBe('failed');
    expect(evaluate([smokeCase], { statusCode: 200 }).payload.cases[0].status).toBe('failed');
    expect(evaluate([smokeCase], { statusCode: 404 }).payload.cases[0].status).toBe('failed');
  });
});
