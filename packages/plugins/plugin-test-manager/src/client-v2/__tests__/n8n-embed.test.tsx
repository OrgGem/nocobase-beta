/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { act, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { TestManagerRuntimeProvider, type TestManagerApiLike } from '../../shared/runtime-context';
import type { TestCaseResultRecord, TestRunRecord } from '../../shared/types';
import { N8nExecutionEmbedCard, extractN8nExecutionRef } from '../../shared/ui/N8nExecutionEmbedCard';

describe('plugin-test-manager n8n readonly execution embed', () => {
  it('extracts n8n execution metadata from case artifacts, run environmentSnapshot, and ingestReceipts', () => {
    const fromCase = extractN8nExecutionRef(null, {
      id: 1,
      runId: 10,
      tenantId: 1,
      suiteId: 1,
      caseId: 1,
      caseCode: 'TC-1',
      caseTitle: 'Case 1',
      suiteKind: 'api',
      status: 'passed',
      durationMs: 25,
      artifacts: {
        n8nWorkflowId: 'wf-99',
        n8nWorkflowName: 'Runner Flow',
        n8nExecutionId: '77',
      },
    } as TestCaseResultRecord);
    expect(fromCase).toMatchObject({
      n8nWorkflowId: 'wf-99',
      n8nWorkflowName: 'Runner Flow',
      n8nExecutionId: '77',
    });

    const fromRunSnapshot = extractN8nExecutionRef(
      {
        id: 10,
        tenantId: 1,
        triggerSource: 'manual',
        stage: 'completed',
        verdict: 'passed',
        environmentSnapshot: {
          n8nExecution: {
            n8nInstanceId: 3,
            n8nWorkflowId: 'CntJvnbav0AsN4tU',
            n8nExecutionId: '12',
          },
        },
      } as TestRunRecord,
      null,
    );
    expect(fromRunSnapshot).toEqual({
      n8nInstanceId: 3,
      n8nWorkflowId: 'CntJvnbav0AsN4tU',
      n8nWorkflowName: null,
      n8nExecutionId: '12',
    });

    const fromReceipt = extractN8nExecutionRef(
      {
        id: 11,
        tenantId: 1,
        triggerSource: 'manual',
        stage: 'completed',
        verdict: 'passed',
        ingestReceipts: [
          {
            reportId: 'n8n-exec-55',
            groupId: 'default',
            attempt: 1,
            sequence: 1,
            payloadSha256: 'abc',
            caseCount: 1,
            groupFinished: true,
            receivedAt: '2026-12-08T00:00:00Z',
          },
        ],
      } as TestRunRecord,
      null,
    );
    expect(fromReceipt).toEqual({ n8nExecutionId: '55' });
  });

  it('fetches n8nExecutions:embedContext and posts serialized openExecutionPreview command on n8nReady', async () => {
    const embedCommand = {
      command: 'openExecutionPreview',
      workflow: { id: 'demo', name: 'NocoBase Test Runner', nodes: [], connections: {} },
      nodeExecutionSchema: {},
      executionStatus: 'success',
    };
    const mockApi: TestManagerApiLike = {
      async request({ url, params }) {
        expect(url).toBe('n8nExecutions:embedContext');
        expect(params).toMatchObject({ executionId: '3', workflowId: 'CntJvnbav0AsN4tU' });
        return {
          data: {
            data: {
              instanceId: 3,
              instanceName: 'n8n 2.50.8 Docker HA',
              demoUrl: 'http://localhost:5679/workflows/demo',
              previewOrigin: 'http://localhost:5679',
              externalUrl: 'http://localhost:5678/workflow/CntJvnbav0AsN4tU/executions/3',
              mode: 'execution',
              executionId: '3',
              workflowId: 'CntJvnbav0AsN4tU',
              workflowName: 'NocoBase Test Manager Runner (n8n 2.x)',
              status: 'success',
              embedCommand,
            },
          },
        };
      },
    };

    render(
      <TestManagerRuntimeProvider api={mockApi}>
        <N8nExecutionEmbedCard
          reference={{
            n8nWorkflowId: 'CntJvnbav0AsN4tU',
            n8nExecutionId: '3',
          }}
        />
      </TestManagerRuntimeProvider>,
    );

    const iframe = (await waitFor(() => screen.getByTitle('n8n Execution (Readonly)'))) as HTMLIFrameElement;
    expect(iframe.getAttribute('src')).toBe('http://localhost:5679/workflows/demo');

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

    expect(postMessageSpy).toHaveBeenCalledWith(JSON.stringify(embedCommand), 'http://localhost:5679');
  });
});
