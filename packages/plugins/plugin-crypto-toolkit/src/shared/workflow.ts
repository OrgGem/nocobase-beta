/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const CRYPTO_INSTRUCTION_TYPE = 'crypto-toolkit';
/** Legacy + modern symmetric AES algorithms retained for existing saved workflow compatibility. */
export const CRYPTO_ALGORITHMS = ['aes-256-gcm', 'aes-128-gcm', 'aes-256-cbc', 'aes-192-cbc', 'aes-128-cbc'] as const;
/** Recommended modern AEAD algorithms offered for new workflow nodes. */
export const MODERN_WORKFLOW_ALGORITHMS = ['aes-256-gcm', 'chacha20-poly1305'] as const;
/** Full set of algorithms accepted by the server workflow executor. */
export const ALL_WORKFLOW_ALGORITHMS = [...CRYPTO_ALGORITHMS, 'chacha20-poly1305'] as const;
/** Recommended key derivation modes for environment secrets (replaces raw SHA-256). */
export const MODERN_WORKFLOW_KEY_MODES = ['raw', 'hkdf', 'argon2id'] as const;
export const ALL_WORKFLOW_KEY_MODES = ['raw', 'hkdf', 'argon2id', 'hash'] as const;

export const CRYPTO_DEFAULTS = {
  operation: 'encrypt',
  algorithm: 'aes-256-gcm',
  keySource: 'key',
  keyMode: 'raw',
  keyEncoding: 'base64',
  encoding: 'base64',
  autoParseJson: true,
} as const;

export const WORKFLOW_CRYPTO_DESCRIPTION =
  'Encrypt or decrypt text and JSON using modern AEAD (AES-256-GCM or ChaCha20-Poly1305) with a server-side key.';
export const WORKFLOW_CRYPTO_KEY_HELP =
  'Enter a Crypto Toolkit symmetric key name or an environment variable name. Secret values are resolved only on the server.';
export const WORKFLOW_CRYPTO_RESULT_HELP =
  'The node returns authenticated ciphertext (iv:tag:ciphertext) when encrypting, or text/JSON when decrypting. Decrypted results are stored in workflow execution history.';
export const WORKFLOW_CRYPTO_CBC_HELP =
  'CBC is for compatibility with external systems and does not authenticate messages. Prefer AES-256-GCM or ChaCha20-Poly1305 for new integrations.';
