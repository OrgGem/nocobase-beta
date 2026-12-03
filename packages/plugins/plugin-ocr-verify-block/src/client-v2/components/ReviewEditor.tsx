/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { UndoOutlined } from '@ant-design/icons';
import type { InputRef } from 'antd';
import { Button, Empty, Input, List, Segmented, Select, Space, Splitter, Tag } from 'antd';
import React, { useMemo, useRef, useState } from 'react';
import { useT } from '../locale';
import type { OcrItem, OcrSettings } from '../types';
import { formatOcrValue } from '../verification';
import { PdfJsViewer } from './PdfJsViewer';

type FilterMode = 'all' | 'lowConfidence' | 'edited';

export function itemIdentity(item: OcrItem) {
  return item.path ?? String(item.id ?? item.key);
}

export function ReviewEditor({
  items,
  settings,
  pdfUrl,
  attachmentId,
  filename,
  mimetype,
  disabled,
  controls,
  onEdit,
  originals,
}: {
  items: OcrItem[];
  settings: OcrSettings;
  pdfUrl?: string;
  attachmentId?: string | number | null;
  filename?: string;
  mimetype?: string;
  disabled: boolean;
  controls: React.ReactNode;
  onEdit: (id: string, value: string) => void;
  originals?: Map<string, unknown>;
}) {
  const t = useT();
  const [selectedId, setSelectedId] = useState('');
  const [searchText, setSearchText] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [pageFilter, setPageFilter] = useState<number | 'all'>('all');
  const inputRefs = useRef<Map<string, InputRef | null>>(new Map());
  const lastCompositionEndRef = useRef<number | null>(null);

  const selected = items.find((item) => itemIdentity(item) === selectedId) || items[0];

  const distinctPages = useMemo(() => {
    const pageSet = new Set<number>();
    for (const item of items) {
      if (item.page != null && Number.isFinite(item.page)) {
        pageSet.add(item.page);
      }
    }
    return Array.from(pageSet).sort((a, b) => a - b);
  }, [items]);

  const lowConfidenceCount = useMemo(
    () => items.filter((item) => item.confidence != null && item.confidence < 0.8).length,
    [items],
  );

  const editedCount = useMemo(() => {
    if (!originals) return 0;
    return items.filter((item) => {
      const id = itemIdentity(item);
      return originals.has(id) && formatOcrValue(item.value) !== formatOcrValue(originals.get(id));
    }).length;
  }, [items, originals]);

  const filteredItems = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    return items.filter((item) => {
      const id = itemIdentity(item);
      if (pageFilter !== 'all' && (item.page || 1) !== pageFilter) {
        return false;
      }
      if (filterMode === 'lowConfidence' && !(item.confidence != null && item.confidence < 0.8)) {
        return false;
      }
      if (filterMode === 'edited') {
        if (!originals?.has(id) || formatOcrValue(item.value) === formatOcrValue(originals.get(id))) {
          return false;
        }
      }
      if (query) {
        const hay = `${item.key} ${item.id ?? ''} ${formatOcrValue(item.value)}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [filterMode, items, originals, pageFilter, searchText]);

  const handleSelectFromPreview = (id: string) => {
    const visible = filteredItems.some((item) => itemIdentity(item) === id);
    if (!visible) {
      setFilterMode('all');
      setSearchText('');
      setPageFilter('all');
    }
    setSelectedId(id);
    requestAnimationFrame(() => {
      const target = inputRefs.current.get(id);
      target?.focus?.();
      target?.input?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    });
  };

  const handleInputKeyDown = (currentId: string, event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }
    if (
      lastCompositionEndRef.current !== null &&
      Math.abs(event.nativeEvent.timeStamp - lastCompositionEndRef.current) < 50
    ) {
      return;
    }
    const idx = filteredItems.findIndex((entry) => itemIdentity(entry) === currentId);
    if (idx >= 0 && idx + 1 < filteredItems.length) {
      const nextId = itemIdentity(filteredItems[idx + 1]);
      setSelectedId(nextId);
      inputRefs.current.get(nextId)?.focus?.();
    }
  };

  return (
    <div style={{ minHeight: 480 }}>
      <Splitter>
        <Splitter.Panel defaultSize="38%" min="280px">
          <div style={{ paddingRight: 12 }}>
            {controls}
            {items.length > 0 && (
              <Space direction="vertical" size={8} style={{ width: '100%', marginBottom: 10 }}>
                <Input.Search
                  allowClear
                  value={searchText}
                  aria-label={t('Search OCR fields')}
                  placeholder={t('Search fields or values...')}
                  onChange={(e) => setSearchText(e.target.value)}
                />
                <Space wrap size={6}>
                  <Segmented<FilterMode>
                    size="small"
                    value={filterMode}
                    onChange={(val) => setFilterMode(val)}
                    options={[
                      { label: `${t('All')} (${items.length})`, value: 'all' },
                      { label: `${t('Low <80%')} (${lowConfidenceCount})`, value: 'lowConfidence' },
                      ...(originals ? [{ label: `${t('Edited')} (${editedCount})`, value: 'edited' as const }] : []),
                    ]}
                  />
                  {distinctPages.length > 1 && (
                    <Select<number | 'all'>
                      size="small"
                      aria-label={t('Filter by page')}
                      value={pageFilter}
                      style={{ minWidth: 110 }}
                      onChange={(val) => setPageFilter(val)}
                      options={[
                        { label: t('All pages'), value: 'all' },
                        ...distinctPages.map((num) => ({
                          label: t('Page {{number}}', { number: num }),
                          value: num,
                        })),
                      ]}
                    />
                  )}
                </Space>
              </Space>
            )}
            <List
              style={{ maxHeight: '62vh', overflowY: 'auto' }}
              rowKey={itemIdentity}
              dataSource={filteredItems}
              locale={{ emptyText: <Empty description={t('No OCR items')} /> }}
              renderItem={(item) => {
                const id = itemIdentity(item);
                const active = id === (selected && itemIdentity(selected));
                const originalVal = originals?.get(id);
                const hasOriginal = Boolean(originals?.has(id));
                const isModified = hasOriginal && formatOcrValue(item.value) !== formatOcrValue(originalVal);

                return (
                  <List.Item
                    style={{
                      padding: 8,
                      background: active ? '#e6f4ff' : undefined,
                      borderRadius: 6,
                    }}
                  >
                    <div style={{ width: '100%' }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 4,
                          marginBottom: 4,
                        }}
                      >
                        <Space size={4} wrap>
                          <Button
                            type="text"
                            size="small"
                            aria-pressed={active}
                            onClick={() => setSelectedId(id)}
                            style={{ paddingInline: 4 }}
                          >
                            <strong>{item.key}</strong>
                          </Button>
                          {item.page != null && <Tag>{t('Page {{number}}', { number: item.page })}</Tag>}
                          {item.confidence != null && (
                            <Tag color={item.confidence < 0.8 ? 'orange' : 'green'}>
                              {Math.round(item.confidence * 100)}%
                            </Tag>
                          )}
                          {isModified && <Tag color="blue">{t('Edited')}</Tag>}
                        </Space>
                        {isModified && !disabled && (
                          <Button
                            type="text"
                            size="small"
                            icon={<UndoOutlined />}
                            aria-label={t('Restore original value')}
                            title={t('Restore original value')}
                            onClick={() => onEdit(id, formatOcrValue(originalVal))}
                          />
                        )}
                      </div>
                      {isModified && (
                        <div style={{ marginBottom: 4 }}>
                          <small style={{ color: '#666' }}>
                            {t('Original OCR')}: {formatOcrValue(originalVal)}
                          </small>
                        </div>
                      )}
                      <Input
                        ref={(node) => {
                          inputRefs.current.set(id, node);
                        }}
                        aria-label={item.key}
                        value={formatOcrValue(item.value)}
                        disabled={disabled}
                        onFocus={() => setSelectedId(id)}
                        onCompositionEnd={(event) => {
                          lastCompositionEndRef.current = event.nativeEvent.timeStamp;
                        }}
                        onKeyDown={(event) => handleInputKeyDown(id, event)}
                        onChange={(event) => onEdit(id, event.target.value)}
                      />
                    </div>
                  </List.Item>
                );
              }}
            />
          </div>
        </Splitter.Panel>
        <Splitter.Panel>
          <PdfJsViewer
            url={pdfUrl}
            attachmentId={attachmentId}
            filename={filename}
            mimetype={mimetype}
            items={items}
            selected={selected}
            onSelectItem={handleSelectFromPreview}
            pdfjsCdnUrl={settings.pdfjsCdnUrl}
            pdfjsWorkerUrl={settings.pdfjsWorkerUrl}
          />
        </Splitter.Panel>
      </Splitter>
    </div>
  );
}
