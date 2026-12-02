/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Form, Input, Modal, Select, Space, Switch } from 'antd';
import React, { useEffect } from 'react';
import { useT } from '../locale';

export type GenerateKind =
  | 'x25519-mlkem768'
  | 'x25519'
  | 'ed25519'
  | 'ecdsa-p256'
  | 'ecdsa-p384'
  | 'mldsa65'
  | 'ed25519-mldsa65'
  | 'aes-256'
  | 'chacha20-poly1305'
  | 'rsa-4096'
  | 'rsa-3072'
  | 'pgp-curve25519'
  | 'pgp-rsa4096'
  | 'ssh-ed25519'
  | 'ssh-rsa';

export interface KeyGenerateFormValues {
  name: string;
  keyGroup?: string;
  displayName?: string;
  kind: GenerateKind;
  purpose: 'encrypt' | 'sign' | 'both';
  passphrase?: string;
  secretBackend?: 'nocobase-env' | 'hashicorp-vault';
  vaultSecretKey?: string;
  saveToEnv: boolean;
  envVarName?: string;
}

const KIND_OPTIONS: { value: GenerateKind; label: string }[] = [
  { value: 'x25519-mlkem768', label: 'HPKE Hybrid (X25519 + ML-KEM-768 PQC)' },
  { value: 'ed25519', label: 'Ed25519 (Digital Signature)' },
  { value: 'ecdsa-p256', label: 'ECDSA P-256 (ES256)' },
  { value: 'ecdsa-p384', label: 'ECDSA P-384 (ES384)' },
  { value: 'mldsa65', label: 'ML-DSA-65 (NIST FIPS 204 PQC Signature)' },
  { value: 'ed25519-mldsa65', label: 'Hybrid Signature (Ed25519 + ML-DSA-65 PQC)' },
  { value: 'aes-256', label: 'AES-256-GCM (Symmetric)' },
  { value: 'chacha20-poly1305', label: 'ChaCha20-Poly1305 (Symmetric)' },
  { value: 'x25519', label: 'X25519 (Key Exchange / HPKE)' },
  { value: 'rsa-4096', label: 'RSA-4096 (Enterprise Legacy)' },
  { value: 'rsa-3072', label: 'RSA-3072 (Enterprise Legacy)' },
  { value: 'pgp-curve25519', label: 'PGP (Curve25519)' },
  { value: 'pgp-rsa4096', label: 'PGP (RSA-4096)' },
  { value: 'ssh-ed25519', label: 'SSH (Ed25519)' },
  { value: 'ssh-rsa', label: 'SSH (RSA-4096)' },
];

const SIGN_ONLY_KINDS = new Set<GenerateKind>([
  'ed25519',
  'ecdsa-p256',
  'ecdsa-p384',
  'mldsa65',
  'ed25519-mldsa65',
  'ssh-ed25519',
]);

const ENCRYPT_ONLY_KINDS = new Set<GenerateKind>(['x25519-mlkem768', 'x25519', 'aes-256', 'chacha20-poly1305']);

export interface KeyGenerateModalProps {
  open: boolean;
  saving: boolean;
  onClose: () => void;
  onSubmit: (values: KeyGenerateFormValues) => void;
}

