/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Form, Input, InputNumber, Modal, Select, Switch } from 'antd';
import React, { useEffect } from 'react';
import { HTTP_METHODS, INBOUND_HTTP_METHODS, MASK } from '../../constants';
import { useT } from '../locale';

export interface RouteOption {
  id: number;
  name: string;
}

export interface CryptoKeyOption {
  name: string;
  direction: 'own' | 'partner';
  kind?: string;
  purpose?: string;
}

export type RouteJwtAlgorithm =
  | 'EdDSA'
  | 'ES256'
  | 'ES384'
  | 'PS256'
  | 'ML-DSA-65'
  | 'Ed25519-ML-DSA-65'
  | 'RS256'
  | 'HS256';

export interface RouteFormValues {
  name: string;
  direction: 'inbound' | 'outbound';
  method: string;
  inboundPath?: string;
  targetUrl: string;
  partnerId?: number | null;
  description?: string;
  enabled: boolean;
  authMode: 'both' | 'api-key' | 'role';
  encryptionMode: 'none' | 'aes-256-gcm' | 'chacha20-poly1305' | 'pgp' | 'rsa-oaep' | 'hpke-x25519-mlkem768' | 'x25519';
  wireFormat: 'binary' | 'json' | 'hybrid-json' | 'agility-json';
  aesSecret?: string;
  aesSecretEnvVar?: string;
  aesKeyName?: string;
  pgpEncryptKeyName?: string;
  pgpDecryptKeyName?: string;
  pgpSignKeyName?: string;
  pgpVerifyKeyName?: string;
  rsaEncryptKeyName?: string;
  rsaDecryptKeyName?: string;
  hybridEncryptKeyName?: string;
  hybridDecryptKeyName?: string;
  aadBindingEnabled?: boolean;
  payloadSignEnabled?: boolean;
  payloadSignKeyName?: string;
  payloadVerifyKeyName?: string;
  payloadRecipientId?: string;
  requestEncrypted?: boolean;
  responseEncrypted?: boolean;
  hmacSignEnabled?: boolean;
  hmacVerifyEnabled?: boolean;
  hmacAlgorithm?: 'sha256' | 'sha384';
  hmacSecret?: string;
  hmacSecretEnvVar?: string;
  hmacToleranceSec?: number;
  jwtSignEnabled?: boolean;
  jwtSignAlgorithm?: RouteJwtAlgorithm;
  jwtSignKeyName?: string;
  jwtVerifyEnabled?: boolean;
  jwtVerifyKeyName?: string;
  jwtSecret?: string;
  jwtSecretEnvVar?: string;
  jwtIssuer?: string;
  jwtAudience?: string;
  jwtExpiresInSec?: number;
  tlsMinVersion?: 'TLSv1.3' | 'TLSv1.2';
  mtlsEnabled?: boolean;
  mtlsClientCertPem?: string;
  mtlsClientKeyName?: string;
  mtlsCaCertPem?: string;
  inboundMtlsThumbprint?: string;
  rateLimitEnabled?: boolean;
  rateLimitMax?: number;
  rateLimitWindowSec?: number;
  ipAllowlist?: string[];
  timeoutMs: number;
  retryCount: number;
  retryDelayMs: number;
  maxBodyMb: number;
  logPayloads: boolean;
  forwardHeaders?: string[];
  forwardResponseHeaders?: string[];
  staticHeaders?: { name: string; value: string }[];
}

interface InternalFormValues extends Omit<RouteFormValues, 'forwardHeaders' | 'staticHeaders' | 'ipAllowlist'> {
  forwardHeadersText?: string;
  forwardResponseHeadersText?: string;
  staticHeadersText?: string;
  ipAllowlistText?: string;
}

interface RouteFormModalProps {
  open: boolean;
  initial: Partial<RouteFormValues> | null;
  partners: RouteOption[];
  cryptoKeys: CryptoKeyOption[];
  saving: boolean;
  onSubmit: (values: RouteFormValues) => void;
  onCancel: () => void;
}

