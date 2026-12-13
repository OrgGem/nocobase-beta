// SPDX-License-Identifier: Apache-2.0

/**
 * Utilities for the Investigation Trace Drawer:
 * - Root-cause extraction across Job, Queue Item, and Robot Logs
 * - Markdown Bug Report generation
 * - RawMessage JSON parsing
 * - Accessible Clipboard copy with fallback
 */

import { formatDuration } from './odataFilters';

export type UiPathRecord = Record<string, unknown>;

export interface TraceTargetLike {
  kind: 'queueItem' | 'job' | 'log';
  id?: string | number;
  jobKey?: string;
  log?: UiPathRecord;
  label?: string;
}

export interface TraceDataLike {
  queueItem?: UiPathRecord;
  job?: UiPathRecord | null;
  log?: UiPathRecord;
  jobs?: Array<{ record: UiPathRecord; confidence: string; reason: string }>;
  queueItems?: Array<{ record: UiPathRecord; confidence: string; reason: string }>;
  logs?: UiPathRecord[];
  contextLogs?: UiPathRecord[];
  nearbyLogs?: UiPathRecord[];
  processingAttempts?: Array<{
    record: UiPathRecord;
    jobKey?: string;
    jobId?: number;
    window?: { start: string; end: string };
  }>;
  processingWindow?: { start: string; end: string; bufferSeconds?: number } | null;
  runtimeWindow?: { start: string; end: string } | null;
}

export interface RootCauseSummary {
  severity: 'error' | 'warning' | 'info';
  headline: string;
  detail?: string;
  lastErrorLog?: UiPathRecord;
  errorCount: number;
  warnCount: number;
}

function asString(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function asObject(value: unknown): UiPathRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as UiPathRecord) : null;
}

export function isErrorLevel(level: unknown): boolean {
  const text = String(level || '').toLowerCase();
  return text === 'error' || text === 'fatal';
}

export function isWarnOrHigher(level: unknown): boolean {
  const text = String(level || '').toLowerCase();
  return text === 'warn' || text === 'warning' || text === 'error' || text === 'fatal';
}

export function parseRawLogJson(log: UiPathRecord): UiPathRecord | null {
  const raw = log.RawMessage ?? log.rawMessage;
  if (!raw) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as UiPathRecord;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return asObject(parsed);
    } catch {
      return null;
    }
  }
  return null;
}

export function formatTargetLabel(target: TraceTargetLike, data?: TraceDataLike | null): string {
  if (target.label) return target.label;
  if (target.kind === 'job') {
    const job = data?.job;
    const name = asString(job?.ReleaseName);
    const id = job?.Id ?? target.id;
    const key = asString(job?.Key) || target.jobKey;
    if (name && id !== undefined) return `Job #${String(id)} (${name})`;
    if (id !== undefined) return `Job #${String(id)}`;
    return key ? `Job ${key.slice(0, 8)}` : 'Job';
  }
  if (target.kind === 'queueItem') {
    const item = data?.queueItem;
    const ref = asString(item?.Reference);
    const id = item?.Id ?? target.id;
    return ref ? `Queue ${ref} (#${String(id ?? '')})` : `Queue #${String(id ?? '')}`;
  }
  const log = target.log || data?.log || {};
  const level = asString(log.Level) || 'Log';
  const id = log.Id;
  return id !== undefined ? `${level} Log #${String(id)}` : `${level} Log`;
}

