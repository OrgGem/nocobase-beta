// SPDX-License-Identifier: Apache-2.0

export const ALL_DATASOURCES_KEY = '__all__';
export const GLOBAL_CONFIG_SCOPE = '__global__';

export const LOG_CONFIG_KEYS = {
  LOGGER_LEVEL: 'logger_level',
  SQL_LOGGING: 'sql_logging',
  SLOW_QUERY_ENABLED: 'slow_query_enabled',
  SLOW_QUERY_THRESHOLD_MS: 'slow_query_threshold_ms',
  AUDIT_LOG_ENABLED: 'audit_log_enabled',
  AUDIT_RECORD_DIFF: 'audit_record_diff',
  AUDIT_ZERO_DIFF_SKIP: 'audit_zero_diff_skip',
  AUDIT_IGNORE_READONLY_POST: 'audit_ignore_readonly_post',
  AUDIT_COLLECTIONS: 'audit_collections',
  AUDIT_EXCLUDE_COLLECTIONS: 'audit_exclude_collections',
  AUDIT_EXCLUDE_ACTIONS: 'audit_exclude_actions',
  RETENTION_DAYS: 'retention_days',
  MAX_DISK_SIZE_MB: 'max_disk_size_mb',
  MAX_AUDIT_ROWS: 'max_audit_rows',
  AUTO_CLEAN_ENABLED: 'auto_clean_enabled',
  AUTO_CLEAN_INTERVAL_MINUTES: 'auto_clean_interval_minutes',
  AI_DEFAULT_SANITIZE: 'ai_default_sanitize',
  AI_ALLOW_PRIVATE_LLM: 'ai_allow_private_llm',
  AI_REQUEST_TIMEOUT_MS: 'ai_request_timeout_ms',
  AI_DEFAULT_EMPLOYEE: 'ai_default_employee',
  STORAGE_MODE: 'storage_mode',
  EXTERNAL_STORAGE_NAME: 'external_storage_name',
  EXTERNAL_STORAGE_SUB_PATH: 'external_storage_sub_path',
  EXTERNAL_RETENTION_DAYS: 'external_retention_days',
  OFFLOAD_LOCAL_HOT_HOURS: 'offload_local_hot_hours',
  EXTERNAL_INCLUDE_DB_LOGS: 'external_include_db_logs',
} as const;

export type LogConfigKey = (typeof LOG_CONFIG_KEYS)[keyof typeof LOG_CONFIG_KEYS];

export const DEFAULT_LOG_CONFIGS: Record<LogConfigKey, string> = {
  [LOG_CONFIG_KEYS.LOGGER_LEVEL]: 'info',
  [LOG_CONFIG_KEYS.SQL_LOGGING]: 'true',
  [LOG_CONFIG_KEYS.SLOW_QUERY_ENABLED]: 'true',
  [LOG_CONFIG_KEYS.SLOW_QUERY_THRESHOLD_MS]: '500',
  [LOG_CONFIG_KEYS.AUDIT_LOG_ENABLED]: 'true',
  [LOG_CONFIG_KEYS.AUDIT_RECORD_DIFF]: 'true',
  [LOG_CONFIG_KEYS.AUDIT_ZERO_DIFF_SKIP]: 'true',
  [LOG_CONFIG_KEYS.AUDIT_IGNORE_READONLY_POST]: 'true',
  [LOG_CONFIG_KEYS.AUDIT_COLLECTIONS]: '[]',
  [LOG_CONFIG_KEYS.AUDIT_EXCLUDE_COLLECTIONS]: '[]',
  [LOG_CONFIG_KEYS.AUDIT_EXCLUDE_ACTIONS]: '[]',
  [LOG_CONFIG_KEYS.RETENTION_DAYS]: '15',
  [LOG_CONFIG_KEYS.MAX_DISK_SIZE_MB]: '2048',
  [LOG_CONFIG_KEYS.MAX_AUDIT_ROWS]: '50000',
  [LOG_CONFIG_KEYS.AUTO_CLEAN_ENABLED]: 'true',
  [LOG_CONFIG_KEYS.AUTO_CLEAN_INTERVAL_MINUTES]: '360',
  [LOG_CONFIG_KEYS.AI_DEFAULT_SANITIZE]: 'true',
  [LOG_CONFIG_KEYS.AI_ALLOW_PRIVATE_LLM]: 'true',
  [LOG_CONFIG_KEYS.AI_REQUEST_TIMEOUT_MS]: '45000',
  [LOG_CONFIG_KEYS.AI_DEFAULT_EMPLOYEE]: 'dpm-db-log-expert',
  [LOG_CONFIG_KEYS.STORAGE_MODE]: 'local_only',
  [LOG_CONFIG_KEYS.EXTERNAL_STORAGE_NAME]: '',
  [LOG_CONFIG_KEYS.EXTERNAL_STORAGE_SUB_PATH]: 'dpm-logs',
  [LOG_CONFIG_KEYS.EXTERNAL_RETENTION_DAYS]: '90',
  [LOG_CONFIG_KEYS.OFFLOAD_LOCAL_HOT_HOURS]: '24',
  [LOG_CONFIG_KEYS.EXTERNAL_INCLUDE_DB_LOGS]: 'true',
};

