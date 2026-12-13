/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { logFields, traceLogFields } from '../../shared/traceLogFields';
import type { FolderContext } from './types';
import {
  buildDateRangeFilter,
  buildGuidEqualsFilter,
  combineODataFilters,
  uniqueStrings,
  queueLookupFilter,
} from '../utils/odata';

type UiPathRecord = Record<string, unknown>;

type UiPathClientLike = {
  get(endpoint: string, options?: Record<string, unknown>): Promise<unknown>;
};

type LoggerLike = {
  warn?: (message: string) => void;
  debug?: (message: string) => void;
};

export type CorrelationConfidence = 'high' | 'medium' | 'low';

export interface CorrelatedRecord<T extends UiPathRecord = UiPathRecord> {
  confidence: CorrelationConfidence;
  reason: string;
  record: T;
}

interface CorrelationInput {
  folder?: FolderContext;
  bufferSeconds?: number;
}

interface FromLogInput extends CorrelationInput {
  robotId?: string;
  processName?: string;
  robotName?: string;
  machineName?: string;
  logId?: string | number;
  jobKey?: string;
  timeStamp?: string;
  queueItemId?: string | number;
  queueItemKey?: string;
  queueReference?: string;
}

interface FromQueueItemInput extends CorrelationInput {
  queueItemId: string | number;
  logFilter?: string;
}

interface FromJobInput extends CorrelationInput {
  jobId?: string | number;
  jobKey?: string;
}

interface TimeWindow {
  start: string;
  end: string;
}

interface ProcessingAttempt {
  record: UiPathRecord;
  jobId?: number;
  jobKey?: string;
  robotId?: number;
  machine?: string;
  window?: TimeWindow;
}

interface LimitStatus {
  returned: number;
  limit: number;
  truncated: boolean;
  failed?: boolean;
}

interface TraceLimits {
  jobs: LimitStatus;
  queueItems: LimitStatus;
  strictLogs: LimitStatus;
  contextLogs: LimitStatus;
  processingAttempts: LimitStatus;
}

const DEFAULT_BUFFER_SECONDS = 30;
const MAX_JOB_CANDIDATES = 50;
const MAX_QUEUE_CANDIDATES = 50;
const MAX_STRICT_LOGS = 500;
const MAX_CONTEXT_LOGS = 200;
const MAX_PROCESSING_ATTEMPTS = 20;
const MAX_ATTEMPT_WINDOWS = 10;
const MAX_JOB_KEYS_PER_QUERY = 20;

function asRecord(value: unknown): UiPathRecord {
  return value && typeof value === 'object' ? (value as UiPathRecord) : {};
}

function asArray(value: unknown): UiPathRecord[] {
  const body = asRecord(value);
  if (Array.isArray(body.value)) return body.value.filter(isRecord);
  if (Array.isArray(body.ProcessingHistory)) return body.ProcessingHistory.filter(isRecord);
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function isRecord(value: unknown): value is UiPathRecord {
  return Boolean(value) && typeof value === 'object';
}

function valueFor(record: UiPathRecord, keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) return record[key];

    let current: unknown = record;
    for (const segment of key.split('.')) {
      if (!current || typeof current !== 'object') break;
      const nested = asRecord(current);
      const actualKey = Object.keys(nested).find((candidate) => candidate.toLowerCase() === segment.toLowerCase());
      current = actualKey ? nested[actualKey] : undefined;
    }
    if (current !== undefined && current !== null) return current;
  }
  return undefined;
}

function stringValue(record: UiPathRecord, key: string): string | undefined {
  const value = valueFor(record, [key]);
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function stringValueFor(record: UiPathRecord, keys: string[]): string | undefined {
  const value = valueFor(record, keys);
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function numberValue(record: UiPathRecord, key: string): number | undefined {
  const value = valueFor(record, [key]);
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value);
  return undefined;
}

function numberValueFor(record: UiPathRecord, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = numberValue(record, key);
    if (value !== undefined) return value;
  }
  return undefined;
}

function validDate(value?: string): value is string {
  return Boolean(value && Number.isFinite(new Date(value).getTime()));
}

function dateOrNow(value?: string): string {
  return validDate(value) ? value : new Date().toISOString();
}

function addSeconds(value: string, seconds: number): string {
  return new Date(new Date(value).getTime() + seconds * 1000).toISOString();
}