export function extractRootCauseSummary(
  data: TraceDataLike | null | undefined,
  target: TraceTargetLike,
): RootCauseSummary | null {
  if (!data) return null;

  const strictLogs = Array.isArray(data.logs) ? data.logs : [];
  const contextLogs = Array.isArray(data.contextLogs?.length ? data.contextLogs : data.nearbyLogs)
    ? ((data.contextLogs?.length ? data.contextLogs : data.nearbyLogs) as UiPathRecord[])
    : [];
  const allLogs = strictLogs.length ? strictLogs : contextLogs;

  const errorLogs = allLogs.filter((row) => isErrorLevel(row.Level));
  const warnLogs = allLogs.filter((row) => String(row.Level || '').toLowerCase() === 'warn');
  const lastErrorLog = errorLogs.length ? errorLogs[errorLogs.length - 1] : undefined;

  const qItem = data.queueItem;
  const qProcEx = asObject(qItem?.ProcessingException);
  const qExType = asString(qItem?.ProcessingExceptionType) || asString(qProcEx?.Type);
  const qReason = asString(qProcEx?.Reason) || asString(qProcEx?.Details);
  const qStatus = asString(qItem?.Status);

  const job = data.job || data.jobs?.[0]?.record;
  const jobState = asString(job?.State);
  const jobInfo = asString(job?.Info);

  // Priority 1: Failed/Abandoned Queue Item with ProcessingException
  if (qItem && (qStatus === 'Failed' || qStatus === 'Abandoned' || qReason || qExType)) {
    const retry = typeof qItem.RetryNumber === 'number' ? ` · Retry ${qItem.RetryNumber}` : '';
    const headline = `${qStatus || 'Queue Item'}${qExType ? ` (${qExType}${retry})` : retry}`;
    const detail = qReason || (lastErrorLog ? asString(lastErrorLog.Message) : undefined);
    return {
      severity: qStatus === 'Failed' || qExType === 'ApplicationException' ? 'error' : 'warning',
      headline,
      detail,
      lastErrorLog,
      errorCount: errorLogs.length,
      warnCount: warnLogs.length,
    };
  }

  // Priority 2: Faulted/Stopped Job
  if (job && (jobState === 'Faulted' || jobState === 'Stopped')) {
    const duration = formatDuration(asString(job.StartTime), asString(job.EndTime), false);
    const headline = `Job ${jobState}${asString(job.ReleaseName) ? ` · ${asString(job.ReleaseName)}` : ''}${
      duration !== '-' ? ` · ${duration}` : ''
    }`;
    const detail = jobInfo || (lastErrorLog ? asString(lastErrorLog.Message) : undefined);
    return {
      severity: jobState === 'Faulted' ? 'error' : 'warning',
      headline,
      detail,
      lastErrorLog,
      errorCount: errorLogs.length,
      warnCount: warnLogs.length,
    };
  }

  // Priority 3: Target log itself is Error/Fatal or execution logs contain errors
  const focusLog = target.kind === 'log' ? target.log : undefined;
  if (focusLog && isErrorLevel(focusLog.Level)) {
    return {
      severity: 'error',
      headline: `${asString(focusLog.Level) || 'Error'} Log${
        asString(focusLog.ProcessName) ? ` · ${asString(focusLog.ProcessName)}` : ''
      }`,
      detail: asString(focusLog.Message),
      lastErrorLog: focusLog,
      errorCount: Math.max(1, errorLogs.length),
      warnCount: warnLogs.length,
    };
  }

  if (lastErrorLog) {
    return {
      severity: 'error',
      headline: `${errorLogs.length} error log(s) detected in execution window`,
      detail: asString(lastErrorLog.Message),
      lastErrorLog,
      errorCount: errorLogs.length,
      warnCount: warnLogs.length,
    };
  }

  if (warnLogs.length > 0) {
    return {
      severity: 'warning',
      headline: `${warnLogs.length} warning log(s) detected in execution window`,
      detail: asString(warnLogs[warnLogs.length - 1]?.Message),
      errorCount: 0,
      warnCount: warnLogs.length,
    };
  }

  return null;
}

