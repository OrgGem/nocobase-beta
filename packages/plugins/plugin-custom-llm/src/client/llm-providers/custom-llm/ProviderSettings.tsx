// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { SchemaComponent } from '@nocobase/client';
import { tval } from '@nocobase/utils/client';
import { namespace } from '../../locale';

export const ProviderSettingsForm: React.FC = () => {
  return (
    <SchemaComponent
      schema={{
        type: 'void',
        properties: {
          apiKey: {
            title: tval('API Key', { ns: namespace }),
            type: 'string',
            required: true,
            'x-decorator': 'FormItem',
            'x-component': 'TextAreaWithGlobalScope',
          },
          apiMode: {
            title: tval('API mode', { ns: namespace }),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': 'Select',
            enum: [
              { value: 'auto', label: tval('Automatic', { ns: namespace }) },
              { value: 'chat-completions', label: tval('Chat Completions', { ns: namespace }) },
            ],
            description: tval('API mode description', { ns: namespace }),
          },
          claudeModelAliases: {
            title: tval('Claude model aliases', { ns: namespace }),
            type: 'array',
            'x-decorator': 'FormItem',
            'x-component': 'Select',
            'x-component-props': {
              mode: 'tags',
              tokenSeparators: [','],
              placeholder: tval('Enter exact model aliases', { ns: namespace }),
            },
            description: tval('Claude model aliases description', { ns: namespace }),
          },
          maxCompletionTokens: {
            title: tval('Max completion tokens', { ns: namespace }),
            type: 'number',
            'x-decorator': 'FormItem',
            'x-component': 'InputNumber',
            'x-component-props': {
              placeholder: '-1',
              min: -1,
              step: 1024,
              style: { width: '100%' },
            },
            description: tval('Max completion tokens description', { ns: namespace }),
          },
          disableStream: {
            title: tval('Disable streaming', { ns: namespace }),
            type: 'boolean',
            'x-decorator': 'FormItem',
            'x-component': 'Checkbox',
            'x-content': tval('Disable streaming description', { ns: namespace }),
          },
          enableReasoning: {
            title: tval('Enable reasoning', { ns: namespace }),
            type: 'boolean',
            'x-decorator': 'FormItem',
            'x-component': 'Checkbox',
            'x-content': tval('Enable reasoning description', { ns: namespace }),
          },
          streamKeepAlive: {
            title: tval('Stream keepalive', { ns: namespace }),
            type: 'boolean',
            'x-decorator': 'FormItem',
            'x-component': 'Checkbox',
            'x-content': tval('Stream keepalive description', { ns: namespace }),
          },
          keepAliveIntervalMs: {
            title: tval('Keepalive interval (ms)', { ns: namespace }),
            type: 'number',
            'x-decorator': 'FormItem',
            'x-component': 'InputNumber',
            'x-component-props': {
              placeholder: '5000',
              min: 1000,
              step: 1000,
              style: { width: '100%' },
            },
            description: tval('Keepalive interval description', { ns: namespace }),
            'x-reactions': {
              dependencies: ['.streamKeepAlive'],
              fulfill: { state: { visible: '{{$deps[0]}}' } },
            },
          },
          timeout: {
            title: tval('Timeout (ms)', { ns: namespace }),
            type: 'number',
            'x-decorator': 'FormItem',
            'x-component': 'InputNumber',
            'x-component-props': {
              placeholder: '1800000',
              min: 0,
              step: 1000,
              style: { width: '100%' },
            },
            description: tval('Timeout description', { ns: namespace }),
          },
          requestConfig: {
            title: tval('Request config (JSON)', { ns: namespace }),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': 'Input.TextArea',
            'x-component-props': {
              placeholder: JSON.stringify(
                {
                  extraHeaders: {},
                  extraBody: {},
                  modelKwargs: {},
                  useReasoningEffort: false,
                  useSessionPromptCache: false,
                },
                null,
                2,
              ),
              rows: 6,
              style: { fontFamily: 'monospace', fontSize: 12 },
            },
            description: tval('Request config description', { ns: namespace }),
          },
          responseConfig: {
            title: tval('Response config (JSON)', { ns: namespace }),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': 'Input.TextArea',
            'x-component-props': {
              placeholder: JSON.stringify(
                {
                  contentPath: 'auto',
                  reasoningKey: 'reasoning_content',
                  responseMapping: {
                    content: 'message.response',
                    tool_calls: 'message.tool_calls',
                    finish_reason: 'finish_reason',
                  },
                },
                null,
                2,
              ),
              rows: 8,
              style: { fontFamily: 'monospace', fontSize: 12 },
            },
            description: tval('Response config description', { ns: namespace }),
          },
          modelsConfig: {
            title: tval('Models config (JSON)', { ns: namespace }),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': 'Input.TextArea',
            'x-component-props': {
              placeholder: JSON.stringify(
                {
                  path: 'models',
                  auth: 'bearer',
                  headers: {},
                  dataPath: 'data',
                  idPath: 'id',
                },
                null,
                2,
              ),
              rows: 6,
              style: { fontFamily: 'monospace', fontSize: 12 },
            },
            description: tval('Models config description', { ns: namespace }),
          },
        },
      }}
    />
  );
};
