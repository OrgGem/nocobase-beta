/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { WorkflowVariableInput, WorkflowVariableTextArea } from '@nocobase/plugin-workflow/client';
import { tExpr } from '@nocobase/flow-engine';
import { CryptoToolkitInstruction as ModernInstruction } from '../client-v2/workflow-instruction';
import { NAMESPACE } from '../client-v2/locale';
import {
  CRYPTO_DEFAULTS,
  MODERN_WORKFLOW_ALGORITHMS,
  WORKFLOW_CRYPTO_CBC_HELP,
  WORKFLOW_CRYPTO_KEY_HELP,
  WORKFLOW_CRYPTO_RESULT_HELP,
} from '../shared/workflow';

const t = (key: string) => tExpr(key, { ns: NAMESPACE });

export class CryptoToolkitInstruction extends ModernInstruction {
  components = { WorkflowVariableInput, WorkflowVariableTextArea };
  fieldset = {
    operation: {
      type: 'string',
      title: t('Operation'),
      'x-decorator': 'FormItem',
      'x-component': 'Select',
      default: CRYPTO_DEFAULTS.operation,
      enum: [
        { value: 'encrypt', label: t('Encrypt') },
        { value: 'decrypt', label: t('Decrypt') },
      ],
    },
    algorithm: {
      type: 'string',
      title: t('Algorithm'),
      'x-decorator': 'FormItem',
      'x-component': 'Select',
      default: CRYPTO_DEFAULTS.algorithm,
      description: t(WORKFLOW_CRYPTO_CBC_HELP),
      enum: MODERN_WORKFLOW_ALGORITHMS.map((value) => ({ value, label: t(value.toUpperCase()) })),
    },
    keySource: {
      type: 'string',
      title: t('Key source'),
      'x-decorator': 'FormItem',
      'x-component': 'Select',
      default: CRYPTO_DEFAULTS.keySource,
      enum: [
        { value: 'key', label: t('Crypto Toolkit key') },
        { value: 'env', label: t('Environment variable') },
      ],
    },
    keyRef: {
      type: 'string',
      title: t('Key reference'),
      'x-decorator': 'FormItem',
      'x-component': 'WorkflowVariableInput',
      'x-component-props': { useTypedConstant: ['string'], nullable: false },
      required: true,
      description: t(WORKFLOW_CRYPTO_KEY_HELP),
    },
    keyMode: {
      type: 'string',
      title: t('Key processing'),
      'x-decorator': 'FormItem',
      'x-component': 'Select',
      default: CRYPTO_DEFAULTS.keyMode,
      enum: [
        { value: 'raw', label: t('Raw key') },
        { value: 'hkdf', label: t('HKDF-SHA256 (recommended for secrets)') },
        { value: 'argon2id', label: t('Argon2id (recommended for passphrases)') },
      ],
      'x-reactions': [{ dependencies: ['keySource'], fulfill: { state: { visible: '{{$deps[0] === "env"}}' } } }],
    },
    keyEncoding: {
      type: 'string',
      title: t('Key encoding'),
      'x-decorator': 'FormItem',
      'x-component': 'Select',
      default: CRYPTO_DEFAULTS.keyEncoding,
      enum: ['base64', 'hex', 'utf8'].map((value) => ({ value, label: t(value) })),
      'x-reactions': [
        {
          dependencies: ['keySource', 'keyMode'],
          fulfill: { state: { visible: '{{$deps[0] === "env" && $deps[1] === "raw"}}' } },
        },
      ],
    },
    aad: {
      type: 'string',
      title: t('Additional Authenticated Data (AAD)'),
      'x-decorator': 'FormItem',
      'x-component': 'WorkflowVariableInput',
      description: t('Optional unencrypted context bound to the authentication tag (e.g. key ID, user ID, protocol).'),
    },
    input: {
      title: t('Input'),
      'x-decorator': 'FormItem',
      'x-component': 'WorkflowVariableTextArea',
      'x-component-props': { autoSize: { minRows: 3, maxRows: 8 } },
      description: t('Text or a workflow variable; maximum 1 MiB.'),
    },
    encoding: {
      type: 'string',
      title: t('Ciphertext encoding'),
      'x-decorator': 'FormItem',
      'x-component': 'Select',
      default: CRYPTO_DEFAULTS.encoding,
      enum: ['base64', 'hex'].map((value) => ({ value, label: t(value) })),
    },
    autoParseJson: {
      type: 'boolean',
      title: t('Auto-parse JSON'),
      'x-decorator': 'FormItem',
      'x-component': 'Checkbox',
      default: CRYPTO_DEFAULTS.autoParseJson,
      description: t(WORKFLOW_CRYPTO_RESULT_HELP),
      'x-reactions': [{ dependencies: ['operation'], fulfill: { state: { visible: '{{$deps[0] === "decrypt"}}' } } }],
    },
  };
}
