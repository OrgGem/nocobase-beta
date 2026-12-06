// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FileTextOutlined, RobotOutlined } from '@ant-design/icons';
import { Button, Space, Tooltip, message } from 'antd';
import { useApp, useAPIClient, type Application } from '@nocobase/client';
import { useT } from './locale';
import { buildFilePreviewWorkContext, FILE_PREVIEW_WORK_CONTEXT_TYPE } from '../shared/previewHelpers';

export { FILE_PREVIEW_WORK_CONTEXT_TYPE };

const AI_EMPLOYEE_STORAGE_KEY = 'plugin-file-preview-auth.aiEmployee';

interface AIEmployeeLike {
  username: string;
  nickname?: string;
}

interface AIConfigRepositoryLike {
  aiEmployees?: AIEmployeeLike[];
  getAIEmployees?: () => Promise<AIEmployeeLike[]>;
}

interface AIManagerLike {
  getWorkContext?: (name: string) => unknown;
  registerWorkContext?: (name: string, options: unknown) => void;
  triggerTask?: (options: {
    aiEmployee: AIEmployeeLike;
    tasks: Array<{
      title: string;
      message: { user: string; workContext: unknown[] };
      autoSend: boolean;
    }>;
  }) => Promise<void> | void;
}

interface AIPluginLike {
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
  let aiPlugin: AIPluginLike | undefined;
  try {
    aiPlugin = host?.pm?.get?.('ai') as AIPluginLike | undefined;
  } catch {
    aiPlugin = undefined;
  }
  return {
    manager: aiPlugin?.aiManager,
    repository: host?.flowEngine?.context?.aiConfigRepository,
  };
}

export function createFilePreviewWorkContext(file: unknown, apiBaseUrl?: string) {
  return buildFilePreviewWorkContext(file, apiBaseUrl);
}

function getStoredAIEmployeeUsername() {
  try {
    return window.localStorage.getItem(AI_EMPLOYEE_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function setStoredAIEmployeeUsername(username: string) {
  try {
    window.localStorage.setItem(AI_EMPLOYEE_STORAGE_KEY, username);
  } catch {
    // Ignore storage restrictions in embedded/sandboxed clients.
  }
}

class AIFilePreviewActionBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return null;
    }
    return this.props.children;
  }
}

const AIFilePreviewActionInner: React.FC<{ file: unknown }> = ({ file }) => {
  const t = useT();
  const app = useApp();
  const apiClient = useAPIClient();
  const { manager, repository: aiConfigRepository } = getAIRuntime(app);
  const [employees, setEmployees] = useState<AIEmployeeLike[]>([]);
  const [loading, setLoading] = useState(false);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!manager?.triggerTask || !aiConfigRepository?.getAIEmployees) {
      return;
    }

    const cached = aiConfigRepository.aiEmployees || [];
    if (cached.length) {
      setEmployees([...cached]);
      return;
    }

    setLoading(true);
    aiConfigRepository
      .getAIEmployees()
      .then((list) => {
        if (!cancelled) {
          setEmployees([...(list || [])]);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEmployees([]);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [aiConfigRepository, manager]);

  const orderedEmployees = useMemo(() => {
    const selected = getStoredAIEmployeeUsername();
    if (!selected) {
      return employees;
    }
    return [...employees].sort((a, b) => {
      if (a.username === selected) return -1;
      if (b.username === selected) return 1;
      return 0;
    });
  }, [employees]);

  const openAIChat = useCallback(
    async (employee: AIEmployeeLike) => {
      if (!employee || !file || !manager?.triggerTask) {
        return;
      }

      setAsking(true);
      try {
        setStoredAIEmployeeUsername(employee.username);
        const apiBaseUrl = (apiClient as { axios?: { defaults?: { baseURL?: string } } } | undefined)?.axios?.defaults
          ?.baseURL;
        const context = createFilePreviewWorkContext(file, apiBaseUrl);
        await manager.triggerTask({
          aiEmployee: employee,
          tasks: [
            {
              title: context.title,
              message: {
                user: t('Please help me analyze the file currently open in preview.'),
                workContext: [context],
              },
              autoSend: false,
            },
          ],
        });
      } catch {
        message.error(t('Failed to open AI chat'));
      } finally {
        setAsking(false);
      }
    },
    [apiClient, file, manager, t],
  );

  if (!manager?.triggerTask || (!loading && !orderedEmployees.length)) {
    return null;
  }

  // Single click attaches the file content to the chat box using the preferred employee (last used, otherwise the first available) without listing employees.
  return (
    <Tooltip title={t('Ask AI')}>
      <Button
        type="text"
        size="small"
        icon={<RobotOutlined />}
        loading={asking || loading}
        disabled={!orderedEmployees.length}
        onClick={(event) => {
          event.stopPropagation();
          openAIChat(orderedEmployees[0]);
        }}
      >
        {t('Ask AI')}
      </Button>
    </Tooltip>
  );
};

export const AIFilePreviewAction: React.FC<{ file: unknown }> = ({ file }) => {
  return (
    <AIFilePreviewActionBoundary>
      <AIFilePreviewActionInner file={file} />
    </AIFilePreviewActionBoundary>
  );
};

export function registerFilePreviewAIWorkContext(app: Application) {
  const { manager: aiManager } = getAIRuntime(app);
  if (!aiManager?.registerWorkContext) {
    return;
  }

  const options = {
    name: FILE_PREVIEW_WORK_CONTEXT_TYPE,
    tag: {
      Component: ({ item }: { item?: { title?: string } }) => (
        <Space>
          <FileTextOutlined />
          <span>{item?.title || ''}</span>
        </Space>
      ),
    },
    chatbox: {
      Component: ({ item }: { item?: { title?: string } }) => (
        <Space>
          <FileTextOutlined />
          <span>{item?.title || ''}</span>
        </Space>
      ),
    },
  };

  try {
    if (!aiManager.getWorkContext?.(FILE_PREVIEW_WORK_CONTEXT_TYPE)) {
      aiManager.registerWorkContext(FILE_PREVIEW_WORK_CONTEXT_TYPE, options);
    }
  } catch {
    // Duplicate registration can happen during hot reload. It is harmless.
  }
}