export function buildBugReportMarkdown(input: {
  target: TraceTargetLike;
  data: TraceDataLike;
  folderPath?: string | null;
  rootCause: RootCauseSummary | null;
}): string {
  const { target, data, folderPath, rootCause } = input;
  const lines: string[] = [];
  const label = formatTargetLabel(target, data);
  const window = data.processingWindow || data.runtimeWindow;
  const job = data.job || data.jobs?.[0]?.record;
  const qItem = data.queueItem || data.queueItems?.[0]?.record;

  lines.push(`## UiPath Incident Trace: ${label}`);
  if (folderPath) lines.push(`- **Folder:** ${folderPath}`);
  if (window) lines.push(`- **Execution Window:** ${window.start} -> ${window.end}`);

  if (rootCause) {
    lines.push(`- **Root Cause:** ${rootCause.headline}`);
    if (rootCause.detail) lines.push(`  > ${rootCause.detail.replace(/\r?\n/g, '\n  > ')}`);
  }

  if (job) {
    lines.push('');
    lines.push('### Job');
    if (job.Id !== undefined) lines.push(`- **ID:** ${String(job.Id)}`);
    if (job.Key) lines.push(`- **Key:** \`${String(job.Key)}\``);
    if (job.ReleaseName) lines.push(`- **Process:** ${String(job.ReleaseName)}`);
    if (job.State) lines.push(`- **State:** ${String(job.State)}`);
    if (job.HostMachineName) lines.push(`- **Machine:** ${String(job.HostMachineName)}`);
    if (job.Info) lines.push(`- **Info:** ${String(job.Info)}`);
  }

  if (qItem) {
    const procEx = asObject(qItem.ProcessingException);
    lines.push('');
    lines.push('### Queue Item');
    if (qItem.Id !== undefined) lines.push(`- **ID:** ${String(qItem.Id)}`);
    if (qItem.Reference) lines.push(`- **Reference:** \`${String(qItem.Reference)}\``);
    if (qItem.Status) lines.push(`- **Status:** ${String(qItem.Status)}`);
    if (qItem.RetryNumber !== undefined) lines.push(`- **Retry:** ${String(qItem.RetryNumber)}`);
    if (qItem.ProcessingExceptionType) lines.push(`- **Exception Type:** ${String(qItem.ProcessingExceptionType)}`);
    if (procEx?.Reason) lines.push(`- **Exception Reason:** ${String(procEx.Reason)}`);
  }

  const allLogs = [
    ...(Array.isArray(data.logs) ? data.logs : []),
    ...(Array.isArray(data.contextLogs) ? data.contextLogs : []),
  ];
  const errLogs = allLogs.filter((row) => isErrorLevel(row.Level)).slice(-5);
  if (errLogs.length) {
    lines.push('');
    lines.push('### Recent Error / Fatal Logs');
    for (const row of errLogs) {
      lines.push(
        `- \`[${String(row.TimeStamp || '-')}]\` **${String(row.Level || 'Error')}**: ${String(row.Message || '-')}`,
      );
    }
  } else if (target.kind === 'log' && target.log) {
    lines.push('');
    lines.push('### Selected Log');
    lines.push(
      `- \`[${String(target.log.TimeStamp || '-')}]\` **${String(target.log.Level || 'Log')}**: ${String(
        target.log.Message || '-',
      )}`,
    );
  }

  return lines.join('\n');
}

function legacyCopyText(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return legacyCopyText(text);
    }
  }
  return legacyCopyText(text);
}

/**
 * Normalize dynamic tokens (UUIDs, ISO timestamps, numeric IDs) out of error messages so
 * repeated failures across different items/jobs collapse into a single signature group.
 */
export function normalizeErrorSignature(text: string): string {
  return text
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\d{4}-\d{2}-\d{2}[t\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?z?/gi, '<ts>')
    .replace(/#\d+/g, '#<n>')
    .replace(/\b\d{4,}\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface WebhookEventSummary {
  isFailure: boolean;
  category: 'job' | 'queue' | 'other';
  target: string;
  summary: string;
  traceTarget: TraceTargetLike | null;
}

export function extractWebhookSummary(event: UiPathRecord): WebhookEventSummary {
  const eventType = asString(event.eventType) || 'unknown';
  const payload = asObject(event.payload) || {};
  const isFailure = /(fault|fail|abandon|stop|error|unresponsive|disconnect)/i.test(eventType);

  const job = asObject(payload.Job) || asObject(payload.job);
  if (job) {
    const release = asObject(job.Release);
    const id = typeof job.Id === 'number' || typeof job.Id === 'string' ? job.Id : undefined;
    const key = asString(job.Key) || undefined;
    const target =
      asString(job.ReleaseName) || asString(release?.Name) || key || (id !== undefined ? `Job #${id}` : eventType);
    const summary = asString(job.Info) || asString(job.State) || eventType;
    return {
      isFailure,
      category: 'job',
      target,
      summary,
      traceTarget: id !== undefined || key ? { kind: 'job', id, jobKey: key } : null,
    };
  }

  const qItem = asObject(payload.QueueItem) || asObject(payload.queueItem);
  if (qItem) {
    const procEx = asObject(qItem.ProcessingException);
    const id = typeof qItem.Id === 'number' || typeof qItem.Id === 'string' ? qItem.Id : undefined;
    const target = asString(qItem.Reference) || (id !== undefined ? `Queue #${id}` : eventType);
    const summary =
      asString(procEx?.Reason) || asString(qItem.ProcessingExceptionType) || asString(qItem.Status) || eventType;
    return {
      isFailure,
      category: 'queue',
      target,
      summary,
      traceTarget: id !== undefined ? { kind: 'queueItem', id } : null,
    };
  }

  const category = eventType.toLowerCase().startsWith('job')
    ? 'job'
    : eventType.toLowerCase().startsWith('queue')
      ? 'queue'
      : 'other';

  return {
    isFailure,
    category,
    target: asString(event.eventId) || eventType,
    summary: asString(payload.Message) || asString(payload.Info) || eventType,
    traceTarget: null,
  };
}
