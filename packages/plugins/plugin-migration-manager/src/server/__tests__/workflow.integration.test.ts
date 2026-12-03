/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { CHANNELS, COLLECTIONS, RUN_DIRECTIONS, RUN_STATUS, WORKFLOW_KEYS } from '../../shared/constants';
import PluginMigrationManagerServer from '../plugin';

async function waitUntil<T>(
  loader: () => Promise<T>,
  predicate: (val: T) => boolean,
  label: string,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await loader();
    if (predicate(val)) {
      return val;
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('MigrationWorkflowService end-to-end (export, direct import, Manual approval & rejection)', () => {
  let app: MockServer;
  let tempDir: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'nb-mig-wf-'));
    process.env.NOCOBASE_STORAGE_PATH = join(tempDir, 'storage');

    app = await getApp({
      acl: true,
      database: { storage: join(tempDir, 'workflow.sqlite') },
      plugins: [
        'error-handler',
        'data-source-main',
        'workflow-manual',
        [PluginMigrationManagerServer, { name: 'plugin-migration-manager' }],
      ],
      skipSupervisor: true,
    });
  });

  afterAll(async () => {
    if (app) {
      await app.destroy();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  test('provisions managed workflows, exports via workflow, and handles approval + rejection import pipelines', async () => {
    const plugin = app.pm.get(PluginMigrationManagerServer) as PluginMigrationManagerServer;
    await plugin.workflowService.provisionManagedWorkflows();

    const wfRepo = app.db.getRepository('workflows');
    const provisionedKeys = [WORKFLOW_KEYS.exportRun, WORKFLOW_KEYS.importDirect, WORKFLOW_KEYS.importApproval];
    for (const key of provisionedKeys) {
      const wf = await wfRepo.findOne({ filter: { key, current: true, enabled: true } });
      expect(wf).toBeTruthy();
    }

    // Create a source collection "mig_tickets" and export it via workflow run
    await app.db.getRepository('collections').create({
      values: { name: 'mig_tickets', title: 'Support Tickets' },
    });
    await app.db.getRepository('fields').create({
      values: { collectionName: 'mig_tickets', name: 'subject', type: 'string', interface: 'input' },
    });

    const exportRun = await plugin.workflowService.enqueueRun({
      title: 'Export Tickets Bundle',
      direction: RUN_DIRECTIONS.export,
      channel: CHANNELS.local,
      selection: { collections: ['mig_tickets'] },
      transportConfig: {
        channel: CHANNELS.local,
        local: { filename: 'tickets-bundle.json' },
      },
    });

    const runsRepo = app.db.getRepository(COLLECTIONS.runs);
    const finishedExport = await waitUntil(
      () => runsRepo.findOne({ filterByTk: exportRun.id as number }),
      (row) => row?.get('status') === RUN_STATUS.completed,
      'export workflow run completion',
    );
    const exportMeta = finishedExport?.get('artifactMeta') as { filename?: string } | null;
    expect(exportMeta?.filename).toBe('tickets-bundle.json');

    // Drop "mig_tickets" collection so we can test importing it back via Approval Workflow!
    await app.db.getRepository('fields').destroy({ filter: { collectionName: 'mig_tickets' } });
    await app.db.getRepository('collections').destroy({ filter: { name: 'mig_tickets' } });

    const rootUser = await app.db.getRepository('users').findOne({ filter: { id: 1 } });
    const rootUserId = Number(rootUser?.get('id') || 1);
    const rootAgent = await app.agent().login(rootUser);

    // 1. Enqueue approval-gated import and REJECT first -> collection must NOT be created
    const rejectedRun = await plugin.workflowService.enqueueRun({
      title: 'Import Tickets (Will Reject)',
      direction: RUN_DIRECTIONS.import,
      channel: CHANNELS.local,
      requireApproval: true,
      approverIds: [rootUserId],
      transportConfig: {
        channel: CHANNELS.local,
        local: { filename: 'tickets-bundle.json' },
      },
    });

    await waitUntil(
      () => runsRepo.findOne({ filterByTk: rejectedRun.id as number }),
      (row) => row?.get('status') === RUN_STATUS.waitingApproval,
      'import run waiting_approval state',
    );

    const manualTasksRepo = app.db.getRepository('workflowManualTasks');
    const rejectTodo = await waitUntil(
      () => manualTasksRepo.findOne({ filter: { userId: rootUserId, status: 0 }, sort: ['-id'] }),
      (row) => Boolean(row),
      'manual todo creation for reject test',
    );

    if (!rejectTodo) {
      throw new Error('Expected pending manual task for reject test');
    }

    const rejectRes = await rootAgent
      .set('X-Role', 'root')
      .resource('workflowManualTasks')
      .submit({
        filterByTk: rejectTodo.get('id') as number,
        values: {
          result: {
            approval: {},
            _: 'reject',
          },
        },
      });
    expect(rejectRes.status).toBe(202);

    await waitUntil(
      () => runsRepo.findOne({ filterByTk: rejectedRun.id as number }),
      (row) => row?.get('status') === RUN_STATUS.rejected,
      'rejected run status update',
    );
    const ticketsAfterReject = await app.db.getRepository('collections').findOne({ filter: { name: 'mig_tickets' } });
    expect(ticketsAfterReject).toBeNull();

    // 2. Enqueue approval-gated import and APPROVE -> collection is created & run completes!
    const approvedRun = await plugin.workflowService.enqueueRun({
      title: 'Import Tickets (Approved)',
      direction: RUN_DIRECTIONS.import,
      channel: CHANNELS.local,
      requireApproval: true,
      approverIds: [rootUserId],
      transportConfig: {
        channel: CHANNELS.local,
        local: { filename: 'tickets-bundle.json' },
      },
    });

    await waitUntil(
      () => runsRepo.findOne({ filterByTk: approvedRun.id as number }),
      (row) => row?.get('status') === RUN_STATUS.waitingApproval,
      'second import run waiting_approval state',
    );

    const approveTodo = await waitUntil(
      () => manualTasksRepo.findOne({ filter: { userId: rootUserId, status: 0 }, sort: ['-id'] }),
      (row) => Boolean(row),
      'manual todo creation for approve test',
    );

    if (!approveTodo) {
      throw new Error('Expected pending manual task for approve test');
    }

    const approveRes = await rootAgent
      .set('X-Role', 'root')
      .resource('workflowManualTasks')
      .submit({
        filterByTk: approveTodo.get('id') as number,
        values: {
          result: {
            approval: {},
            _: 'approve',
          },
        },
      });
    expect(approveRes.status).toBe(202);

    await waitUntil(
      () => runsRepo.findOne({ filterByTk: approvedRun.id as number }),
      (row) => row?.get('status') === RUN_STATUS.completed,
      'approved run completion',
    );

    const restoredTickets = await app.db.getRepository('collections').findOne({ filter: { name: 'mig_tickets' } });
    expect(restoredTickets).toBeTruthy();
  });
});
