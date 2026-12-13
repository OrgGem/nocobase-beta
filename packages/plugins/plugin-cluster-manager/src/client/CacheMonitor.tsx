/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useState, useEffect, useCallback } from 'react';
import { Card, Table, Tag, Button, Space, Row, Col, Statistic, Segmented, Spin, Popconfirm, message } from 'antd';
import { ReloadOutlined, DatabaseOutlined, DeleteOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { AclCacheManager } from './AclCacheManager';
import { RedisMonitor } from './RedisMonitor';
import { LockMonitor } from './LockMonitor';
import { EventQueueMonitor } from './EventQueueMonitor';
import { useT } from './utils';

type RuntimeSectionKey = 'redis' | 'cache-acl' | 'locks' | 'queue';

interface CacheStoreItem {
  name: string;
  type: string;
  isDefault: boolean;
}

interface NamedCacheItem {
  name: string;
  prefix: string | null;
}

interface RedisMemoryInfo {
  available?: boolean;
  totalKeys?: number;
  usedMemory?: string;
}

export function CacheMonitor() {
  const t = useT();
  const api = useApp().apiClient;
  const [section, setSection] = useState<RuntimeSectionKey>('redis');
  const [loading, setLoading] = useState(false);
  const [stores, setStores] = useState<CacheStoreItem[]>([]);
  const [caches, setCaches] = useState<NamedCacheItem[]>([]);
  const [redisMemory, setRedisMemory] = useState<RedisMemoryInfo | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [storesRes, cachesRes, memRes] = await Promise.all([
        api.request({ url: 'clusterManagerCacheMgr:stores' }),
        api.request({ url: 'clusterManagerCacheMgr:caches' }),
        api.request({ url: 'clusterManagerCacheMgr:redisMemory' }),
      ]);
      setStores((storesRes?.data?.data?.data as CacheStoreItem[] | undefined) || []);
      setCaches((cachesRes?.data?.data?.data as NamedCacheItem[] | undefined) || []);
      setRedisMemory((memRes?.data?.data as RedisMemoryInfo | undefined) || null);
    } catch {
      // Ignore transient fetch errors so user can refresh manually
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (section === 'cache-acl') {
      fetchData();
    }
  }, [fetchData, section]);

  const handleFlushAll = async () => {
    try {
      await api.request({ url: 'clusterManagerCacheMgr:flushAll', method: 'post' });
      message.success(t('All caches flushed'));
      await fetchData();
    } catch {
      message.error(t('Failed to flush caches'));
    }
  };

  const storeColumns = [
    { title: t('Store Name'), dataIndex: 'name', key: 'name' },
    {
      title: t('Type'),
      dataIndex: 'type',
      key: 'type',
      width: 120,
      render: (v: string) => <Tag color={v === 'redis' ? 'blue' : 'default'}>{v}</Tag>,
    },
    {
      title: t('Default'),
      dataIndex: 'isDefault',
      key: 'isDefault',
      width: 100,
      render: (v: boolean) => (v ? <Tag color="green">{t('Yes')}</Tag> : '-'),
    },
  ];

  const cacheColumns = [
    { title: t('Cache Name'), dataIndex: 'name', key: 'name' },
    {
      title: t('Prefix'),
      dataIndex: 'prefix',
      key: 'prefix',
      render: (v: string | null) => (v ? <code style={{ fontSize: 11 }}>{v}</code> : '-'),
    },
  ];

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Segmented<RuntimeSectionKey>
        aria-label={t('Redis & Runtime')}
        value={section}
        onChange={(value) => setSection(value)}
        options={[
          { label: t('Redis Monitor'), value: 'redis' },
          { label: t('Cache & ACL'), value: 'cache-acl' },
          { label: t('Locks'), value: 'locks' },
          { label: t('Event Queue'), value: 'queue' },
        ]}
      />

      {section === 'redis' && <RedisMonitor />}

      {section === 'cache-acl' && (
        <Space direction="vertical" style={{ width: '100%' }} size="large">
          <Spin spinning={loading}>
            <Space direction="vertical" style={{ width: '100%' }} size="middle">
              <Space>
                <Button icon={<ReloadOutlined />} onClick={() => fetchData()}>
                  {t('Refresh')}
                </Button>
                <Popconfirm
                  title={t('Flush all caches?')}
                  description={t('This will clear all cached data across all stores.')}
                  onConfirm={handleFlushAll}
                >
                  <Button danger icon={<DeleteOutlined />}>
                    {t('Flush All')}
                  </Button>
                </Popconfirm>
              </Space>

              <Row gutter={16}>
                <Col span={8}>
                  <Card size="small">
                    <Statistic title={t('Cache Stores')} value={stores.length} prefix={<DatabaseOutlined />} />
                  </Card>
                </Col>
                <Col span={8}>
                  <Card size="small">
                    <Statistic title={t('Named Caches')} value={caches.length} />
                  </Card>
                </Col>
                <Col span={8}>
                  <Card size="small">
                    <Statistic
                      title={t('Redis Keys')}
                      value={redisMemory?.available ? redisMemory.totalKeys : '-'}
                      suffix={redisMemory?.available ? `(${redisMemory.usedMemory})` : ''}
                    />
                  </Card>
                </Col>
              </Row>

              <Card title={t('Registered Stores')} size="small">
                <Table dataSource={stores} columns={storeColumns} rowKey="name" size="small" pagination={false} />
              </Card>

              <Card title={t('Named Caches')} size="small">
                <Table dataSource={caches} columns={cacheColumns} rowKey="name" size="small" pagination={false} />
              </Card>
            </Space>
          </Spin>

          <Card title={t('ACL Cache')} size="small">
            <AclCacheManager />
          </Card>
        </Space>
      )}

      {section === 'locks' && <LockMonitor />}

      {section === 'queue' && <EventQueueMonitor />}
    </Space>
  );
}
