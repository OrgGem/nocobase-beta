/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type Application from '@nocobase/server';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  runnerFeatures,
  type RunnerFeature,
  type RunnerHistory,
  type RunnerSnapshot,
} from '../../shared/sandbox-runner';
import type { NodeRole } from '../utils/node';

type SkillHubNodeStatus =
  | 'workflow-not-served'
  | 'plugins-missing'
  | 'runner-unconfigured'
  | 'runner-unreachable'
  | 'runner-reachable';

export interface SkillHubNodeCheck {
  nodeId: string;
  status: SkillHubNodeStatus | 'unknown';
}

export async function checkLocalRunner(app: Application, role: NodeRole) {
  const workflow = app.pm.get<WorkflowPlugin>('workflow');
  const servesWorkflow = Boolean(workflow?.serving());
  const sandbox = app.pm.get('plugin-ai-sandbox');
  const features: RunnerFeature[] = [];
  if (servesWorkflow && workflow.instructions.get('ai-sandbox')) features.push('Workflow AI Sandbox');
  if (
    role === 'app' &&
    sandbox &&
    'runCode' in sandbox &&
    typeof sandbox.runCode === 'function' &&
    app.pm.get('plugin-agent-orchestrator')
  )
    features.push('Orchestrator Code Mode');
  if (
    servesWorkflow &&
    workflow.instructions.get('skill-hub-sandbox') &&
    sandbox &&
    'runSkill' in sandbox &&
    typeof sandbox.runSkill === 'function'
  )
    features.push('Skill Hub');

  const runner: RunnerSnapshot = {
    tokenConfigured: Boolean(process.env.AI_SANDBOX_RUNNER_TOKEN),
    features,
    connection: features.length ? await checkBroker() : 'Not used on this node',
  };
  let skillHub: SkillHubNodeStatus = 'workflow-not-served';
  if (servesWorkflow) {
    if (!features.includes('Skill Hub')) skillHub = 'plugins-missing';
    else if (!runner.tokenConfigured || runner.connection === 'Invalid or missing URL')
      skillHub = 'runner-unconfigured';
    else skillHub = runner.connection === 'Broker reachable' ? 'runner-reachable' : 'runner-unreachable';
  }
  return { runner, skillHub };
}

async function checkBroker(): Promise<RunnerSnapshot['connection']> {
  const runnerUrl = process.env.AI_SANDBOX_RUNNER_URL;
  if (!runnerUrl) return 'Invalid or missing URL';
  let url: URL;
  try {
    url = new URL(runnerUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return 'Invalid or missing URL';
    }
  } catch {
    return 'Invalid or missing URL';
  }
  url.pathname = url.pathname.replace(/\/$/, '') + '/health';
  try {
    // The broker exposes an unauthenticated liveness check. Never dispatch work or copy credentials into a report.
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (response.ok) {
      const health: unknown = await response.json();
      if (health && typeof health === 'object' && 'ok' in health && health.ok === true) return 'Broker reachable';
    }
  } catch {
    // A timeout, connection failure or unexpected payload all mean this node could not verify broker health.
  }
  return 'Broker unreachable';
}

export function getRunnerHistory(app: Application): Promise<RunnerHistory[]> {
  return Promise.all(
    runnerFeatures.map(async (feature): Promise<RunnerHistory> => {
      const codeMode = feature === 'Orchestrator Code Mode';
      const collection = codeMode ? 'agentCodeModeExecutions' : 'jobs';
      const timestamp = codeMode ? 'endedAt' : 'updatedAt';
      // Both workflow instructions resolve their own job only after execution succeeds.
      const filter = codeMode
        ? { status: 'success', endedAt: { $ne: null } }
        : { status: 1, 'node.type': feature === 'Skill Hub' ? 'skill-hub-sandbox' : 'ai-sandbox' };
      try {
        if (!app.db.hasCollection(collection)) return { feature, status: 'History unavailable' };
        const row = await app.db
          .getRepository(collection)
          .findOne({ fields: [timestamp], filter, sort: ['-' + timestamp] });
        if (!row) return { feature, status: 'No success recorded' };
        const value = row.get(timestamp);
        if (!(value instanceof Date) && typeof value !== 'string') return { feature, status: 'History unavailable' };
        return { feature, status: 'Success recorded', lastSuccessAt: new Date(value).toISOString() };
      } catch {
        return { feature, status: 'History unavailable' };
      }
    }),
  );
}

export function getSkillHubFindings(
  nodes: SkillHubNodeCheck[],
  pending: number | null,
  sharedRunnerNodes = new Set<string>(),
) {
  const findings: Array<{ level: 'warning'; code: string; message: string; nodeIds?: string[] }> = [];
  const waiting = (pending ?? 0) > 0;
  if (waiting && nodes.every(({ status }) => status === 'workflow-not-served' || status === 'unknown')) {
    const incomplete = !nodes.length || nodes.some(({ status }) => status === 'unknown');
    findings.push(
      incomplete
        ? {
            level: 'warning',
            code: 'skill_workflow_worker_unverified',
            message:
              'Skill Hub executions are pending. Collect an up-to-date Doctor snapshot from the nodes serving workflow:process.',
          }
        : {
            level: 'warning',
            code: 'skill_workflow_worker_missing',
            message:
              'Skill Hub executions are pending. Enable Workflow on a running node that serves workflow:process.',
          },
    );
  }
  const problems = [
    [
      'plugins-missing',
      'skill_workflow_plugins_missing',
      'Enable compatible Agent Orchestrator and AI Sandbox plugins on the listed workflow workers.',
    ],
    [
      'runner-unconfigured',
      'skill_runner_unconfigured',
      'Configure AI_SANDBOX_RUNNER_URL and AI_SANDBOX_RUNNER_TOKEN on the listed workflow workers.',
    ],
    [
      'runner-unreachable',
      'skill_runner_unreachable',
      'The listed workflow workers could not reach a healthy AI Sandbox runner. Check the runner service, URL and network connection.',
    ],
  ] as const;
  for (const [status, code, message] of problems) {
    const nodeIds = nodes
      .filter((node) => node.status === status && (status === 'plugins-missing' || !sharedRunnerNodes.has(node.nodeId)))
      .map((node) => node.nodeId);
    if (nodeIds.length && (waiting || status === 'runner-unreachable')) {
      findings.push({ level: 'warning', code, message, nodeIds });
    }
  }
  return findings;
}
