// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useState } from 'react';
import { Button, Modal, Space, Tag, Typography, message } from 'antd';
import { CodeOutlined } from '@ant-design/icons';
import { CanceledError } from 'axios';
import { useApp } from '@nocobase/client-v2';
import { observer, useFlowContext } from '@nocobase/flow-engine';
import { getGlobalChatBoxRuntime, type AIManager, type ChatBoxRuntime } from '@nocobase/plugin-ai/client-v2';
import { useT } from '../skill-hub/locale';

type Selection = {
  path: string[];
  digest: string;
  enabled: boolean;
  tools: Array<{ name: string; permission: string }>;
};
type Preview = { items: Selection[]; limits?: { calls: number; parallel: number; timeoutMs: number } };
type ContextModel = {
  use?: string;
  constructor?: { name?: string };
  parent?: { chatBoxRuntime?: ChatBoxRuntime; props?: { systemPrompt?: string } };
};
type API = ReturnType<typeof useApp>['apiClient'];

async function preview(api: API, sessionId: string): Promise<Preview> {
  const response = await api.request({ url: 'agentCodeMode:preview', method: 'post', data: { sessionId } });
  return response.data.data as Preview;
}

function ScopeList({ items }: { items: Selection[] }) {
  const t = useT();
  return (
    <Space direction="vertical">
      <Typography.Paragraph>{t('Code Mode consent explanation')}</Typography.Paragraph>
      {items.map((item) => (
        <div key={item.digest}>
          <Typography.Text strong>{item.path.join(' → ')}</Typography.Text>
          <div>
            {item.tools.map((tool) => (
              <Tag key={tool.name}>
                {tool.name} ({tool.permission})
              </Tag>
            ))}
          </div>
        </div>
      ))}
      <Typography.Text type="secondary">{t('Code Mode execution limits')}</Typography.Text>
    </Space>
  );
}

const globalRuntimes = () => [getGlobalChatBoxRuntime()];

/** Runs before the first HTTP send, so consent never replays a partially executed root turn. */
export function useCodeModePreflight(getRuntimes: () => ChatBoxRuntime[] = globalRuntimes) {
  const { apiClient } = useApp();
  const t = useT();
  const [modal, holder] = Modal.useModal();
  useEffect(() => {
    const pending = new Set<() => void>();
    const interceptor = apiClient.axios.interceptors.request.use(async (config) => {
      if (!/(?:^|\/)aiConversations:(sendMessages|resendMessages|resumeToolCall)$/.test(config.url || ''))
        return config;
      const data = (typeof config.data === 'string' ? JSON.parse(config.data) : config.data) as { sessionId?: string };
      if (!data?.sessionId) return config;
      const sessionId = data.sessionId;
      const placeholders = getRuntimes().flatMap((runtime) => {
        const session = runtime?.chatMessageModel.sessions[sessionId];
        const last = session?.messages.at(-1);
        return config.signal &&
          session?.abortController?.signal === config.signal &&
          last?.loading &&
          typeof last.key === 'string'
          ? [{ runtime, key: last.key }]
          : [];
      });
      const result = await preview(apiClient, sessionId);
      const selections = result.items.filter((item) => !item.enabled);
      if (!selections.length) return config;
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          dialog.destroy();
          cleanup();
          for (const { runtime, key } of placeholders) {
            const store = runtime.chatMessageModel;
            if (store.sessions[sessionId]?.abortController?.signal !== config.signal) continue;
            store.removeSessionMessage(sessionId, key);
            store.setSessionResponseLoading(sessionId, false);
          }
          reject(new CanceledError(undefined, config));
        };
        const cleanup = () => {
          pending.delete(cancel);
          config.signal?.removeEventListener?.('abort', cancel);
        };
        const dialog = modal.confirm({
          title: t('Code Mode — read data'),
          content: <ScopeList items={selections} />,
          okText: t('Allow in this conversation'),
          cancelText: t('Cancel'),
          maskClosable: false,
          onCancel: cancel,
          onOk: async () => {
            if (config.signal?.aborted) return cancel();
            await apiClient.request({ url: 'agentCodeMode:grant', method: 'post', data: { sessionId, selections } });
            cleanup();
            if (config.signal?.aborted) cancel();
            else resolve();
          },
        });
        pending.add(cancel);
        config.signal?.addEventListener?.('abort', cancel);
        if (config.signal?.aborted) cancel();
      });
      return config;
    });
    return () => {
      apiClient.axios.interceptors.request.eject(interceptor);
      for (const cancel of pending) cancel();
    };
  }, [apiClient, modal, t, getRuntimes]);
  return holder;
}

