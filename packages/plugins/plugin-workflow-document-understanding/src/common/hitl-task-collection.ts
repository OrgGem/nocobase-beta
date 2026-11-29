// SPDX-License-Identifier: Apache-2.0

import { name } from '../locale/namespace';

export const DU_HITL_TASK_TYPE = 'du-hitl';

export const duHitlTaskCollection = {
  name: 'workflowDocumentUnderstanding',
  title: `{{t("Document Understanding approvals", { ns: "${name}" })}}`,
  hidden: true,
  filterTargetKey: 'id',
  titleField: 'title',
  fields: [
    {
      name: 'id',
      type: 'bigInt',
      primaryKey: true,
      interface: 'id',
      uiSchema: { type: 'number', title: '{{t("ID")}}', 'x-component': 'InputNumber' },
    },
    {
      name: 'title',
      type: 'string',
      interface: 'input',
      uiSchema: {
        type: 'string',
        title: `{{t("Approval task", { ns: "${name}" })}}`,
        'x-component': 'Input',
      },
    },
    {
      name: 'operationId',
      type: 'string',
      interface: 'input',
      uiSchema: {
        type: 'string',
        title: `{{t("Operation ID", { ns: "${name}" })}}`,
        'x-component': 'Input',
      },
    },
    {
      name: 'executionId',
      type: 'bigInt',
      interface: 'integer',
      uiSchema: {
        type: 'number',
        title: `{{t("Execution ID", { ns: "${name}" })}}`,
        'x-component': 'InputNumber',
      },
    },
  ],
};