export const ALERT_RULE_TYPES = {
  ERROR_LOG: 'error_log',
  STATUS_5XX: 'status_5xx',
  SLOW_SQL: 'slow_sql',
  KEYWORD: 'keyword',
} as const;

export type AlertRuleType = (typeof ALERT_RULE_TYPES)[keyof typeof ALERT_RULE_TYPES];

export const ALERT_CHANNELS = {
  NOTIFICATION_MANAGER: 'notification_manager',
  SLACK: 'slack',
  TEAMS: 'teams',
  TELEGRAM: 'telegram',
  WECOM: 'wecom',
  DINGTALK: 'dingtalk',
  FEISHU: 'feishu',
  CUSTOM_WEBHOOK: 'custom_webhook',
} as const;

export type AlertChannelType = (typeof ALERT_CHANNELS)[keyof typeof ALERT_CHANNELS];

export const LOG_STORAGE_MODES = {
  LOCAL_ONLY: 'local_only',
  BACKUP_COPY: 'backup_copy',
  OFFLOAD_EXTERNAL: 'offload_external',
} as const;

export type LogStorageMode = (typeof LOG_STORAGE_MODES)[keyof typeof LOG_STORAGE_MODES];

export const DPM_LOG_COLLECTIONS = {
  CONFIGS: 'dpmLogConfigs',
  AUDIT_LOGS: 'dpmAuditLogs',
  SLOW_QUERIES: 'dpmSlowQueries',
  ALERT_RULES: 'dpmAlertRules',
  ALERT_LOGS: 'dpmAlertLogs',
  AI_RECORDS: 'dpmAiRecords',
  BACKUPS: 'dpmLogBackups',
} as const;

export const CLEANABLE_DPM_COLLECTIONS = new Set<string>([
  DPM_LOG_COLLECTIONS.AUDIT_LOGS,
  DPM_LOG_COLLECTIONS.SLOW_QUERIES,
  DPM_LOG_COLLECTIONS.ALERT_LOGS,
  DPM_LOG_COLLECTIONS.AI_RECORDS,
]);

export const INTERNAL_TABLE_PATTERN =
  /dpm_log_configs|dpm_audit_logs|dpm_slow_queries|dpm_alert_rules|dpm_alert_logs|dpm_ai_records|dpm_log_backups|dpmLogConfigs|dpmAuditLogs|dpmSlowQueries|dpmAlertRules|dpmAlertLogs|dpmAiRecords|dpmLogBackups|database_plus_manager_settings|databasePlusManagerSettings/i;
