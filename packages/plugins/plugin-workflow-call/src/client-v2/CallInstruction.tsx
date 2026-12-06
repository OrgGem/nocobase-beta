/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { ApartmentOutlined } from '@ant-design/icons';
import { Instruction } from '@nocobase/plugin-workflow/client-v2';
import { CALL_WORKFLOW, NAMESPACE } from '../common';

export class CallInstruction extends Instruction {
  type = CALL_WORKFLOW;
  group = 'control';
  title = `{{t("Call workflow", { ns: "${NAMESPACE}" })}}`;
  description = `{{t("Run a synchronous workflow and use its Output in the next node.", { ns: "${NAMESPACE}" })}}`;
  icon = (<ApartmentOutlined />);
  PresetFieldsetLoader = () => import('./CallFields').then((module) => ({ default: module.CallPreset }));
  FieldsetLoader = () => import('./CallFields');

  useVariables(node: { key: string; title?: string }) {
    return { value: node.key, label: node.title || node.key };
  }
}
