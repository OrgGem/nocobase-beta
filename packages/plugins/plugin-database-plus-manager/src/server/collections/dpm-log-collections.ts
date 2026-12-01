// SPDX-License-Identifier: Apache-2.0

import { defineCollection, type CollectionOptions } from '@nocobase/database';
import { DPM_LOG_COLLECTIONS, GLOBAL_CONFIG_SCOPE } from '../constants/logs';

export const dpmLogConfigs = defineCollection({
  name: DPM_LOG_COLLECTIONS.CONFIGS,
  origin: 'plugin-database-plus-manager',
  fields: [
    { name: 'scope', type: 'string', required: true, defaultValue: GLOBAL_CONFIG_SCOPE },
    { name: 'key', type: 'string', required: true },
    { name: 'value', type: 'text' },
    { name: 'description', type: 'string' },
  ],
  indexes: [{ fields: ['scope', 'key'], unique: true }],
});

export const dpmAuditLogs = defineCollection({
  name: DPM_LOG_COLLECTIONS.AUDIT_LOGS,
  origin: 'plugin-database-plus-manager',
  fields: [
    { name: 'reqId', type: 'string' },
    { name: 'dataSourceKey', type: 'string', required: true, defaultValue: 'main' },
    { name: 'userId', type: 'string' },
    { name: 'userUsername', type: 'string' },
    { name: 'userNickname', type: 'string' },
    { name: 'ip', type: 'string' },
    { name: 'userAgent', type: 'string' },
    { name: 'method', type: 'string' },
    { name: 'path', type: 'string' },
    { name: 'collectionName', type: 'string' },
    { name: 'actionName', type: 'string' },
    { name: 'recordId', type: 'string' },
    { name: 'params', type: 'json' },
    { name: 'beforeData', type: 'json' },
    { name: 'afterData', type: 'json' },
    { name: 'diff', type: 'json' },
    { name: 'statusCode', type: 'integer' },
    { name: 'durationMs', type: 'integer' },
    { name: 'errorMessage', type: 'text' },
  ],
  indexes: [
    { fields: ['dataSourceKey', 'createdAt'] },
    { fields: ['reqId'] },
    { fields: ['collectionName'] },
    { fields: ['userUsername'] },
    { fields: ['statusCode'] },
  ],
});

export const dpmSlowQueries = defineCollection({
  name: DPM_LOG_COLLECTIONS.SLOW_QUERIES,
  origin: 'plugin-database-plus-manager',
  fields: [
    { name: 'reqId', type: 'string' },
    { name: 'dataSourceKey', type: 'string', required: true, defaultValue: 'main' },
    { name: 'dialect', type: 'string' },
    { name: 'collectionName', type: 'string' },
    { name: 'sqlText', type: 'text', required: true },
    { name: 'sqlFingerprint', type: 'string' },
    { name: 'durationMs', type: 'integer', required: true },
    { name: 'thresholdMs', type: 'integer' },
    { name: 'username', type: 'string' },
    { name: 'path', type: 'string' },
  ],
  indexes: [{ fields: ['dataSourceKey', 'createdAt'] }, { fields: ['reqId'] }, { fields: ['durationMs'] }],
});

export const dpmAlertRules = defineCollection({
  name: DPM_LOG_COLLECTIONS.ALERT_RULES,
  origin: 'plugin-database-plus-manager',
  fields: [
    { name: 'name', type: 'string', required: true },
    { name: 'dataSourceKey', type: 'string', required: true, defaultValue: '__all__' },
    { name: 'type', type: 'string', required: true },
    { name: 'condition', type: 'json', defaultValue: {} },
    { name: 'channelType', type: 'string', required: true },
    { name: 'channelConfig', type: 'json', defaultValue: {} },
    { name: 'silenceMinutes', type: 'integer', defaultValue: 5 },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'aiSummaryEnabled', type: 'boolean', defaultValue: false },
    { name: 'aiSummaryConfig', type: 'json', defaultValue: {} },
    { name: 'workflowKey', type: 'string' },
    { name: 'lastTriggeredAt', type: 'date' },
  ],
  indexes: [{ fields: ['type', 'enabled'] }, { fields: ['dataSourceKey'] }],
});

