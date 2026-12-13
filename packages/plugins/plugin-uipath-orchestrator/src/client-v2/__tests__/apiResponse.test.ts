// SPDX-License-Identifier: Apache-2.0

import { getActionResponseBody, getListRows } from '../utils/apiResponse';
import { selectInitialFolder } from '../utils/folderSelection';
import { formatDuration, guidEqualsFilter, inFilter, isUuid } from '../utils/odataFilters';
import { formatAssetValue } from '../components/AssetManager';
import { buildUnifiedIssues, groupSimilarIssues } from '../components/OverviewDashboard';
import { computePresetDateRange } from '../context/InstanceContext';
import {
  buildBugReportMarkdown,
  extractRootCauseSummary,
  extractWebhookSummary,
  formatTargetLabel,
  normalizeErrorSignature,
  parseRawLogJson,
} from '../utils/traceUtils';
import { namespace } from '../locale';

describe('UiPath API response helpers', () => {
  it('unwraps NocoBase action envelopes from api.request responses', () => {
    const response = {
      data: {
        data: {
          status: 'healthy',
          latencyMs: 123,
        },
      },
    };

    expect(getActionResponseBody(response)).toEqual({ status: 'healthy', latencyMs: 123 });
  });

  it('reads rows from nested custom action list envelopes', () => {
    const response = {
      data: {
        data: {
          data: [{ Id: 1 }, { Id: 2 }],
          count: 2,
        },
      },
    };

    expect(getListRows(response)).toEqual([{ Id: 1 }, { Id: 2 }]);
  });
});

describe('UiPath initial folder selection', () => {
  const folders = [
    { folderId: 10, folderKey: 'first', fullyQualifiedName: 'Shared/First' },
    { folderId: 20, folderKey: 'default', fullyQualifiedName: 'Shared/Default' },
  ];

  it('uses the configured default folder when it exists', () => {
    expect(selectInitialFolder({ id: 1, defaultFolderKey: 'default' }, folders)?.folderId).toBe(20);
  });

  it('falls back to the first folder when no valid default is configured', () => {
    expect(selectInitialFolder({ id: 1, defaultFolderId: 999 }, folders)?.folderId).toBe(10);
  });
});

