/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const PLUGIN_NAME = 'plugin-elastic-report';
export const SETTINGS_MENU_KEY = 'elastic-report';
export const BLOCK_SETTINGS_EVENT = 'elastic-report:block-settings';
export const BLOCK_ADDED_EVENT = 'elastic-report:block-added';
export const REPORT_DESTINATION_CONTEXT = 'elastic-report-destination';
export const ACL_SNIPPET = 'pm.elastic-report';

export const DATA_VIEWS_COLLECTION = 'esReportDataViews';
export const REPORTS_COLLECTION = 'esReports';
export const SERVICE_RESOURCE = 'esReportService';

export const MCP_SERVER_NAME = 'elastic-report';
export const MCP_RESOURCE_NAME = 'elastic-report-mcp';
export const MCP_RELATIVE_PATH = '/elastic-report-mcp';

export const HIGHLIGHT_PRE_TAG = '__ES_HL_START__';
export const HIGHLIGHT_POST_TAG = '__ES_HL_END__';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_UI_PAGE_SIZE = 200;
export const MAX_MCP_PREVIEW_SIZE = 20;
export const MAX_RESULT_WINDOW = 10000;
export const MAX_TERMS_BUCKETS = 50;
export const MAX_SPLIT_SERIES = 10;

export const DEFAULT_MAX_EXPORT_ROWS = 50000;
export const EXPORT_BATCH_SIZE = 500;

export const WORKFLOW_GROUP_KEY = 'elastic-report';
export const WORKFLOW_INSTRUCTION_TYPE = 'elastic-report-query';
