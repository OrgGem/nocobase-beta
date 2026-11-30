// SPDX-License-Identifier: Apache-2.0
import { resolve } from 'node:path';
import { Plugin } from '@nocobase/server';
import type { Context } from '@nocobase/actions';
import { OidcProviderService } from './service';
import { dispatch } from './dispatch';
import { handleInteraction } from './interaction';

export default class PluginIdpOidcProvider extends Plugin {
  service = new OidcProviderService(this.app);

  requiredPlugins() {
    return ['@nocobase/plugin-auth'];
  }

  private readonly onSignOut = async ({ ctx }: { ctx: Context }) => {
    const user = ctx.state.currentUser || ctx.auth?.user;
    if (user) await this.service.signOut(String(user.id));
  };

  async load() {
    await this.importCollections(resolve(__dirname, 'collections'));
    // Provider state and private key material are never exposed as collection resources.
    this.app.acl.allow('oidcProviderStates', '*', () => false);
    const base = `/${(process.env.API_BASE_PATH || '/api').split('/').filter(Boolean).join('/')}/oidc`;
    this.app.use(
      async (ctx, next) => {
        if (ctx.path !== base && !ctx.path.startsWith(`${base}/`)) return next();
        const provider = await this.service.ensureProviderForContext(ctx);
        const { issuerPath } = this.service.getProviderContext(ctx);
        if (/\/interaction\/[^/]+$/.test(ctx.path)) {
          await handleInteraction(ctx, provider, this.service);
          return;
        }
        await dispatch(ctx, provider, issuerPath);
      },
      { tag: 'custom-oidc-provider', after: 'bodyParser', before: 'dataSource' },
    );
    this.app.on('auth:signOut', this.onSignOut);
  }

  async remove() {
    this.app.off('auth:signOut', this.onSignOut);
  }
}
