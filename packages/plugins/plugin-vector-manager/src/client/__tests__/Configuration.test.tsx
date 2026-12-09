/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { App } from 'antd';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Configuration } from '../../shared/Configuration';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function fixture(saveFails = false) {
  const request = vi.fn(async ({ url }: { url: string; data?: Record<string, unknown> }) => {
    if (url === 'vectorManager:connection') {
      return {
        data: {
          data: {
            configured: true,
            apiUrl: 'http://vector:8686/health',
            metricsUrl: 'http://vector:9598/metrics',
            hasIngestToken: true,
            ingestSource: 'nocobase-env',
            ingestEndpoint: '/api/vectorManager:ingestLogs',
            revision: 3,
            source: 'nocobase-env',
            envVariables: ['VECTOR_API_URL', 'VECTOR_METRICS_URL', 'VECTOR_INGEST_TOKEN', 'VECTOR_RETENTION_DAYS'],
          },
        },
      };
    }
    if (url === 'vectorManager:config') {
      return {
        data: {
          data: {
            yaml: 'initial yaml',
            hash: 'base-hash',
            revision: 2,
            status: 'saved',
            updatedAt: '2026-12-04T00:00:00Z',
            updatedBy: '1',
            history: [
              {
                request_id: '00000000-0000-4000-8000-000000000010',
                revision: 1,
                actor: '1',
                operation: 'config.apply',
                hash: 'legacy-hash',
                status: 'applied',
                created_at: '2026-12-01T00:00:00Z',
              },
            ],
          },
        },
      };
    }
    if (url === 'vectorManager:saveConfig' && saveFails) {
      throw new Error('Revision conflict');
    }
    if (url === 'vectorManager:exportConfig') {
      return {
        data: {
          data: {
            filename: 'vector-r2.yaml',
            yaml: 'initial yaml',
            hash: 'base-hash',
            revision: 2,
            status: 'saved',
          },
        },
      };
    }
    return { data: { data: { valid: true, connected: true, vectorHealthy: true, metricsAvailable: true } } };
  });
  render(
    <App>
      <Configuration api={{ request }} />
    </App>,
  );
  return request;
}

describe('Configuration editor (direct Vector & offline YAML versioning)', () => {
  it('distinguishes Saved status from running Vector, validates syntax before saving, exports YAML, and preserves draft on conflict', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const request = fixture(true);
    const editor = await screen.findByLabelText('Vector YAML', { selector: 'textarea' });
    await waitFor(() => expect((editor as HTMLTextAreaElement).value).toBe('initial yaml'));
    await screen.findByText('Saved YAML does not auto-reload Vector');
    await screen.findByText('saved');
    await screen.findByText('applied');

    const saveBtn = screen.getByRole('button', { name: 'Save version' });
    expect(saveBtn.hasAttribute('disabled')).toBe(true);

    fireEvent.change(editor, { target: { value: 'edited yaml' } });
    fireEvent.click(screen.getByRole('button', { name: 'Validate YAML' }));
    await waitFor(() => expect(saveBtn.hasAttribute('disabled')).toBe(false));

    fireEvent.change(editor, { target: { value: 'edited again' } });
    expect(saveBtn.hasAttribute('disabled')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Validate YAML' }));
    await waitFor(() => expect(saveBtn.hasAttribute('disabled')).toBe(false));

    fireEvent.click(saveBtn);
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        url: 'vectorManager:saveConfig',
        method: 'post',
        data: {
          yaml: 'edited again',
          expectedRevision: 2,
          requestId: expect.stringMatching(/^[a-f\d-]{36}$/i),
        },
      }),
    );
    await screen.findByText('Save failed or revision conflict; reload before saving again');
    expect((editor as HTMLTextAreaElement).value).toBe('edited again');

    fireEvent.click(screen.getAllByRole('button', { name: 'Export YAML' })[0]);
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        url: 'vectorManager:exportConfig',
        method: 'get',
        params: undefined,
      }),
    );
    clickSpy.mockRestore();
  });

  it('tests direct Vector endpoints while keeping saved ingest tokens hidden and restores historical revisions as new versions', async () => {
    const request = fixture(false);
    const apiUrl = await screen.findByLabelText('Vector API URL');
    const metricsUrl = await screen.findByLabelText('Vector Metrics URL');
    await waitFor(() => expect((apiUrl as HTMLInputElement).value).toBe('http://vector:8686/health'));
    expect((metricsUrl as HTMLInputElement).value).toBe('http://vector:9598/metrics');

    const ingestInput = screen.getByLabelText('Ingest token', { selector: 'input' });
    expect((ingestInput as HTMLInputElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        url: 'vectorManager:testConnection',
        method: 'post',
        data: {
          apiUrl: 'http://vector:8686/health',
          metricsUrl: 'http://vector:9598/metrics',
        },
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Restore revision' }));
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        url: 'vectorManager:restoreConfig',
        method: 'post',
        data: {
          targetRequestId: '00000000-0000-4000-8000-000000000010',
          expectedRevision: 2,
          requestId: expect.stringMatching(/^[a-f\d-]{36}$/i),
        },
      }),
    );
  });

  it('compiles 1:1 Vector YAML live in Visual Builder mode when adding S3 archive and filter rules, and publishes to agent', async () => {
    const request = fixture(false);
    await screen.findByLabelText('Vector YAML', { selector: 'textarea' });

    fireEvent.click(screen.getByText('Visual Builder (1:1 Vector)'));
    await screen.findByText('1. Log sources (Vector sources)');

    fireEvent.click(screen.getByRole('button', { name: '+ Add filter rule' }));
    fireEvent.click(screen.getByRole('button', { name: '+ AWS S3 / MinIO' }));

    const bucketInput = await screen.findByLabelText('S3 Bucket');
    fireEvent.change(bucketInput, { target: { value: 'prod-s3-logs' } });

    const preview = screen.getByLabelText('Vector YAML', { selector: 'textarea' }) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(preview.value).toContain('type: aws_s3');
      expect(preview.value).toContain('bucket: prod-s3-logs');
      expect(preview.value).toContain('timeout_secs: 300');
      expect(preview.value).toContain('app_filter:');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Validate YAML' }));
    const publishBtn = screen.getByRole('button', { name: 'Save & publish to agent' });
    await waitFor(() => expect(publishBtn.hasAttribute('disabled')).toBe(false));

    fireEvent.click(publishBtn);
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        url: 'vectorManager:saveConfig',
        method: 'post',
        data: expect.objectContaining({
          configMode: 'builder',
          publish: true,
          expectedRevision: 2,
          yaml: expect.stringContaining('bucket: prod-s3-logs'),
        }),
      }),
    );
  });
});
