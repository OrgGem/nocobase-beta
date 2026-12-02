/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Button, Popconfirm, Space, Table, Tag, message } from 'antd';
import {
  DeleteOutlined,
  DownloadOutlined,
  ImportOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import React, { useCallback, useEffect, useState } from 'react';
import { useT } from '../locale';
import { getErrorMessage } from '../utils/errors';
import { KeyExportModal } from './KeyExportModal';
import { KeyGenerateModal, type KeyGenerateFormValues } from './KeyGenerateModal';
import { KeyGeneratedModal, type GeneratedKeyResult } from './KeyGeneratedModal';
import { KeyImportModal, type KeyImportFormValues } from './KeyImportModal';

interface CryptoKeyRow {
  id: number;
  name: string;
  kid?: string;
  keyGroup?: string;
  version?: number;
  lifecycleState?: 'active' | 'decrypt-verify-only' | 'retired' | 'revoked' | string;
  displayName?: string;
  kind: string;
  direction: 'own' | 'partner';
  purpose: 'encrypt' | 'sign' | 'both';
  fingerprint: string;
  publicFormat: 'pem' | 'openpgp' | 'openssh' | string;
  publicMaterial: string;
  secretBackend?: string;
  privateEnvVar?: string | null;
  vaultSecretKey?: string | null;
  enabled: boolean;
  createdAt: string;
  notes?: string;
}

const KIND_LABEL: Record<string, string> = {
  'x25519-mlkem768': 'HPKE (X25519 + ML-KEM-768)',
  x25519: 'X25519',
  ed25519: 'Ed25519',
  'ecdsa-p256': 'ECDSA P-256',
  'ecdsa-p384': 'ECDSA P-384',
  mldsa65: 'ML-DSA-65 (PQC)',
  'ed25519-mldsa65': 'Ed25519 + ML-DSA-65 (PQC)',
  'aes-256': 'AES-256-GCM',
  'chacha20-poly1305': 'ChaCha20-Poly1305',
  'rsa-4096': 'RSA-4096',
  'rsa-3072': 'RSA-3072',
  'pgp-rsa4096': 'PGP (RSA-4096)',
  'pgp-curve25519': 'PGP (Curve25519)',
  'ssh-ed25519': 'SSH (Ed25519)',
  'ssh-rsa': 'SSH (RSA-4096)',
};

const STATE_COLORS: Record<string, string> = {
  active: 'green',
  'decrypt-verify-only': 'gold',
  retired: 'default',
  revoked: 'red',
};

export const KeysPage: React.FC = () => {
  const t = useT();
  const app = useApp();
  const api = app.apiClient;

  const [rows, setRows] = useState<CryptoKeyRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [savingGenerate, setSavingGenerate] = useState(false);
  const [generated, setGenerated] = useState<GeneratedKeyResult | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [savingImport, setSavingImport] = useState(false);
  const [exportRec, setExportRec] = useState<CryptoKeyRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.request({
        url: 'cryptoKeys:list',
        params: { paginate: false, sort: ['-createdAt'] },
      });
      const data = (res?.data?.data as CryptoKeyRow[] | undefined) ?? [];
      setRows(data);
    } catch (err) {
      message.error(getErrorMessage(err, t('Failed to load keys') as string));
    } finally {
      setLoading(false);
    }
  }, [api, t]);

  useEffect(() => {
    load();
  }, [load]);

  const onGenerate = async (values: KeyGenerateFormValues) => {
    setSavingGenerate(true);
    try {
      const res = await api.request({
        url: 'cryptoKeys:generate',
        method: 'post',
        data: { ...values, direction: 'own' },
      });
      const data = (res?.data?.data ?? res?.data) as GeneratedKeyResult;
      setGenerated(data);
      setGenerateOpen(false);
      message.success(t('Key generated') as string);
      load();
    } catch (err) {
      message.error(getErrorMessage(err, t('Failed to generate key') as string));
    } finally {
      setSavingGenerate(false);
    }
  };

  const onImport = async (values: KeyImportFormValues) => {
    setSavingImport(true);
    try {
      await api.request({
        url: 'cryptoKeys:importKey',
        method: 'post',
        data: { ...values, direction: 'partner' },
      });
      setImportOpen(false);
      message.success(t('Key imported') as string);
      load();
    } catch (err) {
      message.error(getErrorMessage(err, t('Failed to import key') as string));
    } finally {
      setSavingImport(false);
    }
  };

  const onRotate = async (record: CryptoKeyRow) => {
    try {
      const res = await api.request({
        url: 'cryptoKeys:rotate',
        method: 'post',
        params: { filterByTk: record.id },
      });
      const data = (res?.data?.data ?? res?.data) as GeneratedKeyResult;
      if (data?.privateMaterial) {
        setGenerated(data);
      }
      message.success(t('Key rotated') as string);
      load();
    } catch (err) {
      message.error(getErrorMessage(err, t('Failed to rotate key') as string));
    }
  };

  const onDelete = async (id: number) => {
    try {
      await api.request({ url: 'cryptoKeys:destroy', method: 'post', params: { filterByTk: id } });
      message.success(t('Key deleted') as string);
      load();
    } catch (err) {
      message.error(getErrorMessage(err, t('Failed to delete key') as string));
    }
  };

  return (
    <div>
      <Space style={{ marginBottom: 12 }}>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setGenerateOpen(true)}>
          {t('Generate')}
        </Button>
        <Button icon={<ImportOutlined />} onClick={() => setImportOpen(true)}>
          {t('Import')}
        </Button>
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
          {t('Refresh')}
        </Button>
      </Space>

      <Table<CryptoKeyRow>
        rowKey="id"
        loading={loading}
        dataSource={rows}
        pagination={{ pageSize: 20, showSizeChanger: false }}
        scroll={{ x: 1750 }}
        columns={[
          { title: t('Name'), dataIndex: 'name', width: 190 },
          {
            title: t('Key ID (kid)'),
            dataIndex: 'kid',
            width: 190,
            render: (v?: string) =>
              v ? <code style={{ fontSize: 12 }}>{v}</code> : <span style={{ color: '#999' }}>—</span>,
          },
          {
            title: t('Kind'),
            dataIndex: 'kind',
            width: 210,
            render: (v: string) => <Tag color={v.includes('ml') ? 'purple' : 'blue'}>{KIND_LABEL[v] ?? v}</Tag>,
          },
          {
            title: t('Direction'),
            dataIndex: 'direction',
            width: 100,
            render: (v: string) => (
              <Tag color={v === 'own' ? 'geekblue' : 'purple'}>{v === 'own' ? t('Own') : t('Partner')}</Tag>
            ),
          },
          {
            title: t('Purpose'),
            dataIndex: 'purpose',
            width: 100,
            render: (v: string) => {
              const map: Record<string, string> = { encrypt: t('Encrypt'), sign: t('Sign'), both: t('Both') };
              return <Tag color={v === 'both' ? 'orange' : 'default'}>{map[v] ?? v}</Tag>;
            },
          },
          {
            title: t('Lifecycle'),
            dataIndex: 'lifecycleState',
            width: 160,
            render: (v?: string, record?: CryptoKeyRow) => {
              const state = v || 'active';
              const ver = record?.version ?? 1;
              return (
                <Space size={4}>
                  <Tag color={STATE_COLORS[state] ?? 'default'}>{state}</Tag>
                  <Tag>{`v${ver}`}</Tag>
                </Space>
              );
            },
          },
          {
            title: t('Fingerprint'),
            dataIndex: 'fingerprint',
            ellipsis: true,
            render: (v: string) => <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{v}</span>,
          },
          {
            title: t('Secret reference'),
            dataIndex: 'privateEnvVar',
            width: 220,
            render: (v: string | null | undefined, record) => {
              if (record.secretBackend === 'hashicorp-vault' && record.vaultSecretKey) {
                return <code style={{ fontSize: 12 }}>{`vault:${record.vaultSecretKey}`}</code>;
              }
              return v ? (
                <code style={{ fontSize: 12 }}>{`{{$env.${v}}}`}</code>
              ) : (
                <span style={{ color: '#bbb' }}>—</span>
              );
            },
          },
          { title: t('Created at'), dataIndex: 'createdAt', width: 170 },
          {
            title: t('Actions'),
            width: 220,
            render: (_: unknown, record) => (
              <Space>
                <Button
                  size="small"
                  icon={<DownloadOutlined />}
                  onClick={() => setExportRec(record)}
                  aria-label={`${t('Export')} ${record.name}`}
                />
                {record.direction === 'own' && (record.lifecycleState ?? 'active') === 'active' && (
                  <Popconfirm
                    title={t('Rotate this key?') as string}
                    description={
                      t(
                        'Mints a new active version in the same key group and keeps the current key in decrypt-verify-only state.',
                      ) as string
                    }
                    onConfirm={() => onRotate(record)}
                    okText={t('Yes') as string}
                    cancelText={t('No') as string}
                  >
                    <Button size="small" icon={<SyncOutlined />} aria-label={`${t('Rotate')} ${record.name}`} />
                  </Popconfirm>
                )}
                <Popconfirm
                  title={t('Delete this key?') as string}
                  description={t('This will also delete the associated environment variables.') as string}
                  onConfirm={() => onDelete(record.id)}
                  okText={t('Yes') as string}
                  cancelText={t('No') as string}
                >
                  <Button size="small" danger icon={<DeleteOutlined />} aria-label={`${t('Delete')} ${record.name}`} />
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <KeyGenerateModal
        open={generateOpen}
        saving={savingGenerate}
        onClose={() => setGenerateOpen(false)}
        onSubmit={onGenerate}
      />

      <KeyGeneratedModal open={!!generated} result={generated} onClose={() => setGenerated(null)} />

      <KeyImportModal
        open={importOpen}
        saving={savingImport}
        onClose={() => setImportOpen(false)}
        onSubmit={onImport}
      />

      <KeyExportModal open={!!exportRec} record={exportRec} onClose={() => setExportRec(null)} />

      {rows.length === 0 && !loading && (
        <div style={{ textAlign: 'center', color: '#999', marginTop: 32 }}>
          <KeyOutlined style={{ fontSize: 32, marginBottom: 8 }} aria-hidden="true" />
          <div>{t('No keys yet — generate or import one to get started')}</div>
        </div>
      )}
    </div>
  );
};

export default KeysPage;
