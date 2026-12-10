/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { ExportOutlined } from '@ant-design/icons';
import { Button, Input, Space, Tag, Typography } from 'antd';
import type { Rule } from 'antd/es/form';
import React from 'react';
import { useOptionalTestManagerRuntime, type TranslateFn } from '../runtime-context';
import { formatJson, resolveWorkflowCanvasHref, type RunnerWorkflowMetaItem } from './utils';

export interface JsonTextAreaProps {
  /** Injected by Form.Item so the field label targets the textarea. */
  id?: string;
  value?: string;
  onChange?: (value: string) => void;
  example?: unknown;
  rows?: number;
  t: TranslateFn;
  'aria-label'?: string;
}

/** Monospace JSON editor with "Format" and "Insert example" helpers, usable as a Form.Item control. */
export const JsonTextArea: React.FC<JsonTextAreaProps> = ({ id, value, onChange, example, rows = 4, t, ...rest }) => {
  const format = () => {
    if (!value?.trim()) return;
    try {
      onChange?.(JSON.stringify(JSON.parse(value), null, 2));
    } catch {
      // Leave invalid input untouched; the form rule reports the error.
    }
  };
  return (
    <div>
      <Input.TextArea
        id={id}
        aria-label={rest['aria-label']}
        rows={rows}
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        placeholder={example !== undefined ? JSON.stringify(example) : undefined}
        style={{ fontFamily: 'monospace', fontSize: 12 }}
      />
      <Space size={4} style={{ marginTop: 4 }}>
        <Button size="small" type="link" onClick={format} disabled={!value?.trim()}>
          {t('Format JSON')}
        </Button>
        {example !== undefined ? (
          <Button size="small" type="link" onClick={() => onChange?.(formatJson(example))}>
            {t('Insert example')}
          </Button>
        ) : null}
      </Space>
    </div>
  );
};

export function jsonRule(t: TranslateFn, shape?: 'array' | 'object'): Rule {
  return {
    validator: async (_rule, raw: unknown) => {
      if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return;
      let parsed: unknown;
      try {
        parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch (error) {
        throw new Error(`${t('Invalid JSON')}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (shape === 'array' && !Array.isArray(parsed)) throw new Error(t('Must be a JSON array'));
      if (shape === 'object' && (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null)) {
        throw new Error(t('Must be a JSON object'));
      }
    },
  };
}

export const WorkflowBadge: React.FC<{
  workflowKey?: string | null;
  workflowByKey: Map<string, RunnerWorkflowMetaItem>;
  t: TranslateFn;
}> = ({ workflowKey, workflowByKey, t }) => {
  const runtime = useOptionalTestManagerRuntime();
  if (!workflowKey) return null;
  const meta = workflowByKey.get(workflowKey);
  return (
    <Space size={4} wrap>
      <Tag color="purple">{meta?.title || workflowKey}</Tag>
      {meta ? (
        <Typography.Link
          href={resolveWorkflowCanvasHref(meta.id, runtime?.app)}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExportOutlined /> {t('Open Workflow')}
        </Typography.Link>
      ) : (
        <Tag color="red">{t('Workflow not found')}</Tag>
      )}
    </Space>
  );
};

export function useWorkflowByKey(items: RunnerWorkflowMetaItem[]): Map<string, RunnerWorkflowMetaItem> {
  return React.useMemo(() => {
    const map = new Map<string, RunnerWorkflowMetaItem>();
    for (const item of items || []) {
      if (item.key) map.set(item.key, item);
    }
    return map;
  }, [items]);
}