export const dpmAlertLogs = defineCollection({
  name: DPM_LOG_COLLECTIONS.ALERT_LOGS,
  origin: 'plugin-database-plus-manager',
  fields: [
    { name: 'ruleId', type: 'bigInt' },
    { name: 'ruleName', type: 'string' },
    { name: 'dataSourceKey', type: 'string', defaultValue: 'main' },
    { name: 'channelType', type: 'string' },
    { name: 'title', type: 'string' },
    { name: 'content', type: 'text' },
    { name: 'status', type: 'string' },
    { name: 'errorMsg', type: 'text' },
  ],
  indexes: [{ fields: ['dataSourceKey', 'createdAt'] }],
});

export const dpmAiRecords = defineCollection({
  name: DPM_LOG_COLLECTIONS.AI_RECORDS,
  origin: 'plugin-database-plus-manager',
  fields: [
    { name: 'dataSourceKey', type: 'string', defaultValue: 'main' },
    { name: 'recordType', type: 'string', defaultValue: 'error' },
    { name: 'reqId', type: 'string' },
    { name: 'collectionName', type: 'string' },
    { name: 'analyzerName', type: 'string' },
    { name: 'engine', type: 'string' },
    { name: 'llmService', type: 'string' },
    { name: 'model', type: 'string' },
    { name: 'inputSummary', type: 'text' },
    { name: 'analysisReport', type: 'text' },
    { name: 'reasoningContent', type: 'text' },
    { name: 'durationMs', type: 'integer' },
  ],
  indexes: [{ fields: ['dataSourceKey', 'createdAt'] }],
});

export const dpmLogBackups = defineCollection({
  name: DPM_LOG_COLLECTIONS.BACKUPS,
  origin: 'plugin-database-plus-manager',
  fields: [
    { name: 'backupType', type: 'string', required: true },
    { name: 'dataSourceKey', type: 'string', required: true, defaultValue: 'main' },
    { name: 'category', type: 'string', defaultValue: 'other' },
    { name: 'originalName', type: 'string', required: true },
    { name: 'title', type: 'string' },
    { name: 'filename', type: 'string', required: true },
    { name: 'extname', type: 'string', defaultValue: '.gz' },
    { name: 'mimetype', type: 'string', defaultValue: 'application/gzip' },
    { name: 'storagePath', type: 'string' },
    { name: 'storageId', type: 'bigInt' },
    { name: 'storageName', type: 'string', required: true },
    { name: 'storageType', type: 'string' },
    { name: 'sizeBytes', type: 'bigInt', defaultValue: 0 },
    { name: 'uncompressedBytes', type: 'bigInt', defaultValue: 0 },
    { name: 'recordCount', type: 'integer', defaultValue: 0 },
    { name: 'sourceFingerprint', type: 'string' },
    { name: 'sha256', type: 'string' },
    { name: 'storageMode', type: 'string', defaultValue: 'backup_copy' },
    { name: 'localPurged', type: 'boolean', defaultValue: false },
    { name: 'sourceStartAt', type: 'date' },
    { name: 'sourceEndAt', type: 'date' },
  ],
  indexes: [
    { fields: ['dataSourceKey', 'createdAt'] },
    { fields: ['backupType', 'createdAt'] },
    { fields: ['storageName'] },
    { fields: ['sourceFingerprint'] },
  ],
});

export const DPM_LOG_COLLECTION_LIST: CollectionOptions[] = [
  dpmLogConfigs,
  dpmAuditLogs,
  dpmSlowQueries,
  dpmAlertRules,
  dpmAlertLogs,
  dpmAiRecords,
  dpmLogBackups,
];