describe('UiPath client-v2 filters, asset formatting, and i18n namespace', () => {
  it('formats Edm.Guid filters without quotes for UUIDs and quoted otherwise', () => {
    const uuid = 'cf8a72ed-3587-447e-bbe5-86569a888497';
    expect(isUuid(uuid)).toBe(true);
    expect(guidEqualsFilter('Key', uuid)).toBe(`Key eq ${uuid}`);
    expect(guidEqualsFilter('Key', 'abc')).toBe("Key eq 'abc'");
    expect(guidEqualsFilter('Key', '')).toBeUndefined();
  });

  it('formats asset values strictly by ValueType without leaking sibling defaults', () => {
    expect(formatAssetValue('', { ValueType: 'Text', StringValue: '', IntValue: 0, BoolValue: false })).toBe('-');
    expect(formatAssetValue('hello', { ValueType: 'Text', StringValue: 'hello', IntValue: 0, BoolValue: false })).toBe(
      'hello',
    );
    expect(formatAssetValue('0', { ValueType: 'Integer', StringValue: '', IntValue: 0, BoolValue: false })).toBe('0');
    expect(formatAssetValue('false', { ValueType: 'Bool', StringValue: '', IntValue: 0, BoolValue: false })).toBe(
      'false',
    );
    expect(formatAssetValue('secret', { ValueType: 'Credential', StringValue: 'secret' })).toBe('********');
    expect(formatAssetValue('secret', { ValueType: 'WindowsCredential', StringValue: 'secret' })).toBe('********');
  });

  it('uses the unscoped plugin package name as the i18n namespace', () => {
    expect(namespace).toBe('plugin-uipath-orchestrator');
  });

  it('builds OR filters via inFilter and formats durations cleanly', () => {
    expect(inFilter('State', ['Faulted', 'Stopped'])).toBe("(State eq 'Faulted') or (State eq 'Stopped')");
    expect(inFilter('State', ['Running'])).toBe("State eq 'Running'");
    expect(inFilter('State', [])).toBeUndefined();

    expect(formatDuration('2026-01-01T10:00:00.000Z', '2026-01-01T10:00:45.000Z')).toBe('45s');
    expect(formatDuration('2026-01-01T10:00:00.000Z', '2026-01-01T10:04:12.000Z')).toBe('4m 12s');
    expect(formatDuration('2026-01-01T10:00:00.000Z', '2026-01-01T12:05:00.000Z')).toBe('2h 5m');
    expect(formatDuration(undefined, undefined)).toBe('-');
  });

  it('computes sliding preset date ranges and merges unified 3-source issues sorted newest-first', () => {
    const now = Date.parse('2026-01-02T12:00:00.000Z');
    const range1h = computePresetDateRange('1h', now);
    expect(range1h).toHaveLength(2);
    expect((range1h?.[0] as Date).toISOString()).toBe('2026-01-02T11:00:00.000Z');
    expect((range1h?.[1] as Date).toISOString()).toBe('2026-01-02T12:00:00.000Z');
    expect(computePresetDateRange('all', now)).toBeNull();

    const merged = buildUnifiedIssues({
      jobs: [
        {
          Id: 1,
          Key: 'job-k',
          State: 'Faulted',
          ReleaseName: 'ProcA',
          Info: 'Job failed',
          EndTime: '2026-01-02T10:00:00.000Z',
        },
      ],
      queueItems: [
        {
          Id: 2,
          Status: 'Failed',
          QueueDefinitionId: 9,
          Reference: 'INV-99',
          ProcessingExceptionType: 'ApplicationException',
          ProcessingException: { Reason: 'Selector timeout' },
          EndProcessing: '2026-01-02T11:30:00.000Z',
        },
      ],
      logs: [{ Id: 3, Level: 'Fatal', ProcessName: 'ProcB', Message: 'Crash', TimeStamp: '2026-01-02T11:00:00.000Z' }],
      queueNames: new Map([[9, 'Invoices']]),
    });

    expect(merged.map((r) => r.source)).toEqual(['queue', 'log', 'job']);
    expect(merged[0]).toMatchObject({
      badgeLabel: 'Queue AppEx',
      target: 'Invoices · INV-99',
      summary: 'Selector timeout',
      traceTarget: { kind: 'queueItem', id: 2 },
    });
    expect(merged[1].badgeLabel).toBe('Log Fatal');
    expect(merged[2].badgeLabel).toBe('Job Faulted');
  });

  it('extracts root-cause summary, parses RawMessage JSON, and builds Markdown bug reports', () => {
    const rawLog = {
      Id: 501,
      Level: 'Error',
      TimeStamp: '2026-01-02T10:14:22.000Z',
      ProcessName: 'InvoiceBot',
      Message: 'Click Submit timed out',
      RawMessage: JSON.stringify({ message: 'Click Submit timed out', machineName: 'BOT-01', transactionID: 'tx-1' }),
    };
    expect(parseRawLogJson(rawLog)).toMatchObject({ machineName: 'BOT-01', transactionID: 'tx-1' });
    expect(parseRawLogJson({ RawMessage: 'not-json' })).toBeNull();

    const traceData = {
      job: {
        Id: 412,
        Key: 'job-key-412',
        ReleaseName: 'InvoiceBot',
        State: 'Faulted',
        HostMachineName: 'BOT-01',
        Info: 'ERP unreachable',
      },
      queueItem: {
        Id: 901,
        Reference: 'INV-0092',
        Status: 'Failed',
        RetryNumber: 2,
        ProcessingExceptionType: 'ApplicationException',
        ProcessingException: { Reason: 'Timeout waiting for ERP selector' },
      },
      logs: [{ Id: 500, Level: 'Info', TimeStamp: '2026-01-02T10:14:19.000Z', Message: 'Opening invoice' }, rawLog],
      processingWindow: { start: '2026-01-02T10:14:00.000Z', end: '2026-01-02T10:15:00.000Z' },
    };

    const target = { kind: 'queueItem' as const, id: 901 };
    expect(formatTargetLabel(target, traceData)).toBe('Queue INV-0092 (#901)');

    const rootCause = extractRootCauseSummary(traceData, target);
    expect(rootCause).toMatchObject({
      severity: 'error',
      headline: 'Failed (ApplicationException · Retry 2)',
      detail: 'Timeout waiting for ERP selector',
      errorCount: 1,
      warnCount: 0,
    });

    const md = buildBugReportMarkdown({
      target,
      data: traceData,
      folderPath: 'Shared/Finance',
      rootCause,
    });
    expect(md).toContain('## UiPath Incident Trace: Queue INV-0092 (#901)');
    expect(md).toContain('Shared/Finance');
    expect(md).toContain('job-key-412');
    expect(md).toContain('Timeout waiting for ERP selector');
    expect(md).toContain('Click Submit timed out');
  });

  it('normalizes dynamic tokens, groups similar repeated errors, and summarizes webhook payloads', () => {
    expect(normalizeErrorSignature('Timeout on item #10492 at 2026-12-13T10:01:00Z (id 998877)')).toBe(
      normalizeErrorSignature('Timeout on item #10493 at 2026-12-13T10:02:00Z (id 112233)'),
    );

    const issues = buildUnifiedIssues({
      jobs: [],
      queueItems: [
        {
          Id: 1,
          Status: 'Failed',
          QueueDefinitionId: 9,
          Reference: 'INV-1001',
          ProcessingExceptionType: 'ApplicationException',
          ProcessingException: { Reason: 'ERP timeout for invoice #1001 at 2026-12-13T10:01:00Z' },
          EndProcessing: '2026-12-13T10:01:00.000Z',
        },
        {
          Id: 2,
          Status: 'Failed',
          QueueDefinitionId: 9,
          Reference: 'INV-1002',
          ProcessingExceptionType: 'ApplicationException',
          ProcessingException: { Reason: 'ERP timeout for invoice #1002 at 2026-12-13T10:02:00Z' },
          EndProcessing: '2026-12-13T10:02:00.000Z',
        },
        {
          Id: 3,
          Status: 'Failed',
          QueueDefinitionId: 9,
          Reference: 'INV-1003',
          ProcessingExceptionType: 'BusinessException',
          ProcessingException: { Reason: 'Invalid tax code' },
          EndProcessing: '2026-12-13T10:00:00.000Z',
        },
      ],
      logs: [],
      queueNames: new Map([[9, 'Invoices']]),
    });

    const grouped = groupSimilarIssues(issues);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].occurrences).toBe(2);
    expect(grouped[0].items.map((item) => item.target)).toEqual(['Invoices · INV-1002', 'Invoices · INV-1001']);
    expect(grouped[1].occurrences).toBe(1);

    const jobWh = extractWebhookSummary({
      eventType: 'job.faulted',
      payload: { Job: { Id: 77, Key: 'job-77', ReleaseName: 'InvoiceBot', Info: 'Crash' } },
    });
    expect(jobWh).toMatchObject({
      isFailure: true,
      category: 'job',
      target: 'InvoiceBot',
      summary: 'Crash',
      traceTarget: { kind: 'job', id: 77, jobKey: 'job-77' },
    });

    const queueWh = extractWebhookSummary({
      eventType: 'queueItem.transactionFailed',
      payload: { QueueItem: { Id: 88, Reference: 'INV-88', ProcessingException: { Reason: 'Bad VAT' } } },
    });
    expect(queueWh).toMatchObject({
      isFailure: true,
      category: 'queue',
      target: 'INV-88',
      summary: 'Bad VAT',
      traceTarget: { kind: 'queueItem', id: 88 },
    });
  });
});
