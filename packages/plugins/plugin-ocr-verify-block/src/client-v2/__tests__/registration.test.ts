/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createMockClient } from '@nocobase/client-v2';
import Workflow, * as runtime from '@nocobase/plugin-workflow/client-v2';
import Manual from '@nocobase/plugin-workflow-manual/client-v2';
import OcrPlugin from '../plugin';
import { OcrVerifyBlockModel } from '../block/OcrVerifyBlockModel';
import { OUTPUT_FIELDS } from '../../shared/workflow';

it.each([true, false])('registers the block, node and manual detail when OCR loads first = %s', async (ocrFirst) => {
  const app = createMockClient();
  app.requirejs.define('@nocobase/plugin-workflow/client-v2', () => runtime);
  await app.pm.add(Workflow, { name: 'workflow' });
  const workflow = app.pm.get(Workflow);
  await app.pm.add(Manual, { name: 'workflow-manual' });
  const manual = app.pm.get(Manual);
  await app.pm.add(OcrPlugin, { name: 'plugin-ocr-verify-block' });
  const ocr = app.pm.get(OcrPlugin);
  if (ocrFirst) await ocr.load();
  await manual.load();
  const original = workflow.taskTypes.get('manual').Detail;
  if (ocrFirst) app.eventBus.dispatchEvent(new Event('plugin:workflow-manual:loaded'));
  else await ocr.load();
  expect(app.flowEngine.getModelClass('OcrVerifyBlockModel')).toBe(OcrVerifyBlockModel);
  expect(workflow.taskTypes.get('manual').Detail).not.toBe(original);
  const node = workflow.getInstruction('ocr-verify');
  expect(node.async).toBe(true);
  const fields = await node.FieldsetLoader();
  expect(typeof fields.default).toBe('function');
  expect(node.useVariables({ key: 'review', title: 'Review' }).children.map((option) => option.value)).toEqual(
    OUTPUT_FIELDS,
  );
});

it('registers the page block when workflow is absent', async () => {
  const app = createMockClient();
  await app.pm.add(OcrPlugin);
  const plugin = app.pm.get(OcrPlugin);
  await plugin.load();
  expect(app.flowEngine.getModelClass('OcrVerifyBlockModel')).toBe(OcrVerifyBlockModel);
});
