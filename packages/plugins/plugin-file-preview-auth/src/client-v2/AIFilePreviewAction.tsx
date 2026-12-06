/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { FileTextOutlined, RobotOutlined } from '@ant-design/icons';
import { useApp, type Application } from '@nocobase/client-v2';
import { App, Button, Space, Tooltip } from 'antd';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { createFilePreviewWorkContext, FILE_PREVIEW_WORK_CONTEXT_TYPE } from './filePreviewContext';
const STORAGE_KEY = 'plugin-file-preview-auth.aiEmployee';

interface AIEmployeeLike {
  username: string;
  nickname?: string;
}

interface ContextItemLike {
  title?: string;
}

interface AIConfigRepositoryLike {
  aiEmployees?: AIEmployeeLike[];
  getAIEmployees: () => Promise<AIEmployeeLike[]>;
}

interface AIManagerLike {
  getWorkContext: (name: string) => unknown;
  registerWorkContext: (name: string, options: unknown) => void;
  triggerTask: (options: {
    aiEmployee: AIEmployeeLike;
    tasks: Array<{
      title: string;
      message: { user: string; workContext: unknown[] };
      autoSend: boolean;
    }>;
  }) => void;
}

interface AIPluginV2Like {
  aiManager?: AIManagerLike;
}

interface AppWithAIRuntimeLike {
  pm?: {
    get?: (name: string) => unknown;
  };
  flowEngine?: {
    context?: {
      aiConfigRepository?: AIConfigRepositoryLike;
    };
  };
}

function getAIRuntime(app: unknown): { manager?: AIManagerLike; repository?: AIConfigRepositoryLike } {
  const host = app as AppWithAIRuntimeLike | undefined;
  let aiPlugin: AIPluginV2Like | undefined;
  try {
    aiPlugin = host?.pm?.get?.('ai') as AIPluginV2Like | undefined;
  } catch {
    aiPlugin = undefined;
  }
  return {
    manager: aiPlugin?.aiManager,
    repository: host?.flowEngine?.context?.aiConfigRepository,
  };
}

export function registerFilePreviewAIWorkContext(app: Application) {
  const { manager } = getAIRuntime(app);
  if (!manager || manager.getWorkContext(FILE_PREVIEW_WORK_CONTEXT_TYPE)) return;
  const Component = ({ item }: { item: ContextItemLike }) => (
    <Space>
      <FileTextOutlined />
      <span>{item.title}</span>
    </Space>
  );
  manager.registerWorkContext(FILE_PREVIEW_WORK_CONTEXT_TYPE, {
    name: FILE_PREVIEW_WORK_CONTEXT_TYPE,
    tag: { Component },
    chatbox: { Component },
  });
}

export default function AIFilePreviewAction({ file }: { file: unknown }) {
  const app = useApp();
  const { manager, repository } = getAIRuntime(app);
  const { t } = useTranslation('plugin-file-preview-auth');
  const { message } = App.useApp();
  const [employees, setEmployees] = useState<AIEmployeeLike[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!manager || !repository) return;
    let active = true;
    async function loadEmployees() {
      if (!repository) return;
      setLoading(true);
      try {
        const list = repository.aiEmployees?.length ? repository.aiEmployees : await repository.getAIEmployees();
        if (active) setEmployees([...list]);
      } catch {
        if (active) setEmployees([]);
      } finally {
        if (active) setLoading(false);
      }
    }
    loadEmployees();
    return () => {
      active = false;
    };
  }, [manager, repository]);

  const openAIChat = () => {
    if (!manager || !employees.length) return;
    let preferred = '';
    try {
      preferred = window.localStorage.getItem(STORAGE_KEY) || '';
    } catch {
      /* Storage may be disabled. */
    }
    const employee = employees.find((item) => item.username === preferred) || employees[0];
    try {
      window.localStorage.setItem(STORAGE_KEY, employee.username);
    } catch {
      /* Storage may be disabled. */
    }
    try {
      const apiBaseUrl = (app.apiClient as { axios?: { defaults?: { baseURL?: string } } } | undefined)?.axios?.defaults
        ?.baseURL;
      const context = createFilePreviewWorkContext(file, apiBaseUrl);
      manager.triggerTask({
        aiEmployee: employee,
        tasks: [
          {
            title: context.title,
            message: { user: t('Please help me analyze the file currently open in preview.'), workContext: [context] },
            autoSend: false,
          },
        ],
      });
    } catch {
      message.error(t('Failed to open AI chat'));
    }
  };

  if (!manager || (!loading && !employees.length)) return null;
  return (
    <Tooltip title={t('Ask AI')}>
      <Button type="text" icon={<RobotOutlined />} loading={loading} disabled={!employees.length} onClick={openAIChat}>
        {t('Ask AI')}
      </Button>
    </Tooltip>
  );
}