export const RouteFormModal: React.FC<RouteFormModalProps> = ({
  open,
  initial,
  partners,
  cryptoKeys,
  saving,
  onSubmit,
  onCancel,
}) => {
  const t = useT();
  const [form] = Form.useForm<InternalFormValues>();
  const encryptionMode = Form.useWatch('encryptionMode', form);
  const direction = Form.useWatch('direction', form);
  const responseEncrypted = Form.useWatch('responseEncrypted', form) !== false;
  const requestEncrypted = Form.useWatch('requestEncrypted', form) !== false;
  const payloadSignEnabled = Form.useWatch('payloadSignEnabled', form) === true;
  const payloadVerifyKeyName = Form.useWatch('payloadVerifyKeyName', form);
  const hmacSignEnabled = Form.useWatch('hmacSignEnabled', form) === true;
  const hmacVerifyEnabled = Form.useWatch('hmacVerifyEnabled', form) === true;
  const jwtSignEnabled = Form.useWatch('jwtSignEnabled', form) === true;
  const jwtVerifyEnabled = Form.useWatch('jwtVerifyEnabled', form) === true;
  const jwtSignAlgorithm = Form.useWatch('jwtSignAlgorithm', form);
  const mtlsEnabled = Form.useWatch('mtlsEnabled', form) === true;
  const rateLimitEnabled = Form.useWatch('rateLimitEnabled', form) === true;

  useEffect(() => {
    if (!open) return;
    const base: InternalFormValues = {
      name: initial?.name ?? '',
      direction: initial?.direction ?? 'outbound',
      method: initial?.method ?? 'POST',
      inboundPath: initial?.inboundPath ?? '',
      targetUrl: initial?.targetUrl ?? '',
      partnerId: initial?.partnerId ?? null,
      description: initial?.description ?? '',
      enabled: initial?.enabled ?? true,
      authMode: initial?.authMode ?? 'both',
      encryptionMode: initial?.encryptionMode ?? 'none',
      wireFormat: initial?.wireFormat ?? 'binary',
      aesSecret: initial?.aesSecret ?? '',
      aesSecretEnvVar: initial?.aesSecretEnvVar ?? '',
      aesKeyName: initial?.aesKeyName ?? undefined,
      pgpEncryptKeyName: initial?.pgpEncryptKeyName ?? undefined,
      pgpDecryptKeyName: initial?.pgpDecryptKeyName ?? undefined,
      pgpSignKeyName: initial?.pgpSignKeyName ?? undefined,
      pgpVerifyKeyName: initial?.pgpVerifyKeyName ?? undefined,
      rsaEncryptKeyName: initial?.rsaEncryptKeyName ?? undefined,
      rsaDecryptKeyName: initial?.rsaDecryptKeyName ?? undefined,
      hybridEncryptKeyName: initial?.hybridEncryptKeyName ?? undefined,
      hybridDecryptKeyName: initial?.hybridDecryptKeyName ?? undefined,
      aadBindingEnabled: initial?.aadBindingEnabled ?? false,
      payloadSignEnabled: initial?.payloadSignEnabled ?? false,
      payloadSignKeyName: initial?.payloadSignKeyName ?? undefined,
      payloadVerifyKeyName: initial?.payloadVerifyKeyName ?? undefined,
      payloadRecipientId: initial?.payloadRecipientId ?? '',
      requestEncrypted: initial?.requestEncrypted ?? true,
      responseEncrypted: initial?.responseEncrypted ?? true,
      hmacSignEnabled: initial?.hmacSignEnabled ?? false,
      hmacVerifyEnabled: initial?.hmacVerifyEnabled ?? false,
      hmacAlgorithm: initial?.hmacAlgorithm ?? 'sha256',
      hmacSecret: initial?.hmacSecret ?? '',
      hmacSecretEnvVar: initial?.hmacSecretEnvVar ?? '',
      hmacToleranceSec: initial?.hmacToleranceSec ?? 300,
      jwtSignEnabled: initial?.jwtSignEnabled ?? false,
      jwtSignAlgorithm: initial?.jwtSignAlgorithm ?? 'EdDSA',
      jwtSignKeyName: initial?.jwtSignKeyName ?? undefined,
      jwtVerifyEnabled: initial?.jwtVerifyEnabled ?? false,
      jwtVerifyKeyName: initial?.jwtVerifyKeyName ?? undefined,
      jwtSecret: initial?.jwtSecret ?? '',
      jwtSecretEnvVar: initial?.jwtSecretEnvVar ?? '',
      jwtIssuer: initial?.jwtIssuer ?? '',
      jwtAudience: initial?.jwtAudience ?? '',
      jwtExpiresInSec: initial?.jwtExpiresInSec ?? 300,
      tlsMinVersion: initial?.tlsMinVersion ?? 'TLSv1.3',
      mtlsEnabled: initial?.mtlsEnabled ?? false,
      mtlsClientCertPem: initial?.mtlsClientCertPem ?? '',
      mtlsClientKeyName: initial?.mtlsClientKeyName ?? undefined,
      mtlsCaCertPem: initial?.mtlsCaCertPem ?? '',
      inboundMtlsThumbprint: initial?.inboundMtlsThumbprint ?? '',
      rateLimitEnabled: initial?.rateLimitEnabled ?? false,
      rateLimitMax: initial?.rateLimitMax ?? 60,
      rateLimitWindowSec: initial?.rateLimitWindowSec ?? 60,
      ipAllowlistText: (initial?.ipAllowlist ?? []).join(', '),
      timeoutMs: initial?.timeoutMs ?? 30000,
      retryCount: initial?.retryCount ?? 0,
      retryDelayMs: initial?.retryDelayMs ?? 1000,
      maxBodyMb: initial?.maxBodyMb ?? 10,
      logPayloads: initial?.logPayloads ?? false,
      forwardHeadersText: (initial?.forwardHeaders ?? []).join(', '),
      forwardResponseHeadersText: (initial?.forwardResponseHeaders ?? []).join(', '),
      staticHeadersText: initial?.staticHeaders?.length ? JSON.stringify(initial.staticHeaders, null, 2) : '',
    };
    form.setFieldsValue(base);
  }, [open, initial, form]);

  useEffect(() => {
    if (!open) return;
    if (direction === 'outbound' && form.getFieldValue('method') === 'ANY') {
      form.setFieldValue('method', 'POST');
    }
  }, [direction, open, form]);

  const isRsaKey = (k: CryptoKeyOption) => k.kind?.startsWith('rsa') ?? false;
  const isSymmetricKey = (k: CryptoKeyOption) => (k.kind?.startsWith('aes') || k.kind === 'chacha20-poly1305') ?? false;
  const isPgpKey = (k: CryptoKeyOption) => k.kind?.startsWith('pgp') ?? false;
  const isHybridKemKey = (k: CryptoKeyOption) => k.kind === 'x25519-mlkem768' || k.kind === 'x25519';
  const isSigningKey = (k: CryptoKeyOption) =>
    k.purpose !== 'encrypt' && !isSymmetricKey(k) && !isHybridKemKey(k) && !isPgpKey(k);

  const allRsaKeys = cryptoKeys.filter(isRsaKey);
  const allPgpKeys = cryptoKeys.filter(isPgpKey);
  const allAesKeys = cryptoKeys.filter(isSymmetricKey);
  const allHybridKeys = cryptoKeys.filter(isHybridKemKey);
  const allSigningKeys = cryptoKeys.filter(isSigningKey);
  const keyLabel = (k: CryptoKeyOption) => (k.direction === 'own' ? `${k.name} (own)` : `${k.name} (partner)`);

  const handleOk = async () => {
    const values = await form.validateFields();
    const forwardHeaders = (values.forwardHeadersText ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
    let staticHeaders: { name: string; value: string }[] = [];
    const staticText = (values.staticHeadersText ?? '').trim();
    if (staticText) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(staticText);
      } catch {
        parsed = undefined;
      }
      const isValid =
        Array.isArray(parsed) &&
        parsed.every(
          (h) =>
            h &&
            typeof h === 'object' &&
            typeof (h as { name?: unknown }).name === 'string' &&
            typeof (h as { value?: unknown }).value === 'string',
        );
      if (!isValid) {
        form.setFields([
          {
            name: 'staticHeadersText',
            errors: [
              t('Static headers must be a JSON array of objects with "name" and "value" string fields') as string,
            ],
          },
        ]);
        return;
      }
      staticHeaders = parsed as { name: string; value: string }[];
    }
    const ipAllowlist = (values.ipAllowlistText ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    const forwardResponseHeaders = (values.forwardResponseHeadersText ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
    const { forwardHeadersText, forwardResponseHeadersText, staticHeadersText, ipAllowlistText, ...rest } = values;
    onSubmit({ ...rest, forwardHeaders, forwardResponseHeaders, staticHeaders, ipAllowlist });
  };

  return (
    <Modal
      title={initial?.name ? (t('Edit Route') as string) : (t('Create Route') as string)}
      open={open}
      onOk={handleOk}
      onCancel={onCancel}
      confirmLoading={saving}
      width={740}
      okText={t('Save') as string}
      cancelText={t('Cancel') as string}
    >
      <Form form={form} layout="vertical">
        <Form.Item name="name" label={t('Name') as string} rules={[{ required: true }]}>
          <Input disabled={Boolean(initial?.name)} autoCorrect="off" autoCapitalize="none" spellCheck={false} />
        </Form.Item>
        <Form.Item name="direction" label={t('Direction') as string} rules={[{ required: true }]}>
          <Select
            options={[
              { value: 'inbound', label: t('Inbound') as string },
              { value: 'outbound', label: t('Outbound') as string },
            ]}
          />
        </Form.Item>
        <Form.Item
          name="method"
          label={t('Method') as string}
          tooltip={direction === 'inbound' ? (t('Use ANY to accept and forward any HTTP method') as string) : undefined}
          rules={[{ required: true }]}
        >
          <Select
            options={(direction === 'inbound' ? INBOUND_HTTP_METHODS : HTTP_METHODS).map((m) => ({
              value: m,
              label: m === 'ANY' ? `ANY (${t('All HTTP methods') as string})` : m,
            }))}
          />
        </Form.Item>
        {direction === 'inbound' && (
          <Form.Item
            name="inboundPath"
            label={t('Inbound Path') as string}
            tooltip={t('Sub-path under /api/apim/inbound/, e.g. orders') as string}
            rules={[{ required: true, message: t('Inbound path is required for inbound routes') as string }]}
          >
            <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
          </Form.Item>
        )}
        <Form.Item
          name="targetUrl"
          label={t('Target URL') as string}
          tooltip={t('URL the proxy forwards to (partner URL for outbound, internal backend for inbound)') as string}
          rules={[
            { required: true },
            {
              pattern: /^https?:\/\//i,
              message: t('Target URL must start with http:// or https://') as string,
            },
          ]}
        >
          <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
        </Form.Item>
        <Form.Item
          name="partnerId"
          label={t('Partner') as string}
          rules={[{ required: true, message: t('Partner is required') as string }]}
        >
          <Select
            options={partners.map((p) => ({ value: p.id, label: p.name }))}
            placeholder={t('Select Partner') as string}
          />
        </Form.Item>
        <Form.Item name="description" label={t('Description') as string}>
          <Input.TextArea rows={2} />
        </Form.Item>
        <Form.Item
          name="authMode"
          label={t('Auth Mode') as string}
          tooltip={
            t('Choose which credentials may call this route: plugin API keys, app role tokens, or both') as string
          }
          rules={[{ required: true }]}
        >
          <Select
            options={[
              { value: 'both', label: t('API Key + Role') as string },
              { value: 'api-key', label: t('API Key only') as string },
              { value: 'role', label: t('Role (app token) only') as string },
            ]}
          />
        </Form.Item>

        <Form.Item name="encryptionMode" label={t('Encryption') as string} rules={[{ required: true }]}>
          <Select
            options={[
              { value: 'none', label: t('None') as string },
              { value: 'hpke-x25519-mlkem768', label: 'HPKE Hybrid (X25519 + ML-KEM-768 PQC)' },
              { value: 'x25519', label: 'X25519 Hybrid (ECDH-ES + AES-256-GCM)' },
              { value: 'aes-256-gcm', label: 'AES-256-GCM' },
              { value: 'chacha20-poly1305', label: 'ChaCha20-Poly1305' },
              { value: 'rsa-oaep', label: t('RSA-OAEP (hybrid)') as string },
              { value: 'pgp', label: 'PGP' },
            ]}
          />
        </Form.Item>

        {encryptionMode !== 'none' && (
          <>
            <Form.Item name="wireFormat" label={t('Wire Format') as string} rules={[{ required: true }]}>
              <Select
                options={[
                  ...(encryptionMode !== 'pgp'
                    ? [{ value: 'agility-json', label: t('Crypto-Agility JSON (ver + alg + kid)') as string }]
                    : []),
                  { value: 'binary', label: t('Binary') as string },
                  { value: 'json', label: t('JSON') as string },
                  ...(encryptionMode === 'aes-256-gcm' || encryptionMode === 'rsa-oaep'
                    ? [{ value: 'hybrid-json', label: t('Hybrid JSON') as string }]
                    : []),
                ]}
              />
            </Form.Item>
            <Form.Item
              name="requestEncrypted"
              label={direction === 'inbound' ? (t('Decrypt Request') as string) : (t('Encrypt Request') as string)}
              tooltip={
                direction === 'inbound'
                  ? (t('Decrypt incoming payload before forwarding to backend') as string)
                  : (t('Encrypt outgoing payload before forwarding to upstream') as string)
              }
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
            <Form.Item
              name="responseEncrypted"
              label={direction === 'inbound' ? (t('Encrypt Response') as string) : (t('Decrypt Response') as string)}
              tooltip={
                direction === 'inbound'
                  ? (t('Encrypt backend response before sending to client') as string)
                  : (t('Decrypt upstream response before returning to client') as string)
              }
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
            {encryptionMode !== 'pgp' && (
              <>
                <Form.Item
                  name="aadBindingEnabled"
                  label={t('Bind Route Context into AEAD AAD') as string}
                  tooltip={
                    t(
                      'Authenticates route name, direction, protocol version, and Key ID inside the AEAD tag to prevent cross-route replay.',
                    ) as string
                  }
                  valuePropName="checked"
                >
                  <Switch />
                </Form.Item>
                <Form.Item
                  name="payloadSignEnabled"
                  label={t('Sign-then-Encrypt Outgoing Payloads') as string}
                  tooltip={
                    t(
                      'Digitally signs plaintext + recipient ID (aud) before encryption using a dedicated signing key.',
                    ) as string
                  }
                  valuePropName="checked"
                >
                  <Switch />
                </Form.Item>
                {payloadSignEnabled && (
                  <Form.Item
                    name="payloadSignKeyName"
                    label={t('Payload Sign Key (Own)') as string}
                    rules={[{ required: true, message: t('Payload sign key is required') as string }]}
                  >
                    <Select allowClear options={allSigningKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
                  </Form.Item>
                )}
                <Form.Item
                  name="payloadVerifyKeyName"
                  label={t('Payload Verify Key (Partner, optional)') as string}
                  tooltip={
                    t('When set, decrypted payloads must carry a valid inner signature and matching aud.') as string
                  }
                >
                  <Select allowClear options={allSigningKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
                </Form.Item>
                {(payloadSignEnabled || Boolean(payloadVerifyKeyName)) && (
                  <Form.Item
                    name="payloadRecipientId"
                    label={t('Recipient Identifier (aud)') as string}
                    tooltip={t('Defaults to partner:<partnerId> when empty.') as string}
                  >
                    <Input placeholder="partner:acme" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
                  </Form.Item>
                )}
              </>
            )}
          </>
        )}

        {(encryptionMode === 'hpke-x25519-mlkem768' || encryptionMode === 'x25519') && (
          <>
            <Form.Item
              name="hybridEncryptKeyName"
              label={t('Hybrid KEM Encrypt Key') as string}
              rules={[
                {
                  required:
                    (direction === 'outbound' && requestEncrypted) || (direction === 'inbound' && responseEncrypted),
                  message: t('Hybrid KEM encrypt key is required') as string,
                },
              ]}
            >
              <Select allowClear options={allHybridKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
            <Form.Item
              name="hybridDecryptKeyName"
              label={t('Hybrid KEM Decrypt Key') as string}
              rules={[
                {
                  required:
                    (direction === 'inbound' && requestEncrypted) || (direction === 'outbound' && responseEncrypted),
                  message: t('Hybrid KEM decrypt key is required') as string,
                },
              ]}
            >
              <Select allowClear options={allHybridKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
          </>
        )}

        {(encryptionMode === 'aes-256-gcm' || encryptionMode === 'chacha20-poly1305') && (
          <>
            <Form.Item
              name="aesKeyName"
              label={
                (encryptionMode === 'chacha20-poly1305'
                  ? t('Symmetric Key (Crypto Toolkit)')
                  : t('AES Key (Crypto Toolkit)')) as string
              }
              tooltip={
                t('Select an AES key from Crypto Toolkit. When set, overrides inline secret and env variable') as string
              }
            >
              <Select
                allowClear
                placeholder={t('None (use inline secret below)') as string}
                options={allAesKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))}
              />
            </Form.Item>
            <Form.Item
              name="aesSecret"
              label={(encryptionMode === 'chacha20-poly1305' ? t('Symmetric Secret') : t('AES Secret')) as string}
              tooltip={
                t(
                  'Shared secret: 32-byte base64 key or any passphrase (fallback when no Crypto Toolkit key is selected)',
                ) as string
              }
            >
              <Input.Password autoComplete="new-password" placeholder={MASK} />
            </Form.Item>
            <Form.Item
              name="aesSecretEnvVar"
              label={
                (encryptionMode === 'chacha20-poly1305'
                  ? t('Symmetric Secret Env Variable')
                  : t('AES Secret Env Variable')) as string
              }
              tooltip={
                t(
                  'Env variable takes precedence over the stored secret (fallback when no Crypto Toolkit key is selected)',
                ) as string
              }
            >
              <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            </Form.Item>
          </>
        )}

        {encryptionMode === 'pgp' && (
          <>
            <Form.Item
              name="pgpEncryptKeyName"
              label={t('PGP Encrypt Key') as string}
              tooltip={t('Public key of the recipient (cryptoToolkit key name)') as string}
              rules={[
                {
                  required:
                    (direction === 'outbound' && requestEncrypted) || (direction === 'inbound' && responseEncrypted),
                  message: t('PGP encrypt key is required') as string,
                },
              ]}
            >
              <Select allowClear options={allPgpKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
            <Form.Item
              name="pgpDecryptKeyName"
              label={t('PGP Decrypt Key') as string}
              tooltip={t('Own key whose private material decrypts incoming payloads') as string}
              rules={[
                {
                  required:
                    (direction === 'inbound' && requestEncrypted) || (direction === 'outbound' && responseEncrypted),
                  message: t('PGP decrypt key is required') as string,
                },
              ]}
            >
              <Select allowClear options={allPgpKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
            <Form.Item name="pgpSignKeyName" label={t('PGP Sign Key') as string}>
              <Select allowClear options={allPgpKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
            <Form.Item name="pgpVerifyKeyName" label={t('PGP Verify Key') as string}>
              <Select allowClear options={allPgpKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
          </>
        )}

        {encryptionMode === 'rsa-oaep' && (
          <>
            <Form.Item
              name="rsaEncryptKeyName"
              label={t('RSA Encrypt Key') as string}
              tooltip={t('Partner RSA public key that encrypts outgoing payloads (Crypto Toolkit key name)') as string}
              rules={[
                {
                  required:
                    (direction === 'outbound' && requestEncrypted) || (direction === 'inbound' && responseEncrypted),
                  message: t('RSA encrypt key is required') as string,
                },
              ]}
            >
              <Select allowClear options={allRsaKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
            <Form.Item
              name="rsaDecryptKeyName"
              label={t('RSA Decrypt Key') as string}
              tooltip={t('Own RSA key whose private material decrypts incoming payloads') as string}
              rules={[
                {
                  required:
                    (direction === 'inbound' && requestEncrypted) || (direction === 'outbound' && responseEncrypted),
                  message: t('RSA decrypt key is required') as string,
                },
              ]}
            >
              <Select allowClear options={allRsaKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
          </>
        )}

        {/* --- HMAC Signing --- */}
        {direction === 'outbound' && (
          <Form.Item name="hmacSignEnabled" label={t('HMAC Sign (Outbound)') as string} valuePropName="checked">
            <Switch />
          </Form.Item>
        )}
        {direction === 'inbound' && (
          <Form.Item name="hmacVerifyEnabled" label={t('HMAC Verify (Inbound)') as string} valuePropName="checked">
            <Switch />
          </Form.Item>
        )}
        {(hmacSignEnabled || hmacVerifyEnabled) && (
          <>
            <Form.Item name="hmacAlgorithm" label={t('HMAC Algorithm') as string}>
              <Select
                options={[
                  { value: 'sha256', label: 'HMAC-SHA256' },
                  { value: 'sha384', label: 'HMAC-SHA384' },
                ]}
              />
            </Form.Item>
            <Form.Item
              name="hmacSecret"
              label={t('HMAC Secret') as string}
              tooltip={t('Shared HMAC-SHA256 secret') as string}
            >
              <Input.Password autoComplete="new-password" placeholder={MASK} />
            </Form.Item>
            <Form.Item
              name="hmacSecretEnvVar"
              label={t('HMAC Secret Env Variable') as string}
              tooltip={t('Env variable takes precedence over the stored secret') as string}
            >
              <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            </Form.Item>
            {direction === 'inbound' && (
              <Form.Item name="hmacToleranceSec" label={t('HMAC Tolerance (sec)') as string}>
                <InputNumber min={1} max={3600} style={{ width: '100%' }} />
              </Form.Item>
            )}
          </>
        )}

        {/* --- JWT --- */}
        {direction === 'outbound' && (
          <Form.Item name="jwtSignEnabled" label={t('JWT Sign (Outbound)') as string} valuePropName="checked">
            <Switch />
          </Form.Item>
        )}
        {direction === 'inbound' && (
          <Form.Item name="jwtVerifyEnabled" label={t('JWT Verify (Inbound)') as string} valuePropName="checked">
            <Switch />
          </Form.Item>
        )}
        {jwtSignEnabled && (
          <>
            <Form.Item name="jwtSignAlgorithm" label={t('JWT Algorithm') as string} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'EdDSA', label: 'EdDSA (Ed25519 — Recommended)' },
                  { value: 'ES256', label: 'ES256 (ECDSA P-256)' },
                  { value: 'ES384', label: 'ES384 (ECDSA P-384)' },
                  { value: 'ML-DSA-65', label: 'ML-DSA-65 (NIST FIPS 204 PQC)' },
                  { value: 'Ed25519-ML-DSA-65', label: 'Ed25519 + ML-DSA-65 (Hybrid PQC)' },
                  { value: 'PS256', label: 'PS256 (RSA-PSS)' },
                  { value: 'RS256', label: 'RS256 (Legacy)' },
                  { value: 'HS256', label: 'HS256 (Shared Secret)' },
                ]}
              />
            </Form.Item>
            {jwtSignAlgorithm !== 'HS256' && (
              <Form.Item
                name="jwtSignKeyName"
                label={t('JWT Sign Key') as string}
                tooltip={t('Own signing key from Crypto Toolkit (purpose = sign)') as string}
                rules={[{ required: true, message: t('JWT sign key is required') as string }]}
              >
                <Select allowClear options={allSigningKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
              </Form.Item>
            )}
            {jwtSignAlgorithm === 'HS256' && (
              <>
                <Form.Item name="jwtSecret" label={t('JWT Secret') as string}>
                  <Input.Password autoComplete="new-password" placeholder={MASK} />
                </Form.Item>
                <Form.Item
                  name="jwtSecretEnvVar"
                  label={t('JWT Secret Env Variable') as string}
                  tooltip={t('Env variable takes precedence over the stored secret') as string}
                >
                  <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
                </Form.Item>
              </>
            )}
            <Form.Item name="jwtExpiresInSec" label={t('JWT Expires In (sec)') as string}>
              <InputNumber min={1} max={86400} style={{ width: '100%' }} />
            </Form.Item>
          </>
        )}
        {jwtVerifyEnabled && (
          <>
            <Form.Item
              name="jwtVerifyKeyName"
              label={t('JWT Verify Key') as string}
              tooltip={
                t('Partner public signing key (Ed25519, ECDSA, ML-DSA-65, or RSA; leave empty for HS256)') as string
              }
            >
              <Select allowClear options={allSigningKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
            <Form.Item name="jwtSecret" label={t('JWT Secret') as string}>
              <Input.Password autoComplete="new-password" placeholder={MASK} />
            </Form.Item>
            <Form.Item
              name="jwtSecretEnvVar"
              label={t('JWT Secret Env Variable') as string}
              tooltip={t('Env variable takes precedence over the stored secret') as string}
            >
              <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            </Form.Item>
          </>
        )}
        {(jwtSignEnabled || jwtVerifyEnabled) && (
          <>
            <Form.Item name="jwtIssuer" label={t('JWT Issuer') as string}>
              <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            </Form.Item>
            <Form.Item name="jwtAudience" label={t('JWT Audience') as string}>
              <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            </Form.Item>
          </>
        )}

        {/* --- Transport Layer Security (TLS 1.3 PQC & mTLS) --- */}
        <Form.Item
          name="tlsMinVersion"
          label={t('Minimum Outbound TLS Version') as string}
          tooltip={t('TLS 1.3 enables X25519MLKEM768 hybrid post-quantum key exchange and PFS.') as string}
        >
          <Select
            options={[
              { value: 'TLSv1.3', label: 'TLS 1.3 (X25519MLKEM768 PQC — Recommended)' },
              { value: 'TLSv1.2', label: 'TLS 1.2+ (Legacy Upstream Compatibility)' },
            ]}
          />
        </Form.Item>
        <Form.Item name="mtlsEnabled" label={t('Outbound Mutual TLS (mTLS)') as string} valuePropName="checked">
          <Switch />
        </Form.Item>
        {mtlsEnabled && (
          <>
            <Form.Item
              name="mtlsClientCertPem"
              label={t('Client Certificate (PEM)') as string}
              rules={[{ required: true, message: t('Client certificate PEM is required for mTLS') as string }]}
            >
              <Input.TextArea rows={3} placeholder="-----BEGIN CERTIFICATE-----" />
            </Form.Item>
            <Form.Item
              name="mtlsClientKeyName"
              label={t('Client Private Key (Crypto Toolkit)') as string}
              rules={[{ required: true, message: t('Client private key is required for mTLS') as string }]}
            >
              <Select allowClear options={allSigningKeys.map((k) => ({ value: k.name, label: keyLabel(k) }))} />
            </Form.Item>
            <Form.Item name="mtlsCaCertPem" label={t('Custom Upstream CA Certificate (PEM, optional)') as string}>
              <Input.TextArea rows={3} placeholder="-----BEGIN CERTIFICATE-----" />
            </Form.Item>
          </>
        )}
        {direction === 'inbound' && (
          <Form.Item
            name="inboundMtlsThumbprint"
            label={t('Inbound Client Cert SHA-256 Thumbprint (mTLS Pinning)') as string}
            tooltip={
              t('Optional 64-hex SHA-256 fingerprint verified from TLS socket or X-SSL-Client-Fingerprint.') as string
            }
          >
            <Input
              placeholder="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </Form.Item>
        )}

        {/* --- Rate Limiting --- */}
        {direction === 'inbound' && (
          <Form.Item name="rateLimitEnabled" label={t('Rate Limiting') as string} valuePropName="checked">
            <Switch />
          </Form.Item>
        )}
        {rateLimitEnabled && direction === 'inbound' && (
          <>
            <Form.Item name="rateLimitMax" label={t('Rate Limit Max Requests') as string}>
              <InputNumber min={1} max={100000} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="rateLimitWindowSec" label={t('Rate Limit Window (sec)') as string}>
              <InputNumber min={1} max={86400} style={{ width: '100%' }} />
            </Form.Item>
          </>
        )}

        {/* --- IP Allowlist --- */}
        {direction === 'inbound' && (
          <Form.Item
            name="ipAllowlistText"
            label={t('IP Allowlist') as string}
            tooltip={t('Comma-separated IPs or CIDRs. Empty allows all.') as string}
          >
            <Input placeholder="10.0.0.0/8, 192.168.1.1" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
          </Form.Item>
        )}

        <Form.Item name="timeoutMs" label={t('Timeout (ms)') as string}>
          <InputNumber min={100} style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item name="retryCount" label={t('Retry Count') as string}>
          <InputNumber min={0} max={5} style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item name="retryDelayMs" label={t('Retry Delay (ms)') as string}>
          <InputNumber min={0} style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item name="maxBodyMb" label={t('Max Body (MB)') as string}>
          <InputNumber min={1} max={100} style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item
          name="logPayloads"
          label={t('Log Payloads') as string}
          tooltip={t('Store full request/response payloads in logs for this route') as string}
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
        <Form.Item
          name="forwardHeadersText"
          label={t('Forward Headers') as string}
          tooltip={t('Comma-separated header names to pass through') as string}
        >
          <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
        </Form.Item>
        <Form.Item
          name="forwardResponseHeadersText"
          label={t('Forward Response Headers') as string}
          tooltip={
            t(
              'Comma-separated upstream response header names to pass through (e.g. content-disposition, etag, content-length, accept-ranges)',
            ) as string
          }
        >
          <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
        </Form.Item>
        <Form.Item
          name="staticHeadersText"
          label={t('Static Headers') as string}
          tooltip={t('JSON array of {name, value} added to forwarded requests') as string}
        >
          <Input.TextArea rows={3} />
        </Form.Item>
        <Form.Item name="enabled" label={t('Enabled') as string} valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default RouteFormModal;
