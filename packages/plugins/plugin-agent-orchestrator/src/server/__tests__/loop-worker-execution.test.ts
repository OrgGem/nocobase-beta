// SPDX-License-Identifier: Apache-2.0

import type { Database } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { compileHarness } from '../services/HarnessCompiler';
import type { CompiledHarness } from '../services/HarnessCompiler';
import { LoopRunStateMachine } from '../services/LoopRunStateMachine';
import { loopPatternPolicySchema } from '../services/LoopPatternSchema';

type Row = Record<string, unknown>;

type InvokeCall = {
  username: string;
  systemMessage: string;
  prompt: string;
  harness: CompiledHarness;
};

const invokeCalls: InvokeCall[] = [];
const verifyCalls: Array<{ makerSummary: string; makerUsernames: string[] }> = [];
let onInvoke: ((call: InvokeCall) => Promise<void>) | null = null;

vi.mock('../services/PluginAiRuntimeAdapter', () => ({
  PluginAiRuntimeAdapter: class {
    async createConversation() {
      return 'session-1';
    }
    async invoke(input: InvokeCall) {
      invokeCalls.push(input);
      if (onInvoke) await onInvoke(input);
      return { sessionId: 'session-1', messageId: 'message-1', interrupted: [], content: `${input.username} done` };
    }
  },
}));

vi.mock('../services/VerificationService', () => ({
  VerificationService: class {
    async verifyAndFinalize(input: { makerSummary: string; makerUsernames: string[] }) {
      verifyCalls.push({ makerSummary: input.makerSummary, makerUsernames: input.makerUsernames });
      return { verdict: { verdict: 'pass' }, finalStatus: 'succeeded' as const };
    }
  },
}));

const { LoopWorkerService } = await import('../services/LoopWorkerService');

class MemoryRepository {
  private nextId = 1;

  constructor(readonly rows: Row[] = []) {
    this.nextId = rows.reduce((maximum, row) => Math.max(maximum, Number(row.id) || 0), 0) + 1;
  }

  async find(options: Row = {}) {
    const filter = (options.filter as Row | undefined) || {};
    return this.rows.filter((row) =>
      Object.entries(filter).every(([key, value]) => {
        if (value && typeof value === 'object' && Array.isArray((value as Row).$in)) {
          return ((value as Row).$in as unknown[]).includes(row[key]);
        }
        return row[key] === value;
      }),
    );
  }

  async findOne(options: Row) {
    if (options.filterByTk !== undefined) return this.rows.find((row) => row.id === options.filterByTk) || null;
    return (await this.find(options))[0] || null;
  }

  async count(options: Row = {}) {
    return (await this.find(options)).length;
  }

  async create(options: Row) {
    const row = { id: this.nextId++, ...((options.values as Row | undefined) || {}) };
    this.rows.push(row);
    return row;
  }

  async update(options: Row) {
    const values = (options.values as Row | undefined) || {};
    for (const row of this.rows) {
      if (row.id === options.filterByTk) Object.assign(row, values);
    }
  }
}

function harnessSnapshot(allow: string[]) {
  return { effective: compileHarness([{ source: 'test', settings: { tools: { allow } } }]) };
}

const policy = loopPatternPolicySchema.parse({ maxConcurrency: 1 });

function createWorker(run: Row) {
  const repositories = new Map<string, MemoryRepository>([
    [
      'agentLoopControlSettings',
      new MemoryRepository([{ id: 1, key: 'global', state: 'running', acceptNewRuns: true, globalMaxConcurrency: 5 }]),
    ],
    ['agentLoopRuns', new MemoryRepository([{ ...run }])],
    ['agentLoopPatterns', new MemoryRepository([{ id: 1, enabled: true }])],
    ['agentLoopEvents', new MemoryRepository()],
    ['agentLoopSteps', new MemoryRepository()],
    ['aiMessages', new MemoryRepository()],
    ['agentLoopUsageBuckets', new MemoryRepository()],
    ['agentLoopCircuitStates', new MemoryRepository()],
    ['agentLoopPathLocks', new MemoryRepository()],
    ['agentLoopArtifacts', new MemoryRepository()],
  ]);
  const database = {
    getRepository(name: string) {
      const repository = repositories.get(name);
      if (!repository) throw new Error(`Unexpected repository ${name}`);
      return repository;
    },
    sequelize: {
      transaction<T>(callback: (value: { LOCK: { UPDATE: string } }) => Promise<T>) {
        return callback({ LOCK: { UPDATE: 'UPDATE' } });
      },
    },
  };
  const app = {
    name: 'test',
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    lockManager: { runExclusive: <T>(_key: string, operation: () => Promise<T>) => operation() },
  };
  const worker = new LoopWorkerService(app as unknown as Application, database as unknown as Database);
  return { repositories, worker: worker as unknown as WorkerInternals, service: worker, database };
}

