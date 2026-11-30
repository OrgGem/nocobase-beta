/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { LockOutlined } from '@ant-design/icons';
import { Instruction } from '@nocobase/plugin-workflow/client-v2';
import { tExpr } from '@nocobase/flow-engine';
import { CRYPTO_DEFAULTS, CRYPTO_INSTRUCTION_TYPE, WORKFLOW_CRYPTO_DESCRIPTION } from '../shared/workflow';
import { NAMESPACE } from './locale';

export class CryptoToolkitInstruction extends Instruction {
  type = CRYPTO_INSTRUCTION_TYPE;
  title = tExpr('Crypto Toolkit: AES', { ns: NAMESPACE });
  description = tExpr(WORKFLOW_CRYPTO_DESCRIPTION, { ns: NAMESPACE });
  group = 'extended';
  icon = (<LockOutlined />);
  testable = true;
  FieldsetLoader = () => import('./components/CryptoWorkflowFields');

  createDefaultConfig() {
    return { ...CRYPTO_DEFAULTS };
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return { value: key, label: title };
  }
}