export const KeyGenerateModal: React.FC<KeyGenerateModalProps> = ({ open, saving, onClose, onSubmit }) => {
  const t = useT();
  const [form] = Form.useForm<KeyGenerateFormValues>();
  const kind = Form.useWatch('kind', form) ?? 'x25519-mlkem768';
  const saveToEnv = Form.useWatch('saveToEnv', form);
  const secretBackend = Form.useWatch('secretBackend', form) ?? 'nocobase-env';

  useEffect(() => {
    if (open) {
      form.resetFields();
      form.setFieldsValue({
        kind: 'x25519-mlkem768',
        purpose: 'encrypt',
        secretBackend: 'nocobase-env',
        saveToEnv: true,
      });
    }
  }, [open, form]);

  useEffect(() => {
    if (!open) return;
    if (SIGN_ONLY_KINDS.has(kind)) {
      form.setFieldValue('purpose', 'sign');
    } else if (ENCRYPT_ONLY_KINDS.has(kind)) {
      form.setFieldValue('purpose', 'encrypt');
    } else if (kind.startsWith('pgp-')) {
      form.setFieldValue('purpose', 'both');
    } else if (form.getFieldValue('purpose') === 'both') {
      form.setFieldValue('purpose', 'encrypt');
    }
  }, [kind, open, form]);

  const purposeOptions = SIGN_ONLY_KINDS.has(kind)
    ? [{ value: 'sign', label: t('Sign') }]
    : ENCRYPT_ONLY_KINDS.has(kind)
      ? [{ value: 'encrypt', label: t('Encrypt') }]
      : kind.startsWith('pgp-')
        ? [
            { value: 'both', label: t('Both') },
            { value: 'encrypt', label: t('Encrypt') },
            { value: 'sign', label: t('Sign') },
          ]
        : [
            { value: 'encrypt', label: t('Encrypt') },
            { value: 'sign', label: t('Sign') },
          ];

  return (
    <Modal
      open={open}
      title={t('Generate Key')}
      onCancel={onClose}
      onOk={async () => {
        const values = await form.validateFields();
        onSubmit(values);
      }}
      okText={t('Generate')}
      cancelText={t('Cancel')}
      confirmLoading={saving}
      width={600}
      destroyOnClose
    >
      <Form<KeyGenerateFormValues> form={form} layout="vertical" preserve={false}>
        <Form.Item name="name" label={t('Name')} rules={[{ required: true, message: 'name is required' }]}>
          <Input placeholder="partner-a-kem-v1" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
        </Form.Item>
        <Form.Item name="keyGroup" label={t('Key group (rotation alias)')}>
          <Input placeholder="partner-a-kem" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
        </Form.Item>
        <Form.Item name="displayName" label={t('Display name')}>
          <Input placeholder={t('Optional display name') as string} />
        </Form.Item>
        <Form.Item name="kind" label={t('Kind')} rules={[{ required: true }]}>
          <Select options={KIND_OPTIONS} />
        </Form.Item>
        <Form.Item name="purpose" label={t('Purpose')}>
          <Select options={purposeOptions} />
        </Form.Item>
        <Form.Item name="secretBackend" label={t('Secret backend')}>
          <Select
            options={[
              { value: 'nocobase-env', label: t('NocoBase Secret Env') },
              { value: 'hashicorp-vault', label: t('HashiCorp Vault') },
            ]}
          />
        </Form.Item>
        {secretBackend === 'hashicorp-vault' ? (
          <Form.Item
            name="vaultSecretKey"
            label={t('Vault secret mapping key')}
            rules={[{ required: true, message: t('Vault secret mapping key is required') as string }]}
          >
            <Input placeholder="PARTNER_A_KEM_PRIVATE" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
          </Form.Item>
        ) : (
          <>
            <Form.Item name="passphrase" label={t('Passphrase (optional)')}>
              <Input.Password placeholder="••••••" autoComplete="new-password" />
            </Form.Item>
            <Form.Item name="saveToEnv" label={t('Save private key to environment variable')} valuePropName="checked">
              <Switch />
            </Form.Item>
            {saveToEnv && (
              <Form.Item
                name="envVarName"
                label={t('Environment variable name')}
                rules={[{ required: true, message: t('Variable name is required when saving to env') as string }]}
                extra={
                  <Space size={4}>
                    <code>{`CRYPTO_TOOLKIT_<NAME>_PRIVATE`}</code>
                    <code>{`CRYPTO_TOOLKIT_<NAME>_PUBLIC`}</code>
                  </Space>
                }
              >
                <Input placeholder="PARTNER_A_KEM" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
              </Form.Item>
            )}
          </>
        )}
      </Form>
    </Modal>
  );
};

export default KeyGenerateModal;
