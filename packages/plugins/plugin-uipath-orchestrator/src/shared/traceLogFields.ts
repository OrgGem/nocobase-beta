/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

type UiPathRecord = Record<string, unknown>;

function asRecord(value: unknown): UiPathRecord {
  return value && typeof value === 'object' ? (value as UiPathRecord) : {};
}

export function logFields(log: UiPathRecord): UiPathRecord {
  const raw = log.RawMessage ?? log.rawMessage;
  if (typeof raw === 'string') {
    try {
      return { ...asRecord(JSON.parse(raw)), ...log };
    } catch {
      return log;
    }
  }
  return { ...asRecord(raw), ...log };
}

export function traceLogFields(log: UiPathRecord) {
  const fields = logFields(log);
  const message = typeof fields.Message === 'string' ? fields.Message : '';
  const read = (names: string[], pattern?: RegExp) => {
    for (const name of names) {
      const key = Object.keys(fields).find((field) => field.toLowerCase() === name.toLowerCase());
      const value = key && fields[key];
      if ((typeof value === 'string' && value.trim()) || typeof value === 'number') return String(value).trim();
    }
    return pattern?.exec(message)?.[1];
  };
  return {
    robotId: read(['RobotId']),
    robotName: read(['RobotName']),
    processName: read(['ProcessName']),
    machineName: read(['MachineName', 'HostMachineName']),
    queueItemId: read(['QueueItemId'], /\bQueueItemId\s*[:=]\s*["']?(\d+)\b/i),
    queueItemKey: read(['transactionID', 'QueueItemKey'], /\bQueueItemKey\s*[:=]\s*["']?([^\s,"']+)/i),
    queueReference: read(['Reference'], /\bReference\s*[:=]\s*["']?([^\s,"']+)/i),
  };
}
