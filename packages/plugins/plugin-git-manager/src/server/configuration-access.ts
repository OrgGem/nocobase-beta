/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

type ConfigurationRole = {
  snippetAllowed?: (path: string) => boolean;
  getResource(name: string): unknown;
};

type ConfigurationContext = {
  app: { acl: { getRole?: (name: string) => ConfigurationRole | undefined } };
  state?: { currentRoles?: unknown; currentUser?: unknown };
  action?: { resourceName?: string; actionName?: string };
};

/** Repository scopes do not revoke configuration snippets that the role already owns. */
export function hasGitConfigurationSnippet(ctx: ConfigurationContext): boolean {
  const { resourceName, actionName } = ctx.action || {};
  if (!resourceName || !actionName) return false;
  const roles = ctx.state?.currentRoles;
  if (!Array.isArray(roles)) return false;
  return roles.some((name) => {
    if (typeof name !== 'string') return false;
    const role = ctx.app.acl.getRole?.(name);
    return Boolean(
      role?.snippetAllowed?.('gitAccounts:create') && role.snippetAllowed(`${resourceName}:${actionName}`),
    );
  });
}

export const GIT_CONFIGURATION_ACTIONS = {
  gitRepositories: ['create', 'update', 'destroy'],
  gitManager: ['runtimeStatus', 'installGit'],
} as const;
