/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'cryptoKeys',
  title: 'Crypto Keys',
  indexes: [
    {
      unique: true,
      fields: ['kid'],
    },
    {
      fields: ['keyGroup', 'lifecycleState'],
    },
  ],
  createdBy: true,
  updatedBy: true,
  fields: [
    {
      type: 'string',
      name: 'name',
      allowNull: false,
      unique: true,
      interface: 'input',
      uiSchema: {
        title: 'Name',
        type: 'string',
        'x-component': 'Input',
      },
    },
    {
      type: 'string',
      name: 'kid',
      unique: true,
      interface: 'input',
      uiSchema: {
        title: 'Key ID (kid)',
        type: 'string',
        'x-component': 'Input',
      },
    },
    {
      type: 'string',
      name: 'keyGroup',
      index: true,
      interface: 'input',
      uiSchema: {
        title: 'Key Group',
        type: 'string',
        'x-component': 'Input',
      },
    },
    {
      type: 'integer',
      name: 'version',
      defaultValue: 1,
      interface: 'integer',
      uiSchema: {
        title: 'Version',
        type: 'number',
        'x-component': 'InputNumber',
      },
    },
    {
      type: 'string',
      name: 'lifecycleState',
      defaultValue: 'active',
      interface: 'select',
      uiSchema: {
        title: 'Lifecycle State',
        type: 'string',
        'x-component': 'Select',
        enum: [
          { value: 'active', label: 'Active' },
          { value: 'decrypt-verify-only', label: 'Decrypt / Verify Only (Rotated)' },
          { value: 'retired', label: 'Retired' },
          { value: 'revoked', label: 'Revoked' },
        ],
      },
    },
    {
      type: 'string',
      name: 'displayName',
      interface: 'input',
      uiSchema: {
        title: 'Display Name',
        type: 'string',
        'x-component': 'Input',
      },
    },
    {
      type: 'string',
      name: 'kind',
      allowNull: false,
      interface: 'select',
      uiSchema: {
        title: 'Kind',
        type: 'string',
        'x-component': 'Select',
        enum: [
          { value: 'x25519-mlkem768', label: 'HPKE Hybrid (X25519 + ML-KEM-768 PQC)' },
          { value: 'x25519', label: 'X25519 (Key Exchange / HPKE)' },
          { value: 'ed25519', label: 'Ed25519 (Digital Signature)' },
          { value: 'ecdsa-p256', label: 'ECDSA P-256 (ES256)' },
          { value: 'ecdsa-p384', label: 'ECDSA P-384 (ES384)' },
          { value: 'mldsa65', label: 'ML-DSA-65 (NIST FIPS 204 PQC Signature)' },
          { value: 'ed25519-mldsa65', label: 'Hybrid Signature (Ed25519 + ML-DSA-65 PQC)' },
          { value: 'aes-256', label: 'AES-256-GCM (Symmetric)' },
          { value: 'chacha20-poly1305', label: 'ChaCha20-Poly1305 (Symmetric)' },
          { value: 'rsa-4096', label: 'RSA 4096' },
          { value: 'rsa-3072', label: 'RSA 3072' },
          { value: 'pgp-curve25519', label: 'PGP (Curve25519)' },
          { value: 'pgp-rsa4096', label: 'PGP (RSA 4096)' },
          { value: 'ssh-ed25519', label: 'SSH (Ed25519)' },
          { value: 'ssh-rsa', label: 'SSH (RSA 4096)' },
        ],
      },
    },
    {
      type: 'string',
      name: 'direction',
      allowNull: false,
      defaultValue: 'own',
      interface: 'select',
      uiSchema: {
        title: 'Direction',
        type: 'string',
        'x-component': 'Select',
        enum: [
          { value: 'own', label: 'Own key' },
          { value: 'partner', label: 'Partner key' },
        ],
      },
    },
    {
      type: 'string',
      name: 'purpose',
      defaultValue: 'encrypt',
      interface: 'select',
      uiSchema: {
        title: 'Purpose',
        type: 'string',
        'x-component': 'Select',
        enum: [
          { value: 'encrypt', label: 'Encrypt / Key Encapsulation' },
          { value: 'sign', label: 'Sign / Verify' },
          { value: 'both', label: 'OpenPGP Bundle (Encrypt & Sign)' },
        ],
      },
    },
    {
      type: 'string',
      name: 'fingerprint',
      interface: 'input',
      uiSchema: {
        title: 'Fingerprint (SHA-256)',
        type: 'string',
        'x-component': 'Input',
      },
    },
    {
      type: 'text',
      name: 'publicMaterial',
      allowNull: false,
      interface: 'textarea',
      uiSchema: {
        title: 'Public Key Material',
        type: 'string',
        'x-component': 'Input.TextArea',
      },
    },
    {
      type: 'string',
      name: 'publicFormat',
      allowNull: false,
      defaultValue: 'pem',
      interface: 'select',
      uiSchema: {
        title: 'Public Format',
        type: 'string',
        'x-component': 'Select',
        enum: [
          { value: 'pem', label: 'PEM' },
          { value: 'openpgp', label: 'OpenPGP (armored)' },
          { value: 'openssh', label: 'OpenSSH' },
        ],
      },
    },
    {
      type: 'string',
      name: 'secretBackend',
      defaultValue: 'nocobase-env',
      interface: 'select',
      uiSchema: {
        title: 'Secret Backend',
        type: 'string',
        'x-component': 'Select',
        enum: [
          { value: 'nocobase-env', label: 'NocoBase Secret Env' },
          { value: 'hashicorp-vault', label: 'HashiCorp Vault' },
        ],
      },
    },
    {
      type: 'string',
      name: 'privateEnvVar',
      index: true,
      interface: 'input',
      uiSchema: {
        title: 'Private Key Env Variable',
        type: 'string',
        'x-component': 'Input',
      },
    },
    {
      type: 'string',
      name: 'vaultSecretKey',
      interface: 'input',
      uiSchema: {
        title: 'Vault Secret Mapping Key',
        type: 'string',
        'x-component': 'Input',
      },
    },
    {
      type: 'date',
      name: 'expiresAt',
      interface: 'datetime',
      uiSchema: {
        title: 'Expires At',
        type: 'string',
        'x-component': 'DatePicker',
      },
    },
    {
      type: 'bigInt',
      name: 'encryptionCount',
      defaultValue: 0,
      interface: 'integer',
      uiSchema: {
        title: 'Encryption Count',
        type: 'number',
        'x-component': 'InputNumber',
      },
    },
    {
      type: 'text',
      name: 'notes',
      interface: 'textarea',
      uiSchema: {
        title: 'Notes',
        type: 'string',
        'x-component': 'Input.TextArea',
      },
    },
    {
      type: 'boolean',
      name: 'enabled',
      defaultValue: true,
      interface: 'checkbox',
      uiSchema: {
        title: 'Enabled',
        type: 'boolean',
        'x-component': 'Checkbox',
      },
    },
  ],
});
