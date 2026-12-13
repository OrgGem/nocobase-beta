// SPDX-License-Identifier: Apache-2.0

/**
 * UiPath AI Tools
 *
 * Optional tools for NocoBase AI plugin integration.
 * Enables AI agents to query job status, logs, and queue backlog.
 */

import type { ToolsOptions } from '@nocobase/ai';
import { buildGuidEqualsFilter, escapeODataString } from '../utils/odata';

export function createUiPathTools(getApiClient: (instanceId?: number) => Promise<any>): ToolsOptions[] {
  return [
    {
      scope: 'GENERAL',
      execution: 'backend',
      defaultPermission: 'ASK',
      introduction: {
        title: 'UiPath: Get Failed Jobs',
        about: 'List recent failed/faulted jobs from UiPath Orchestrator.',
      },
      definition: {
        name: 'uipath_get_failed_jobs',
        description:
          'Get recent failed (Faulted/Stopped) jobs from UiPath Orchestrator. Use when user asks about job failures or errors.',
        schema: {
          type: 'object',
          properties: {
            top: { type: 'number', description: 'Max results (default 10)' },
            instanceId: { type: 'number', description: 'Optional instance ID' },
          },
        },
      },
      invoke: async (_ctx, args) => {
        const client = await getApiClient(args.instanceId);
        const data = await client.get('/odata/Jobs', {
          query: {
            $filter: "State eq 'Faulted' or State eq 'Stopped'",
            $top: args.top || 10,
            $orderby: 'CreationTime desc',
            $select: 'Id,Key,State,ReleaseName,Info,StartTime,EndTime,HostMachineName',
          },
        });
        return { status: 'success', content: JSON.stringify(data.value || []) };
      },
    },
    {
      scope: 'GENERAL',
      execution: 'backend',
      defaultPermission: 'ASK',
      introduction: {
        title: 'UiPath: Summarize Robot Logs',
        about: 'Get error robot logs for a specific job or time range.',
      },
      definition: {
        name: 'uipath_summarize_logs',
        description: 'Get error/warning robot logs. Use when user asks about robot errors or wants to debug a job.',
        schema: {
          type: 'object',
          properties: {
            jobKey: { type: 'string', description: 'Optional job key to filter logs' },
            level: { type: 'string', description: 'Log level filter (Error, Warn, Info)' },
            top: { type: 'number', description: 'Max results (default 20)' },
            instanceId: { type: 'number', description: 'Optional instance ID' },
          },
        },
      },
      invoke: async (_ctx, args) => {
        const client = await getApiClient(args.instanceId);
        const filters: string[] = [];
        const jobKeyClause = args.jobKey ? buildGuidEqualsFilter('JobKey', args.jobKey) : undefined;
        if (jobKeyClause) filters.push(jobKeyClause);
        if (args.level) filters.push(`Level eq '${escapeODataString(args.level)}'`);
        if (filters.length === 0) filters.push("Level eq 'Error'");
        const data = await client.get('/odata/RobotLogs', {
          query: {
            $filter: filters.join(' and '),
            $top: args.top || 20,
            $orderby: 'TimeStamp desc',
          },
        });
        return { status: 'success', content: JSON.stringify(data.value || []) };
      },
    },
    {
      scope: 'GENERAL',
      execution: 'backend',
      defaultPermission: 'ASK',
      introduction: {
        title: 'UiPath: Queue Backlog',
        about: 'Check queue item backlog and failed transactions.',
      },
      definition: {
        name: 'uipath_queue_backlog',
        description:
          'Get queue items with status New/InProgress/Failed. Use when user asks about queue health or transaction failures.',
        schema: {
          type: 'object',
          properties: {
            status: { type: 'string', description: 'Filter status (New, InProgress, Failed)' },
            top: { type: 'number', description: 'Max results (default 20)' },
            instanceId: { type: 'number', description: 'Optional instance ID' },
          },
        },
      },
      invoke: async (_ctx, args) => {
        const client = await getApiClient(args.instanceId);
        const status = args.status || 'Failed';
        const data = await client.get('/odata/QueueItems', {
          query: {
            $filter: `Status eq '${escapeODataString(status)}'`,
            $top: args.top || 20,
            $orderby: 'CreationTime desc',
          },
        });
        return { status: 'success', content: JSON.stringify(data.value || []) };
      },
    },
  ];
}