type WorkerInternals = {
  execute(claimed: { run: Row; leaseToken: string; leaseUntil: Date }): Promise<void>;
  heartbeat(runId: number, leaseToken: string): Promise<void>;
};

function claimedRun(run: Row) {
  return { run, leaseToken: 'worker-a:lease', leaseUntil: new Date(Date.now() + 60_000) };
}

function baseRun(overrides: Row = {}) {
  return {
    id: 1,
    runtimeVersion: 'control-plane-v2',
    patternId: 1,
    status: 'preparing',
    lockedBy: 'worker-a:lease',
    lockedUntil: new Date(Date.now() + 60_000),
    goal: 'Ship the feature',
    autonomyLevel: 'L1',
    policySnapshot: policy,
    roleBindingsSnapshot: { leader: 'lead', makers: ['maker-one', 'maker-two'], verifier: 'checker' },
    leaderHarnessSnapshot: harnessSnapshot(['readFile']),
    makerHarnessSnapshot: {
      'maker-one': harnessSnapshot(['editFile']),
      'maker-two': harnessSnapshot(['runTests']),
    },
    verifierHarnessSnapshot: harnessSnapshot(['readFile']),
    repositoryKey: '',
    actingOn: [],
    ...overrides,
  };
}

beforeEach(() => {
  invokeCalls.length = 0;
  verifyCalls.length = 0;
  onInvoke = null;
});