export function registerCodeModeWorkContext(manager?: Pick<AIManager, 'getWorkContext' | 'registerWorkContext'>) {
  if (manager && !manager.getWorkContext('agent-code-mode')) {
    manager.registerWorkContext('agent-code-mode', { menu: { Component: CodeModeMenu } });
  }
}

export const CodeModeMenu = observer(() => {
  const app = useApp();
  const t = useT();
  const context = useFlowContext<{ model?: ContextModel }>();
  const model = context?.model;
  const runtime = model
    ? model.use === 'AIChatBoxCoreModel' || model.constructor?.name === 'AIChatBoxCoreModel'
      ? model.parent?.chatBoxRuntime
      : undefined
    : getGlobalChatBoxRuntime();
  const [modal, holder] = Modal.useModal();
  const [loading, setLoading] = useState(false);
  const open = async () => {
    if (!runtime) return;
    setLoading(true);
    const { chatBoxModel, chatMessageModel, chatConversationModel, chatToolCallModel } = runtime;
    let sessionId = chatConversationModel.currentConversation;
    try {
      if (!sessionId) {
        const employee = chatBoxModel.currentEmployee;
        if (!employee || chatBoxModel.readonly) return;
        const draft = chatMessageModel.getSessionState();
        chatBoxModel.setReadonly(true);
        try {
          const response = await app.apiClient.resource('aiConversations').create({
            values: {
              aiEmployee: employee,
              systemMessage: draft.systemMessage || model?.parent?.props?.systemPrompt,
              skillSettings: draft.skillSettings,
              scope: runtime.mode === 'block' ? await runtime.getScope?.({ operation: 'create' }) : undefined,
              modelSettings: chatBoxModel.model,
            },
          });
          const conversation = response.data?.data;
          if (chatConversationModel.currentConversation || chatBoxModel.currentEmployee?.username !== employee.username)
            return;
          sessionId = conversation?.sessionId;
          if (!sessionId) throw new Error('Conversation creation failed.');
          chatMessageModel.migrateSessionState(undefined, sessionId);
          chatToolCallModel.migrateSessionState('__draft__', sessionId);
          chatConversationModel.setConversations((items) => [
            { ...conversation, aiEmployee: employee, read: true },
            ...items,
          ]);
          chatConversationModel.setCurrentConversation(sessionId);
        } finally {
          if (!runtime.workflowTaskModel.currentWorkflowTask) chatBoxModel.setReadonly(false);
        }
      }
      const target = sessionId;
      const result = await preview(app.apiClient, target);
      if (!result.items.length) {
        message.info(t('Code Mode has no eligible readers.'));
        return;
      }
      const active = result.items.some((item) => item.enabled);
      modal.confirm({
        title: t('Code Mode — read data'),
        content: <ScopeList items={result.items} />,
        okText: t(active ? 'Revoke Code Mode' : 'Allow in this conversation'),
        cancelText: t('Cancel'),
        onOk: async () => {
          await app.apiClient.request({
            url: active ? 'agentCodeMode:revoke' : 'agentCodeMode:grant',
            method: 'post',
            data: { sessionId: target, ...(!active ? { selections: result.items } : {}) },
          });
          message.success(t(active ? 'Code Mode revoked' : 'Code Mode allowed for this conversation'));
        },
      });
    } catch {
      message.error(t('Code Mode request failed.'));
    } finally {
      setLoading(false);
    }
  };
  return (
    <span onClick={(event) => event.stopPropagation()}>
      <Button
        type="text"
        icon={<CodeOutlined />}
        loading={loading}
        disabled={!runtime || runtime.chatBoxModel.readonly}
        onClick={open}
      >
        {t('Code Mode — read data')}
      </Button>
      {holder}
    </span>
  );
});
