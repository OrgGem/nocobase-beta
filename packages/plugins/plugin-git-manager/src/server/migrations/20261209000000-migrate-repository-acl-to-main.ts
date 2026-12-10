/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Migration } from '@nocobase/server';
import { uid } from '@nocobase/utils';
import { ACLRole } from '@nocobase/acl';
import { GIT_CONFIGURATION_ACTIONS } from '../configuration-access';
import type { Model } from '@nocobase/database';
import {
  GIT_READ_ACTIONS,
  GIT_WRITE_ACTIONS,
  REPOSITORY_READ_ACTIONS,
  preserveConfigurationActions,
} from '../actions/role-permissions';

export default class MigrateRepositoryAclToMain extends Migration {
  on = 'afterLoad';

  async up() {
    const resourceIds = await this.db.sequelize.transaction(async (transaction) => {
      const resources = await this.db.getRepository('rolesResources').find({
        filter: { name: ['gitRepositories', 'gitManager'] },
        appends: ['actions', 'actions.scope'],
        transaction,
      });
      const ids: Array<number | string> = [];
      const resourceRepo = this.db.getRepository('dataSourcesRolesResources');
      for (const resource of resources) {
        const name = resource.get('name') as keyof typeof GIT_CONFIGURATION_ACTIONS;
        const roleName = resource.get('roleName') as string;
        const role = await this.db.getRepository('roles').findOne({ filterByTk: roleName, transaction });
        if (!role) continue;
        const existing = await resourceRepo.findOne({ filter: { name, roleName, dataSourceKey: 'main' }, transaction });
        // A main-data-source configuration is authoritative. Never replace it with older legacy rows.
        if (existing) continue;
        await this.db.getRepository('dataSourcesRoles').firstOrCreate({
          filterKeys: ['roleName', 'dataSourceKey'],
          values: { id: uid(), roleName, dataSourceKey: 'main', strategy: role.get('strategy') },
          transaction,
          hooks: false,
        });
        const target = await resourceRepo.create({
          values: {
            id: this.app.snowflakeIdGenerator.generate().toString(),
            name,
            roleName,
            dataSourceKey: 'main',
            usingActionsConfig: resource.get('usingActionsConfig'),
          },
          transaction,
          hooks: false,
        });
        const managedActions: readonly string[] =
          name === 'gitRepositories' ? REPOSITORY_READ_ACTIONS : [...GIT_READ_ACTIONS, ...GIT_WRITE_ACTIONS];
        for (const action of (resource.get('actions') || []) as Model[]) {
          const scope = action.get('scope') as Model | null;
          let scopeId: number | string | null = null;
          if (scope) {
            const newScope = await this.db.getRepository('dataSourcesRolesResourcesScopes').create({
              values: {
                id: this.app.snowflakeIdGenerator.generate().toString(),
                key: scope.get('key') === 'own' ? 'own' : uid(),
                dataSourceKey: 'main',
                resourceName: name,
                scope: scope.get('scope'),
              },
              transaction,
              hooks: false,
            });
            scopeId = newScope.get('id');
          }
          const fields = action.get('fields');
          const generatedEmptyFields =
            managedActions.includes(action.get('name')) && Array.isArray(fields) && fields.length === 0;
          await this.db.getRepository('dataSourcesRolesResourcesActions').create({
            values: {
              id: this.app.snowflakeIdGenerator.generate().toString(),
              rolesResourceId: target.get('id'),
              name: action.get('name'),
              fields: generatedEmptyFields ? null : fields,
              scopeId,
            },
            transaction,
            hooks: false,
          });
        }
        // Legacy scope writes shadowed these snippets. Restore only the configuration grants owned by the role.
        const aclRole = new ACLRole(this.app.acl, roleName);
        aclRole.snippets = new Set((role.get('snippets') || []) as string[]);
        const configurationActions: readonly string[] = GIT_CONFIGURATION_ACTIONS[name];
        const permissions = aclRole.snippetAllowed('gitAccounts:create')
          ? configurationActions
              .filter((action) => aclRole.snippetAllowed(`${name}:${action}`))
              .map((name) => ({ name }))
          : [];
        await preserveConfigurationActions(this.db, target, permissions, transaction, () =>
          this.app.snowflakeIdGenerator.generate().toString(),
        );
        ids.push(target.get('id'));
      }
      return ids;
    });
    for (const id of resourceIds) {
      const resource = await this.db.getRepository('dataSourcesRolesResources').findOne({ filterByTk: id });
      await this.db.getRepository('dataSourcesRolesResources').update({
        filterByTk: id,
        values: { usingActionsConfig: resource.get('usingActionsConfig') },
      });
    }
  }
}
