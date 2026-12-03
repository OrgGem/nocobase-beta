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
import { checkLocalRunner, getSkillHubFindings } from '../services/skill-hub-diagnostics';

function workflowNode(servesWorkflow: boolean, hasInstruction = true) {
  const plugins = new Map<string, unknown>([
    [
      'workflow',
      {
        serving: () => servesWorkflow,
        instructions: new Map(
          hasInstruction
            ? [
                ['skill-hub-sandbox', {}],
                ['ai-sandbox', {}],
              ]
            : [],
        ),
      },
    ],
    ['plugin-ai-sandbox', { runSkill: vi.fn(), runCode: vi.fn() }],
    ['plugin-agent-orchestrator', {}],
  ]);
  return { pm: plugins } as unknown as Application;
}

describe('Skill Hub diagnostics', () => {
  const request = vi.fn();
  beforeEach(() => {
    request.mockReset();
    vi.stubGlobal('fetch', request);
    vi.stubEnv('AI_SANDBOX_RUNNER_URL', 'https://runner.internal/broker/');
    vi.stubEnv('AI_SANDBOX_RUNNER_TOKEN', 'local-diagnostic-test-token');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('checks broker health from a workflow worker without sending its token', async () => {
    request.mockResolvedValue(new Response('{"ok":true}'));
    expect(await checkLocalRunner(workflowNode(true), 'worker')).toEqual({
      skillHub: 'runner-reachable',
      runner: { connection: 'Broker reachable', tokenConfigured: true, features: ['Workflow AI Sandbox', 'Skill Hub'] },
    });
    expect(request).toHaveBeenCalledTimes(1);
    const [url, options] = request.mock.calls[0];
    expect(url.href).toBe('https://runner.internal/broker/health');
    expect(options).toEqual({ redirect: 'error', signal: expect.any(AbortSignal) });
  });

  it('ignores legacy sandbox labels and identifies missing instruction or runner settings before probing', async () => {
    vi.stubEnv('SKILL_HUB_SANDBOX', 'true');
    expect((await checkLocalRunner(workflowNode(false), 'worker')).skillHub).toBe('workflow-not-served');
    expect((await checkLocalRunner(workflowNode(true, false), 'worker')).skillHub).toBe('plugins-missing');
    vi.stubEnv('AI_SANDBOX_RUNNER_URL', 'https://user:password@runner.internal');
    expect((await checkLocalRunner(workflowNode(true), 'worker')).skillHub).toBe('runner-unconfigured');
    expect(request).not.toHaveBeenCalled();
    vi.stubEnv('AI_SANDBOX_RUNNER_URL', 'https://runner.internal');
    vi.stubEnv('AI_SANDBOX_RUNNER_TOKEN', '');
    request.mockResolvedValue(new Response('{"ok":true}'));
    const probe = await checkLocalRunner(workflowNode(false), 'app');
    expect(probe.runner).toEqual({
      connection: 'Broker reachable',
      tokenConfigured: false,
      features: ['Orchestrator Code Mode'],
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('reports failed connections and unexpected health responses', async () => {
    request.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(new Response('{"ok":false}'));
    expect((await checkLocalRunner(workflowNode(true), 'worker')).skillHub).toBe('runner-unreachable');
    expect((await checkLocalRunner(workflowNode(true), 'worker')).skillHub).toBe('runner-unreachable');
  });

  it('distinguishes absent workflow workers from incomplete or old snapshots', () => {
    expect(getSkillHubFindings([{ nodeId: 'legacy', status: 'workflow-not-served' }], 2)[0].code).toBe(
      'skill_workflow_worker_missing',
    );
    expect(getSkillHubFindings([{ nodeId: 'old', status: 'unknown' }], 2)[0].code).toBe(
      'skill_workflow_worker_unverified',
    );
    expect(getSkillHubFindings([], 0)).toEqual([]);
  });

  it('identifies unhealthy workers even when another worker can reach its runner', () => {
    const nodes = [
      { nodeId: 'a', status: 'runner-reachable' },
      { nodeId: 'b', status: 'runner-unconfigured' },
      { nodeId: 'c', status: 'runner-unreachable' },
      { nodeId: 'd', status: 'plugins-missing' },
    ] as const;
    expect(getSkillHubFindings([...nodes], 1).map(({ code, nodeIds }) => [code, nodeIds])).toEqual([
      ['skill_workflow_plugins_missing', ['d']],
      ['skill_runner_unconfigured', ['b']],
      ['skill_runner_unreachable', ['c']],
    ]);
    expect(getSkillHubFindings([...nodes], 0).map(({ code }) => code)).toEqual(['skill_runner_unreachable']);
  });
});