function normalizeMachine(value?: string): string | undefined {
  const normalized = value?.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  return normalized || undefined;
}

function buildJobKeyFilter(jobKeys: string[]): string | undefined {
  const filters = uniqueStrings(jobKeys)
    .slice(0, MAX_JOB_KEYS_PER_QUERY)
    .map((key) => buildGuidEqualsFilter('JobKey', key))
    .filter((clause): clause is string => Boolean(clause));
  return filters.length ? filters.join(' or ') : undefined;
}

function compatibleExecution(left: UiPathRecord, right: UiPathRecord): boolean {
  const fields = [
    ['RobotId', 'Robot.Id'],
    ['RobotName', 'Robot.Name'],
    ['ProcessName', 'Release.ProcessKey', 'ReleaseName'],
    ['HostMachineName', 'MachineName', 'Robot.MachineName'],
  ];
  return fields.every((keys) => {
    const a = stringValueFor(left, keys);
    const b = stringValueFor(right, keys);
    return !a || !b || a.toLowerCase() === b.toLowerCase();
  });
}

function extractQueueTermsFromLog(log: UiPathRecord): string[] {
  const fields = traceLogFields(log);
  return uniqueStrings([fields.queueItemKey, fields.queueReference]);
}

function windowFromRecord(record: UiPathRecord, startKeys: string[], endKeys: string[]): TimeWindow | undefined {
  const start = stringValueFor(record, startKeys);
  if (!validDate(start)) return undefined;
  return { start, end: dateOrNow(stringValueFor(record, endKeys)) };
}

function createLimits(): TraceLimits {
  const status = (limit: number): LimitStatus => ({ returned: 0, limit, truncated: false });
  return {
    jobs: status(MAX_JOB_CANDIDATES),
    queueItems: status(MAX_QUEUE_CANDIDATES),
    strictLogs: status(MAX_STRICT_LOGS),
    contextLogs: status(MAX_CONTEXT_LOGS),
    processingAttempts: status(MAX_PROCESSING_ATTEMPTS),
  };
}

function updateLimit(status: LimitStatus, records: UiPathRecord[]): void {
  status.returned = Math.max(status.returned, records.length);
  status.truncated ||= records.length >= status.limit;
}

