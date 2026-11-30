/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomBytes } from 'crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import WorkflowPlugin, { JOB_STATUS, type WorkflowModel } from '@nocobase/plugin-workflow';
import { getApp } from '@nocobase/plugin-workflow-test';
import { CRYPTO_INSTRUCTION_TYPE } from '../../shared/workflow';

let app: Awaited<ReturnType<typeof getApp>>;
let plugin: WorkflowPlugin;
const envName = 'CRYPTO_WORKFLOW_INTEGRATION_TEST';
const previousSecret = process.env[envName];

beforeAll(async () => {
  process.env[envName] = randomBytes(32).toString('base64');
  app = await getApp({ plugins: ['plugin-crypto-toolkit'] });
  plugin = app.pm.get<WorkflowPlugin>('workflow');
}, 300000);

afterAll(async () => {
  await app?.destroy();
  if (previousSecret === undefined) delete process.env[envName];
  else process.env[envName] = previousSecret;
});

it('runs encrypt → decrypt → output through the real workflow processor', async () => {
  expect(plugin.instructions.get(CRYPTO_INSTRUCTION_TYPE)).toBeTruthy();
  const workflow = (await app.db
    .getRepository('workflows')
    .create({ values: { type: 'syncTrigger', enabled: true } })) as WorkflowModel;
  const config = { keySource: 'env', keyRef: envName };
  const encrypt = await workflow.createNode({
    type: CRYPTO_INSTRUCTION_TYPE,
    config: { ...config, input: '{{$context.payload}}' },
  });
  const decrypt = await workflow.createNode({
    type: CRYPTO_INSTRUCTION_TYPE,
    upstreamId: encrypt.id,
    config: { ...config, operation: 'decrypt', input: `{{$jobsMapByNodeKey.${encrypt.key}}}` },
  });
  await encrypt.update({ downstreamId: decrypt.id });
  const output = await workflow.createNode({
    type: 'output',
    upstreamId: decrypt.id,
    config: { value: `{{$jobsMapByNodeKey.${decrypt.key}.id}}` },
  });
  await decrypt.update({ downstreamId: output.id });
  await plugin.trigger(workflow, { payload: { id: 42, text: 'Xin chào' } });
  const [execution] = await workflow.getExecutions();
  expect(execution.output).toBe(42);
  const jobs = await execution.getJobs({ order: [['id', 'ASC']] });
  expect(jobs).toHaveLength(3);
  expect(jobs.every((job) => job.status === JOB_STATUS.RESOLVED)).toBe(true);
  expect(jobs[1].result).toEqual({ id: 42, text: 'Xin chào' });
  expect(JSON.stringify(jobs)).not.toContain(process.env[envName]);
});

it('persists an error job and stops downstream execution for invalid ciphertext', async () => {
  const workflow = (await app.db
    .getRepository('workflows')
    .create({ values: { type: 'syncTrigger', enabled: true } })) as WorkflowModel;
  const decrypt = await workflow.createNode({
    type: CRYPTO_INSTRUCTION_TYPE,
    config: { keySource: 'env', keyRef: envName, operation: 'decrypt', input: 'invalid ciphertext' },
  });
  const output = await workflow.createNode({
    type: 'output',
    upstreamId: decrypt.id,
    config: { value: 'must not run' },
  });
  await decrypt.update({ downstreamId: output.id });
  await plugin.trigger(workflow, {});
  const [execution] = await workflow.getExecutions();
  const jobs = await execution.getJobs();
  expect(jobs).toHaveLength(1);
  expect(jobs[0].status).toBe(JOB_STATUS.ERROR);
  expect(jobs[0].result).toHaveProperty('error');
});
