/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const CRYPTO_INSTRUCTION_TYPE = 'crypto-toolkit';
export const CRYPTO_ALGORITHMS = ['aes-256-gcm', 'aes-128-gcm', 'aes-256-cbc', 'aes-192-cbc', 'aes-128-cbc'] as const;
export const CRYPTO_DEFAULTS = {
  operation: 'encrypt',
  algorithm: 'aes-256-gcm',
  keySource: 'key',
  keyMode: 'raw',
  keyEncoding: 'base64',
  encoding: 'base64',
  autoParseJson: true,
} as const;

export const WORKFLOW_CRYPTO_DESCRIPTION = 'Encrypt or decrypt text and JSON using an AES key stored on the server.';
export const WORKFLOW_CRYPTO_KEY_HELP =
  'Enter a Crypto Toolkit AES key name or an environment variable name. Secret values are resolved only on the server.';
export const WORKFLOW_CRYPTO_RESULT_HELP =
  'The node returns ciphertext when encrypting, or text/JSON when decrypting. Decrypted results are stored in workflow execution history.';
export const WORKFLOW_CRYPTO_CBC_HELP =
  'CBC is for compatibility with external systems and does not authenticate messages. Prefer GCM for new integrations.';