function dedupeRecords(records: UiPathRecord[]): UiPathRecord[] {
  const seen = new Set<string>();
  return records.filter((record) => {
    const key = [
      stringValue(record, 'Id'),
      stringValue(record, 'Key'),
      stringValue(record, 'JobKey'),
      stringValue(record, 'TimeStamp'),
      stringValue(record, 'Message'),
    ]
      .filter(Boolean)
      .join('|');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sortByTime(records: UiPathRecord[]): UiPathRecord[] {
  return [...records].sort((left, right) =>
    (stringValue(left, 'TimeStamp') || '').localeCompare(stringValue(right, 'TimeStamp') || ''),
  );
}

function confidenceRank(confidence: CorrelationConfidence): number {
  return confidence === 'high' ? 3 : confidence === 'medium' ? 2 : 1;
}

function mergeCandidates(candidates: CorrelatedRecord[]): CorrelatedRecord[] {
  const byKey = new Map<string, CorrelatedRecord>();
  for (const candidate of candidates) {
    const record = candidate.record;
    const key = stringValue(record, 'Id') || stringValue(record, 'Key') || JSON.stringify(record);
    const existing = byKey.get(key);
    if (!existing || confidenceRank(candidate.confidence) > confidenceRank(existing.confidence))
      byKey.set(key, candidate);
  }
  return [...byKey.values()].sort((left, right) => confidenceRank(right.confidence) - confidenceRank(left.confidence));
}

function queueItemRobotId(record: UiPathRecord): number | undefined {
  return numberValue(asRecord(record.Robot), 'Id') || numberValue(record, 'RobotId');
}

function recordMachine(record: UiPathRecord): string | undefined {
  return normalizeMachine(
    stringValueFor(record, ['HostMachineName', 'MachineName', 'Robot.MachineName', 'Machine', 'HostName']),
  );
}

function recordRobotId(record: UiPathRecord): number | undefined {
  return numberValue(record, 'RobotId') || numberValue(asRecord(record.Robot), 'Id');
}

function queueOverlapEvidence(
  queueItem: UiPathRecord,
  robotId?: number,
  machine?: string,
  robotName?: string,
): { confidence: CorrelationConfidence; reason: string } {
  const robotMatches =
    (robotId !== undefined && robotId === queueItemRobotId(queueItem)) ||
    Boolean(
      robotName && robotName.toLowerCase() === stringValueFor(queueItem, ['RobotName', 'Robot.Name'])?.toLowerCase(),
    );
  const queueMachine = recordMachine(queueItem);
  const machineMatches = Boolean(machine && queueMachine && machine === queueMachine);
  if (robotMatches && machineMatches) {
    return {
      confidence: 'medium',
      reason: 'Queue processing time overlaps the execution on the same Robot and Machine.',
    };
  }
  if (robotMatches) {
    return { confidence: 'medium', reason: 'Queue processing time overlaps the execution on the same Robot.' };
  }
  if (machineMatches) {
    return { confidence: 'medium', reason: 'Queue processing time overlaps the execution on the same Machine.' };
  }
  return { confidence: 'low', reason: 'Queue processing time overlaps the execution window.' };
}

export class UiPathCorrelationService {
  constructor(
    private readonly client: UiPathClientLike,
    private readonly logger: LoggerLike = {},
  ) {}

  async fromQueueItem(input: FromQueueItemInput) {
    const limits = createLimits();
    const diagnostics: string[] = [];
    const bufferSeconds = input.bufferSeconds ?? DEFAULT_BUFFER_SECONDS;
    const queueItem = asRecord(
      await this.client.get(`/odata/QueueItems(${input.queueItemId})`, {
        query: { $expand: 'Robot' },
        folder: input.folder,
      }),
    );
    if (!Object.keys(queueItem).length) throw new Error('Queue item not found');

    const current = this.parseProcessingAttempt(queueItem);
    const queueWindow = current.window;
    const historyResult = await this.getProcessingHistory(input.queueItemId, input.folder);
    if (historyResult.error) diagnostics.push(historyResult.error);
    const attempts = historyResult.records
      .slice(0, MAX_PROCESSING_ATTEMPTS)
      .map((row) => this.parseProcessingAttempt(row));
    updateLimit(limits.processingAttempts, historyResult.records);
    const windows = attempts.filter((attempt) => attempt.window);
    const identityOnly = attempts.filter(
      (attempt) =>
        !attempt.window &&
        (attempt.jobId || attempt.jobKey) &&
        (attempt.record.Id === queueItem.Id || (attempts.length === 1 && !attempt.record.Id)),
    );
    if (identityOnly.length === 1) {
      current.jobKey ??= identityOnly[0].jobKey;
      current.jobId ??= identityOnly[0].jobId;
    }
    if (
      queueWindow &&
      !windows.some(
        ({ record, window }) =>
          (!record.Id || record.Id === queueItem.Id) &&
          window?.start === queueWindow.start &&
          window.end === queueWindow.end,
      )
    )
      windows.push(current);
    if (!windows.length) diagnostics.push('No processing window is available for this item.');
    const candidates: CorrelatedRecord[] = [];
    const strict: UiPathRecord[] = [];
    const context: UiPathRecord[] = [];
    for (const attempt of windows) {
      const window = attempt.window;
      if (!window) continue;
      const sameItem =
        attempt === current ||
        attempt.record.Id === queueItem.Id ||
        (!attempt.record.Id && window.start === queueWindow?.start && window.end === queueWindow?.end);
      const item = sameItem ? { ...queueItem, ...attempt.record } : attempt.record;
      const jobId = attempt.jobId ?? (sameItem ? current.jobId : undefined);
      let strictKey = attempt.jobKey ?? (sameItem ? current.jobKey : undefined);
      const robotId = queueItemRobotId(item);
      let matches: UiPathRecord[] = [];
      if (strictKey || jobId !== undefined) {
        if (strictKey) matches = await this.findJobsByKey(strictKey, input.folder, limits);
        else {
          const job = await this.getRecord('/odata/Jobs(' + jobId + ')', input.folder);
          if (job) matches = [job];
          else diagnostics.push('Executor job details are unavailable.');
        }
        strictKey ||= stringValue(matches[0] || {}, 'Key');
        for (const record of matches)
          candidates.push({
            record,
            confidence: 'high',
            reason: jobId !== undefined ? 'Matched Queue Item processing-history Job ID.' : 'Matched executor Job Key.',
          });
      } else {
        matches = (
          await this.findJobsForWindow({ from: window.start, to: window.end, robotId, folder: input.folder, limits })
        ).filter((job) => compatibleExecution(item, job));
        for (const record of matches) {
          const identityMatch =
            robotId !== undefined ||
            Boolean(recordMachine(record) && recordMachine(record) === recordMachine(item)) ||
            Boolean(
              stringValueFor(item, ['RobotName', 'Robot.Name']) && stringValueFor(record, ['RobotName', 'Robot.Name']),
            );
          const likely = identityMatch && matches.length === 1 && !limits.jobs.truncated;
          candidates.push({
            record,
            confidence: likely ? 'medium' : 'low',
            reason: 'Job execution overlaps the queue processing window.',
          });
          if (likely) strictKey = stringValue(record, 'Key');
        }
      }
      const itemId = stringValue(item, 'Id');
      const itemKey = stringValue(item, 'Key')?.toLowerCase();
      if (strictKey || itemKey || itemId) {
        const rows = await this.findLogs({
          jobKeys: strictKey ? [strictKey] : [],
          range: window,
          folder: input.folder,
          extraFilter: input.logFilter,
          limit: MAX_STRICT_LOGS,
          limitStatus: limits.strictLogs,
          orderby: 'TimeStamp asc',
        });
        const inferred: UiPathRecord[] = [];
        for (const row of rows) {
          const { queueItemKey: key, queueItemId: id, queueReference } = traceLogFields(row);
          if ((key && key.toLowerCase() !== itemKey) || (id && id !== itemId)) continue;
          if (key || id) {
            strict.push(row);
            continue;
          }
          if (queueReference && item.Reference && queueReference !== item.Reference) continue;
          if (strictKey && Date.parse(String(row.TimeStamp)) < Date.parse(window.end)) inferred.push(row);
        }
        if (inferred.length) {
          const peers = await this.findQueueItemsForWindow(window.start, window.end, input.folder, limits);
          const conflicts = peers
            .filter((peer) => String(peer.Id) !== itemId && compatibleExecution(item, peer))
            .map((peer) => this.parseProcessingAttempt(peer))
            .filter(
              (peer) =>
                peer.window &&
                !(peer.jobId && jobId && peer.jobId !== jobId) &&
                !(peer.jobKey && strictKey && peer.jobKey !== strictKey),
            );
          if (!limits.queueItems.failed && !limits.queueItems.truncated) {
            strict.push(
              ...inferred.filter((row) => {
                const time = Date.parse(String(row.TimeStamp));
                return !conflicts.some(
                  ({ window: other }) => other && Date.parse(other.start) <= time && time < Date.parse(other.end),
                );
              }),
            );
          }
        }
      }
      const keys = strictKey ? [strictKey] : uniqueStrings(matches.map((job) => stringValue(job, 'Key')));
      if (keys.length && input.logFilter === undefined)
        context.push(
          ...(await this.findLogs({
            jobKeys: keys,
            range: { start: addSeconds(window.start, -bufferSeconds), end: addSeconds(window.end, bufferSeconds) },
            folder: input.folder,
            limit: MAX_CONTEXT_LOGS,
            limitStatus: limits.contextLogs,
            orderby: 'TimeStamp asc',
          })),
        );
    }
    const jobs = mergeCandidates(candidates);
    const strictLogs = sortByTime(dedupeRecords(strict));
    const contextLogs = sortByTime(dedupeRecords(context));
    updateLimit(limits.strictLogs, strictLogs);
    updateLimit(limits.contextLogs, contextLogs);
    return {
      queueItem,
      job: jobs.length === 1 ? jobs[0].record : null,
      jobs,
      logs: strictLogs.slice(0, MAX_STRICT_LOGS),
      contextLogs: contextLogs.slice(0, MAX_CONTEXT_LOGS),
      processingAttempts: attempts,
      processingWindow: queueWindow ? { start: queueWindow.start, end: queueWindow.end, bufferSeconds } : null,
      limits,
      diagnostics,
    };
  }

  async fromLog(input: FromLogInput) {
    const limits = createLimits();
    const diagnostics: string[] = [];
    const bufferSeconds = input.bufferSeconds ?? DEFAULT_BUFFER_SECONDS;
    let log: UiPathRecord = {
      Id: input.logId,
      JobKey: input.jobKey,
      TimeStamp: input.timeStamp,
      RobotId: input.robotId,
      ProcessName: input.processName,
      RobotName: input.robotName,
      MachineName: input.machineName,
    };
    if (
      input.logId &&
      /^\d+$/.test(String(input.logId)) &&
      (!input.timeStamp ||
        !input.jobKey ||
        !(
          input.queueItemId ||
          input.queueItemKey ||
          input.queueReference ||
          input.robotName ||
          input.robotId ||
          input.processName
        ))
    ) {
      const resolved = await this.findLogById(input.logId, input.folder);
      if (resolved) log = { ...log, ...logFields(resolved) };
    }
    const timeStamp = stringValue(log, 'TimeStamp') || input.timeStamp;
    const jobKey = stringValue(log, 'JobKey') || input.jobKey;
    if (!validDate(timeStamp) && !jobKey) throw new Error('logId or jobKey/timeStamp is required for correlation');
    const jobs = jobKey
      ? await this.findJobsByKey(jobKey, input.folder, limits)
      : (
          await this.findJobsForWindow({
            from: timeStamp,
            to: timeStamp,
            robotId: recordRobotId(log),
            folder: input.folder,
            limits,
          })
        ).filter((job) => compatibleExecution(log, job));
    const primaryJob = jobs.length === 1 && !limits.jobs.truncated ? jobs[0] : undefined;
    const identity = traceLogFields(log);
    const id = input.queueItemId ?? identity.queueItemId;
    const key = input.queueItemKey || identity.queueItemKey;
    const reference = input.queueReference || identity.queueReference;
    const hasIdentity = Boolean(id || key || reference);
    const records = hasIdentity
      ? await this.findQueueItemsByIdentity(id, uniqueStrings([key || reference]), input.folder, limits)
      : validDate(timeStamp)
        ? await this.findQueueItemsForTimestamp(
            timeStamp,
            input.folder,
            limits,
            recordRobotId(log) ?? recordRobotId(primaryJob || {}),
          )
        : [];
    const possible = records.filter((item) => {
      if (id) return String(item.Id) === String(id);
      if (key) return stringValue(item, 'Key')?.toLowerCase() === key.toLowerCase();
      if (reference && item.Reference !== reference) return false;
      const executor = this.parseProcessingAttempt(item);
      if (executor.jobId && primaryJob?.Id && String(executor.jobId) !== String(primaryJob.Id)) return false;
      if (executor.jobKey && jobKey && executor.jobKey !== jobKey) return false;
      if (!compatibleExecution(log, item) || (primaryJob && !compatibleExecution(primaryJob, item))) return false;
      if (!validDate(timeStamp) || !executor.window) return true;
      const t = Date.parse(timeStamp);
      return Date.parse(executor.window.start) <= t && t < Date.parse(executor.window.end);
    });
    const queueItems = possible.map((record) => {
      if (possible.length > 1 || limits.queueItems.truncated)
        return {
          record,
          confidence: 'low' as const,
          reason: 'Multiple queue items may match this log.',
        };
      if (hasIdentity)
        return {
          record,
          confidence: 'high' as const,
          reason: 'Matched a Queue Item ID, Key, or Reference found in the log.',
        };
      const attempt = this.parseProcessingAttempt(record);
      if ((jobKey && attempt.jobKey === jobKey) || (attempt.jobId && attempt.jobId === primaryJob?.Id))
        return {
          record,
          confidence: 'medium' as const,
          reason: 'Matched executor job and processing window.',
        };
      return {
        record,
        ...queueOverlapEvidence(
          record,
          recordRobotId(log) ?? recordRobotId(primaryJob || {}),
          recordMachine(log) ?? recordMachine(primaryJob || {}),
          stringValueFor(log, ['RobotName', 'Robot.Name']) ??
            stringValueFor(primaryJob || {}, ['RobotName', 'Robot.Name']),
        ),
      };
    });
    const nearbyKeys = jobKey ? [jobKey] : uniqueStrings(jobs.map((job) => stringValue(job, 'Key')));
    const nearbyLogs =
      validDate(timeStamp) && nearbyKeys.length
        ? await this.findLogsForWindows({
            jobKeys: nearbyKeys,
            windows: [{ start: addSeconds(timeStamp, -bufferSeconds), end: addSeconds(timeStamp, bufferSeconds) }],
            folder: input.folder,
            limit: MAX_CONTEXT_LOGS,
            limitStatus: limits.contextLogs,
          })
        : [];

    return {
      log,
      job: primaryJob || null,
      jobs: jobs.map((record) => ({
        record,
        confidence: jobKey ? 'high' : primaryJob ? 'medium' : 'low',
        reason: jobKey ? 'Matched by JobKey.' : 'Matched by time overlap.',
      })),
      queueItems,
      nearbyLogs,
      limits,
      diagnostics,
    };
  }

  async fromJob(input: FromJobInput) {
    const limits = createLimits();
    const diagnostics: string[] = [];
    const job = await this.resolveJob(input, limits);
    const jobKey = stringValue(job, 'Key') || input.jobKey;
    const runtime = windowFromRecord(job, ['StartTime', 'CreationTime'], ['EndTime']);
    const logs =
      runtime && jobKey
        ? await this.findLogsForWindows({
            jobKeys: [jobKey],
            windows: [runtime],
            folder: input.folder,
            limit: MAX_STRICT_LOGS,
            limitStatus: limits.strictLogs,
          })
        : [];
    const queueTerms = uniqueStrings(logs.flatMap(extractQueueTermsFromLog));
    const exactQueueItems = await this.findQueueItemsByIdentity(undefined, queueTerms, input.folder, limits);
    const overlapQueueItems = runtime
      ? await this.findQueueItemsForWindow(runtime.start, runtime.end, input.folder, limits)
      : [];
    const jobRobotId = recordRobotId(job);
    const jobMachine = recordMachine(job);
    const queueCandidates = mergeCandidates([
      ...exactQueueItems.map((record) => ({
        record,
        confidence: 'high' as const,
        reason: 'Matched a Queue Item Key or Reference found in the job logs.',
      })),
      ...overlapQueueItems.map((record) => ({ record, ...queueOverlapEvidence(record, jobRobotId, jobMachine) })),
    ]);

    if (jobKey && runtime) {
      const historyMatches = await Promise.all(
        queueCandidates.slice(0, MAX_ATTEMPT_WINDOWS).map(async (candidate) => {
          const queueId = numberValue(candidate.record, 'Id');
          if (queueId === undefined) return undefined;
          const history = await this.getProcessingHistory(queueId, input.folder);
          if (history.error) diagnostics.push(history.error);
          return history.records.some((record) => this.parseProcessingAttempt(record).jobKey === jobKey)
            ? candidate.record
            : undefined;
        }),
      );
      const confirmedQueueIds = new Set(historyMatches.filter(isRecord).map((record) => stringValue(record, 'Id')));
      queueCandidates.forEach((candidate) => {
        if (confirmedQueueIds.has(stringValue(candidate.record, 'Id'))) {
          candidate.confidence = 'high';
          candidate.reason = 'Matched this Job Key in Queue Item processing history.';
        }
      });
    }

    return {
      job,
      logs,
      queueItems: queueCandidates,
      runtimeWindow: runtime ? { start: runtime.start, end: runtime.end } : null,
      limits,
      diagnostics,
    };
  }

  private parseProcessingAttempt(record: UiPathRecord): ProcessingAttempt {
    return {
      record,
      jobId: numberValueFor(record, [
        'ExecutorJobId',
        'ExecutorJob.Id',
        'JobId',
        'Job.Id',
        'JobExecutionId',
        'ExecutionId',
      ]),
      jobKey: stringValueFor(record, ['ExecutorJobKey', 'ExecutorJob.Key', 'JobKey', 'Job.Key', 'ExecutionKey']),
      robotId: numberValueFor(record, ['RobotId', 'Robot.Id']),
      machine: normalizeMachine(stringValueFor(record, ['MachineName', 'HostMachineName', 'Machine', 'HostName'])),
      window:
        record.Status !== 'New' &&
        (validDate(stringValueFor(record, ['EndProcessing', 'EndTime', 'ProcessingEndTime', 'End'])) ||
          record.Status === 'InProgress')
          ? windowFromRecord(
              record,
              ['StartProcessing', 'StartTime', 'ProcessingStartTime', 'Start'],
              ['EndProcessing', 'EndTime', 'ProcessingEndTime', 'End'],
            )
          : undefined,
    };
  }

  private async getProcessingHistory(queueItemId: string | number, folder?: FolderContext) {
    try {
      return {
        records: asArray(
          await this.client.get(`/odata/QueueItems(${queueItemId})/UiPathODataSvc.GetItemProcessingHistory`, {
            folder,
          }),
        ),
      };
    } catch (error) {
      this.logger.debug?.(`[plugin-uipath] Processing history lookup failed: ${String(error)}`);
      return {
        records: [] as UiPathRecord[],
        error: 'Processing history is unavailable; using queue time and execution identity fallback.',
      };
    }
  }

  private async resolveJob(input: FromJobInput, limits: TraceLimits): Promise<UiPathRecord> {
    if (input.jobId) {
      const job = await this.getRecord(`/odata/Jobs(${input.jobId})`, input.folder);
      if (job) return job;
      throw new Error('Job not found');
    }
    if (!input.jobKey) throw new Error('jobId or jobKey is required for correlation');
    const jobs = await this.findJobsByKey(input.jobKey, input.folder, limits);
    if (!jobs[0]) throw new Error('Job not found');
    return jobs[0];
  }

  private async getRecord(endpoint: string, folder?: FolderContext): Promise<UiPathRecord | undefined> {
    try {
      const record = asRecord(await this.client.get(endpoint, { folder }));
      return Object.keys(record).length ? record : undefined;
    } catch (error) {
      this.logger.debug?.(`[plugin-uipath] Correlation lookup failed for ${endpoint}: ${String(error)}`);
      return undefined;
    }
  }

  private async findLogById(logId: string | number, folder?: FolderContext): Promise<UiPathRecord | undefined> {
    try {
      const response = await this.client.get('/odata/RobotLogs', {
        query: { $top: 1, $filter: `Id eq ${logId}` },
        folder,
      });
      const rows = asArray(response);
      return rows[0];
    } catch (error) {
      this.logger.debug?.(`[plugin-uipath] Correlation log lookup failed for Id ${logId}: ${String(error)}`);
      return undefined;
    }
  }

  private async findJobsByKey(
    jobKey: string,
    folder: FolderContext | undefined,
    limits: TraceLimits,
  ): Promise<UiPathRecord[]> {
    const keyFilter = buildGuidEqualsFilter('Key', jobKey);
    if (!keyFilter) return [];
    return this.safeList(
      '/odata/Jobs',
      {
        query: {
          $top: MAX_JOB_CANDIDATES,
          $filter: keyFilter,
          $orderby: 'CreationTime desc',
          $expand: 'Robot',
        },
        folder,
      },
      limits.jobs,
    );
  }

  private async findJobsForWindow(params: {
    from?: string;
    to?: string;
    robotId?: number;
    folder?: FolderContext;
    limits: TraceLimits;
  }): Promise<UiPathRecord[]> {
    const overlapFilter =
      validDate(params.from) && validDate(params.to)
        ? `StartTime le ${params.to} and (EndTime ge ${params.from} or EndTime eq null)`
        : undefined;
    const robotFilter = params.robotId ? `Robot/Id eq ${params.robotId}` : undefined;
    const filter = combineODataFilters([overlapFilter, robotFilter]);
    if (!filter) return [];
    return this.safeList(
      '/odata/Jobs',
      {
        query: { $top: MAX_JOB_CANDIDATES, $filter: filter, $orderby: 'StartTime desc', $expand: 'Robot' },
        folder: params.folder,
      },
      params.limits.jobs,
    );
  }

  private async findQueueItemsForTimestamp(
    timeStamp: string,
    folder: FolderContext | undefined,
    limits: TraceLimits,
    robotId?: number,
  ): Promise<UiPathRecord[]> {
    if (!validDate(timeStamp)) return [];
    return this.safeList(
      '/odata/QueueItems',
      {
        query: {
          $top: MAX_QUEUE_CANDIDATES,
          $filter: combineODataFilters([
            `StartProcessing le ${timeStamp} and (EndProcessing gt ${timeStamp} or (EndProcessing eq null and Status eq 'InProgress'))`,
            robotId ? 'Robot/Id eq ' + robotId : undefined,
          ]),
          $expand: 'Robot',
          $orderby: 'StartProcessing desc',
        },
        folder,
      },
      limits.queueItems,
    );
  }

  private async findQueueItemsByIdentity(
    queueItemId: string | number | undefined,
    queueTerms: string[],
    folder: FolderContext | undefined,
    limits: TraceLimits,
  ): Promise<UiPathRecord[]> {
    if (queueItemId !== undefined && /^\d+$/.test(String(queueItemId))) {
      try {
        const item = asRecord(await this.client.get('/odata/QueueItems(' + queueItemId + ')', { folder }));
        return item.Id === undefined ? [] : [item];
      } catch (error) {
        if (asRecord(error).statusCode !== 404) limits.queueItems.failed = true;
        return [];
      }
    }
    const identityFilter = uniqueStrings(queueTerms).map(queueLookupFilter).join(' or ');
    if (!identityFilter) return [];
    return this.safeList(
      '/odata/QueueItems',
      {
        query: { $top: MAX_QUEUE_CANDIDATES, $filter: identityFilter, $expand: 'Robot', $orderby: 'CreationTime desc' },
        folder,
      },
      limits.queueItems,
    );
  }

  private async findQueueItemsForWindow(
    from: string,
    to: string,
    folder: FolderContext | undefined,
    limits: TraceLimits,
  ): Promise<UiPathRecord[]> {
    if (!validDate(from) || !validDate(to)) return [];
    const overlapFilter = `StartProcessing le ${to} and (EndProcessing ge ${from} or EndProcessing eq null)`;
    return this.safeList(
      '/odata/QueueItems',
      {
        query: {
          $top: MAX_QUEUE_CANDIDATES,
          $filter: overlapFilter,
          $expand: 'Robot',
          $orderby: 'StartProcessing desc',
        },
        folder,
      },
      limits.queueItems,
    );
  }

  private async findLogsForWindows(params: {
    jobKeys?: string[];
    windows: TimeWindow[];
    folder?: FolderContext;
    limit: number;
    limitStatus: LimitStatus;
  }): Promise<UiPathRecord[]> {
    const windows = params.windows
      .filter((window) => validDate(window.start) && validDate(window.end))
      .slice(0, MAX_ATTEMPT_WINDOWS);
    if (!windows.length) return [];
    const results = await Promise.all(
      windows.map((window) => this.findLogs({ ...params, range: window, orderby: 'TimeStamp asc' })),
    );
    const records = sortByTime(dedupeRecords(results.flat())).slice(0, params.limit);
    params.limitStatus.returned = Math.max(params.limitStatus.returned, records.length);
    params.limitStatus.truncated ||=
      results.some((result) => result.length >= params.limit) || records.length >= params.limit;
    return records;
  }

  private async findLogs(params: {
    jobKeys?: string[];
    range: TimeWindow;
    folder?: FolderContext;
    limit: number;
    limitStatus: LimitStatus;
    orderby: string;
    extraFilter?: string;
  }): Promise<UiPathRecord[]> {
    const keyFilter = params.jobKeys?.length ? buildJobKeyFilter(params.jobKeys) : undefined;
    const filter = combineODataFilters([
      keyFilter,
      params.extraFilter,
      buildDateRangeFilter('TimeStamp', { from: params.range.start, to: params.range.end }),
    ]);
    if (!filter) return [];
    return this.safeList(
      '/odata/RobotLogs',
      { query: { $top: params.limit, $filter: filter, $orderby: params.orderby }, folder: params.folder },
      params.limitStatus,
    );
  }

  private async safeList(
    endpoint: string,
    options: Record<string, unknown>,
    status: LimitStatus,
  ): Promise<UiPathRecord[]> {
    try {
      const response = await this.client.get(endpoint, options);
      const records = asArray(response);
      status.truncated ||= Boolean(asRecord(response)['@odata.nextLink']);
      updateLimit(status, records);
      return records;
    } catch (error) {
      status.failed = true;
      this.logger.warn?.(`[plugin-uipath] Correlation query failed for ${endpoint}: ${String(error)}`);
      return [];
    }
  }
}