describe('LoopWorkerService maker execution', () => {
  it('invokes every maker with its own compiled harness snapshot', async () => {
    const run = baseRun();
    const { worker } = createWorker(run);

    await worker.execute(claimedRun(run));

    // Before the fix the worker went leader -> verifier and `makerHarnessSnapshot` was never read,
    // so per-maker tool grants had no runtime effect at all.
    expect(invokeCalls.map((call) => call.username)).toEqual(['lead', 'maker-one', 'maker-two']);
    expect(invokeCalls[1].harness.tools.allow).toEqual(['editFile']);
    expect(invokeCalls[2].harness.tools.allow).toEqual(['runTests']);
    expect(invokeCalls[1].prompt).toContain('lead done');
  });

  it('aggregates every maker report into the summary handed to the verifier', async () => {
    const run = baseRun();
    const { worker } = createWorker(run);

    await worker.execute(claimedRun(run));

    expect(verifyCalls).toHaveLength(1);
    expect(verifyCalls[0].makerUsernames).toEqual(['maker-one', 'maker-two']);
    expect(verifyCalls[0].makerSummary).toContain('# maker-one');
    expect(verifyCalls[0].makerSummary).toContain('# maker-two');
  });

  it('resumes expired verification after a waiting-lock claim without replaying leader or makers', async () => {
    const makerSummary = '# maker-one\nSaved implementation report';
    const run = baseRun({
      status: 'verifying',
      finalAnswer: makerSummary,
      lockedBy: 'expired-worker:lease',
      lockedUntil: new Date(Date.now() - 60_000),
      repositoryKey: 'repo',
      actingOn: ['src/**'],
    });
    const { database, repositories, worker } = createWorker(run);
    const pathLocks = repositories.get('agentLoopPathLocks');
    if (!pathLocks) throw new Error('agentLoopPathLocks repository missing');
    await pathLocks.create({
      values: {
        runId: 99,
        repositoryKey: 'repo',
        owner: 'another-run:lease',
        paths: ['src/**'],
        status: 'held',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const stateMachine = new LoopRunStateMachine(database as unknown as Database);

    const firstClaim = await stateMachine.claimNext('worker-a', 30_000);
    if (!firstClaim) throw new Error('Expected the expired verifying run to be reclaimed');
    expect(firstClaim.run.resumeContext).toEqual({ kind: 'verification_lease_recovery', makerSummary });
    await worker.execute(firstClaim);
    expect(repositories.get('agentLoopRuns')?.rows[0]).toMatchObject({ status: 'waiting_lock' });
    expect(repositories.get('agentLoopRuns')?.rows[0].resumeContext).toEqual({
      kind: 'verification_lease_recovery',
      makerSummary,
    });

    const blocker = pathLocks.rows.find((row) => row.runId === 99);
    if (!blocker) throw new Error('Expected the seeded path blocker');
    await pathLocks.update({ filterByTk: blocker.id, values: { status: 'released' } });

    const resumedClaim = await stateMachine.claimNext('worker-b', 30_000);
    if (!resumedClaim) throw new Error('Expected the waiting-lock recovery run to be claimed');
    expect(resumedClaim.run.resumeContext).toEqual({ kind: 'verification_lease_recovery', makerSummary });
    await worker.execute(resumedClaim);

    expect(invokeCalls).toHaveLength(0);
    expect(verifyCalls).toEqual([{ makerSummary, makerUsernames: ['maker-one', 'maker-two'] }]);
    // The mocked verifier records the input but does not perform VerificationService's final transition.
    expect(repositories.get('agentLoopRuns')?.rows[0]).toMatchObject({ status: 'verifying', resumeContext: null });
  });

  it('fails the run when a bound maker has no harness snapshot', async () => {
    const run = baseRun({ makerHarnessSnapshot: { 'maker-one': harnessSnapshot(['editFile']) } });
    const { repositories, worker } = createWorker(run);

    await worker.execute(claimedRun(run));

    // A missing snapshot must not silently skip the maker: that would run the loop with fewer
    // participants than the pattern declared.
    expect(repositories.get('agentLoopRuns')?.rows[0].status).toBe('failed');
    expect(String(repositories.get('agentLoopRuns')?.rows[0].summary)).toContain('maker-two');
    expect(verifyCalls).toHaveLength(0);
  });
});

describe('LoopWorkerService path lock lifecycle', () => {
  it('renews the path lock on the same beat as the worker lease', async () => {
    const run = baseRun({ repositoryKey: 'repo', actingOn: ['src/a/**'] });
    const { repositories, worker } = createWorker(run);
    const renewedAt: Array<string | undefined> = [];

    onInvoke = async () => {
      const before = repositories.get('agentLoopPathLocks')?.rows[0];
      await worker.heartbeat(1, 'worker-a:lease');
      const after = repositories.get('agentLoopPathLocks')?.rows[0];
      renewedAt.push(String(after?.expiresAt));
      expect(String(after?.expiresAt)).not.toBe(String(before?.expiresAt));
      onInvoke = null;
    };

    await worker.execute(claimedRun(run));

    // The lock TTL is longer than the lease, but a run can outlive it. Without renewal the lock
    // lapses mid-run and another run becomes free to take the same paths.
    expect(renewedAt).toHaveLength(1);
    expect(repositories.get('agentLoopPathLocks')?.rows[0]).toMatchObject({ status: 'released' });
  });

  it('releases only the lock this worker still owns', async () => {
    const run = baseRun({ repositoryKey: 'repo', actingOn: ['src/a/**'] });
    const { repositories, worker } = createWorker(run);

    onInvoke = async () => {
      // Another worker reclaimed the run and re-took the lock while this one was mid-invocation.
      const lock = repositories.get('agentLoopPathLocks')?.rows[0];
      if (lock) lock.owner = 'worker-b:lease';
      onInvoke = null;
    };

    await worker.execute(claimedRun(run));

    expect(repositories.get('agentLoopPathLocks')?.rows[0]).toMatchObject({ status: 'held', owner: 'worker-b:lease' });
  });
});

describe('LoopWorkerService tool loop guard', () => {
  function seedIdenticalCalls(repositories: Map<string, MemoryRepository>, count: number) {
    const messages = repositories.get('aiMessages');
    if (!messages) throw new Error('aiMessages repository missing');
    onInvoke = async (call) => {
      if (call.username !== 'lead') return;
      for (let index = 0; index < count; index += 1) {
        await messages.create({
          values: {
            sessionId: 'session-1',
            role: 'assistant',
            toolCalls: [{ id: `call-${index}`, name: 'searchDocs', args: { query: 'loop' } }],
          },
        });
      }
      onInvoke = null;
    };
  }

  it('warns later prompts and records one guard step at the warn threshold', async () => {
    const run = baseRun();
    const { repositories, worker } = createWorker(run);
    seedIdenticalCalls(repositories, 3);

    await worker.execute(claimedRun(run));

    const makerPrompt = invokeCalls[1]?.prompt || '';
    expect(makerPrompt).toContain('<tool_loop_warning>');
    expect(makerPrompt).toContain('searchDocs');

    const guardSteps = (repositories.get('agentLoopSteps')?.rows || []).filter((step) => step.kind === 'guard');
    // Recorded once on first observation; later passes see the same signature and skip it.
    expect(guardSteps).toHaveLength(1);
    expect(guardSteps[0]).toMatchObject({ type: 'tool_loop', toolName: 'searchDocs', role: 'leader' });

    const loopEvents = (repositories.get('agentLoopEvents')?.rows || []).filter(
      (event) => event.type === 'tool_loop_detected',
    );
    expect(loopEvents).toHaveLength(1);

    // A warning alone must not stop the run.
    expect(invokeCalls.map((call) => call.username)).toEqual(['lead', 'maker-one', 'maker-two']);
    expect(verifyCalls).toHaveLength(1);
    expect(repositories.get('agentLoopRuns')?.rows[0].status).toBe('verifying');
  });

  it('blocks the run at the block threshold before any further pass', async () => {
    const run = baseRun();
    const { repositories, worker } = createWorker(run);
    seedIdenticalCalls(repositories, 5);

    await worker.execute(claimedRun(run));

    expect(invokeCalls.map((call) => call.username)).toEqual(['lead']);
    expect(verifyCalls).toHaveLength(0);
    expect(repositories.get('agentLoopRuns')?.rows[0]).toMatchObject({ status: 'blocked' });
    expect(String(repositories.get('agentLoopRuns')?.rows[0].blockedReason)).toContain('searchDocs');
  });

  it('escalates the run to a human at the escalate threshold', async () => {
    const run = baseRun();
    const { repositories, worker } = createWorker(run);
    seedIdenticalCalls(repositories, 8);

    await worker.execute(claimedRun(run));

    expect(invokeCalls.map((call) => call.username)).toEqual(['lead']);
    expect(verifyCalls).toHaveLength(0);
    expect(repositories.get('agentLoopRuns')?.rows[0]).toMatchObject({ status: 'waiting_human' });
    expect(String(repositories.get('agentLoopRuns')?.rows[0].escalationReason)).toContain('searchDocs');
  });
});

describe('loop worker shutdown', () => {
  it('waits for the approval sweep and does not claim work after stop', async () => {
    vi.useFakeTimers();
    const { service } = createWorker(baseRun());
    const internals = service as unknown as { stateMachine: LoopRunStateMachine; app: Application };
    internals.app.serving = () => true;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sweep = vi.spyOn(internals.stateMachine, 'expireOverdueApprovals').mockImplementation(async () => {
      await gate;
      return 0;
    });
    const claim = vi.spyOn(internals.stateMachine, 'claimNext').mockResolvedValue(null);
    try {
      service.start();
      vi.advanceTimersByTime(3000);
      expect(sweep).toHaveBeenCalledOnce();
      let stopped = false;
      const stopping = service.stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(stopped).toBe(false);
      release();
      await stopping;
      await vi.advanceTimersByTimeAsync(6000);
      expect(claim).not.toHaveBeenCalled();
      expect(sweep).toHaveBeenCalledOnce();
    } finally {
      release();
      await service.stop();
      vi.useRealTimers();
    }
  });

  it('releases a run claimed while shutdown was waiting without invoking an agent', async () => {
    const { service } = createWorker(baseRun());
    const internals = service as unknown as {
      stateMachine: LoopRunStateMachine;
      running: boolean;
      draining: Promise<void>;
      poll(): Promise<void>;
    };
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(internals.stateMachine, 'expireOverdueApprovals').mockResolvedValue(0);
    const claim = vi.spyOn(internals.stateMachine, 'claimNext').mockImplementation(async () => {
      await gate;
      return claimedRun(baseRun()) as Awaited<ReturnType<LoopRunStateMachine['claimNext']>>;
    });
    const releaseLease = vi.spyOn(internals.stateMachine, 'releaseLease').mockResolvedValue(undefined);
    internals.running = true;
    internals.draining = internals.poll();
    await vi.waitFor(() => expect(claim).toHaveBeenCalledOnce());
    const stopping = service.stop();
    release();
    await stopping;
    expect(releaseLease).toHaveBeenCalledWith(1, 'worker-a:lease');
    expect(invokeCalls).toEqual([]);
  });
});
