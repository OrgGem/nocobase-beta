/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { ActionModel, ActionSceneEnum, Plugin, useApp } from '@nocobase/client-v2';
import { ADMIN, NAMESPACE, SOURCE, tExpr } from '../shared/lifecycle';
import { Settings } from '../shared/ui/Settings';
import { TaskForm } from '../shared/ui/TaskForm';
import type { TaskRecord } from '../shared/ui/TaskForm';

class TeamTaskCreateAction extends ActionModel {
  static scene = ActionSceneEnum.collection;
  defaultProps = { title: tExpr('Create task'), children: tExpr('Create task') };
}
class TeamTaskSubmitAction extends ActionModel {
  static scene = ActionSceneEnum.record;
  defaultProps = { title: tExpr('Submit stage'), children: tExpr('Submit stage') };
}
for (const [Model, key] of [
  [TeamTaskCreateAction, 'Create task'],
  [TeamTaskSubmitAction, 'Submit stage'],
] as const) {
  Model.define({
    label: tExpr(key),
    hide(ctx) {
      const collection = ctx.collection || ctx.blockModel?.collection;
      return collection?.name !== 'tasks' || collection?.dataSourceKey !== SOURCE;
    },
  });
  Model.registerFlow({
    key: 'taskCommand',
    title: tExpr(key),
    on: 'click',
    steps: {
      openForm: {
        handler(ctx) {
          const record = key === 'Submit stage' ? (ctx.model.context.record as TaskRecord) : undefined;
          if (key === 'Submit stage' && record?.id == null) {
            ctx.message.error(ctx.t('Open this task from the task table', { ns: NAMESPACE }));
            return;
          }
          ctx.viewer.dialog({
            title: ctx.t(key, { ns: NAMESPACE }),
            width: 560,
            content: (view) => (
              <TaskForm
                api={ctx.api}
                recordId={record?.id}
                onDone={() => {
                  view.close();
                  ctx.resource?.refresh();
                }}
              />
            ),
          });
        },
      },
    },
  });
}
function ModernSettings() {
  return <Settings api={useApp().apiClient} />;
}
export default class TeamTasksClientV2 extends Plugin {
  async load() {
    this.flowEngine.registerModels({ TeamTaskCreateAction, TeamTaskSubmitAction });
    this.pluginSettingsManager.addMenuItem({
      key: 'team-tasks',
      title: this.t('Team task lifecycle'),
      icon: 'CheckSquareOutlined',
      aclSnippet: ADMIN,
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'team-tasks',
      key: 'settings',
      title: this.t('Settings'),
      aclSnippet: ADMIN,
      componentLoader: async () => ({ default: ModernSettings }),
    });
    this.pluginSettingsManager.setPluginSettingsLink?.(this.options?.name || NAMESPACE, 'team-tasks');
  }
}
