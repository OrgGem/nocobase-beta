// SPDX-License-Identifier: Apache-2.0
import type { Context } from '@nocobase/actions';
import type { Context as HttpContext } from 'koa';
import type { Interaction, Provider } from 'oidc-provider';
import type { OidcProviderService } from './service';

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export async function handleInteraction(ctx: HttpContext, provider: Provider, service: OidcProviderService) {
  const { origin } = service.getProviderContext(ctx);
  ctx.withoutDataWrapping = true;
  ctx.set('Cache-Control', 'no-store');
  if (!['GET', 'POST'].includes(ctx.method)) ctx.throw(405);
  let details: Interaction;
  try {
    details = await provider.interactionDetails(ctx.req, ctx.res);
  } catch {
    ctx.throw(400, ctx.t('The authorization request has expired.', { ns: 'plugin-idp-oidc-provider' }));
  }
  const appPrefix = service.app.name === 'main' ? '' : `/apps/${encodeURIComponent(service.app.name)}`;
  const publicPath = (process.env.APP_PUBLIC_PATH || '').replace(/\/$/, '');
  if (ctx.method === 'GET' && ctx.get('x-oidc-interaction') !== '1') {
    ctx.redirect(`${publicPath}${appPrefix}/oidc-provider/interaction/${encodeURIComponent(details.uid)}`);
    return;
  }
  const client = await provider.Client.find(String(details.params.client_id));
  if (!client) ctx.throw(400);
  if (ctx.method === 'GET') {
    ctx.body = {
      prompt: details.prompt.name,
      clientName: client.clientName || client.clientId,
      scopes: String(details.params.scope || ''),
    };
    return;
  }
  // Interaction cookies alone must never authorize a cross-origin consent submission.
  if (ctx.get('origin') !== origin || ctx.get('x-oidc-interaction') !== '1') ctx.throw(403);
  const body = ctx.request.body as { action?: string } | undefined;
  if (body?.action === 'cancel') {
    ctx.body = {
      redirectTo: await provider.interactionResult(
        ctx.req,
        ctx.res,
        { error: 'access_denied' },
        { mergeWithLastSubmission: false },
      ),
    };
    return;
  }
  let accountId: string | undefined;
  let signInTime: number | undefined;
  try {
    if (ctx.getBearerToken()) {
      const auth = await service.app.authManager.get(ctx.get('x-authenticator') || 'basic', ctx as Context);
      const result = await auth.checkToken();
      if (result.user) accountId = String(result.user.id);
      signInTime = result.signInTime;
    }
  } catch (error) {
    ctx.logger?.debug('OIDC session bridge rejected', {
      reason: error instanceof Error ? error.message : 'Authentication failed',
    });
    accountId = undefined;
  }
  if (!accountId) {
    ctx.body = { prompt: 'login', reauthenticate: true };
    return;
  }
  if (details.prompt.name === 'login' && body?.action === 'login') {
    const force =
      String(details.params.prompt || '')
        .split(' ')
        .includes('login') || details.params.max_age !== undefined;
    if (force && (!signInTime || Math.floor(signInTime / 1000) < details.iat)) {
      ctx.body = { prompt: 'login', reauthenticate: true };
      return;
    }
    ctx.body = {
      redirectTo: await provider.interactionResult(
        ctx.req,
        ctx.res,
        {
          login: { accountId, ...(signInTime ? { ts: Math.floor(signInTime / 1000) } : {}) },
        },
        { mergeWithLastSubmission: false },
      ),
    };
    return;
  }
  if (details.prompt.name !== 'consent' || body?.action !== 'consent' || details.session?.accountId !== accountId)
    ctx.throw(400);
  const grant = details.grantId
    ? await provider.Grant.find(details.grantId)
    : new provider.Grant({ accountId, clientId: client.clientId });
  if (!grant) ctx.throw(400);
  const missing = details.prompt.details;
  const scope = strings(missing.missingOIDCScope);
  if (scope.length) grant.addOIDCScope(scope.join(' '));
  const claims = strings(missing.missingOIDCClaims);
  if (claims.length) grant.addOIDCClaims(claims);
  ctx.body = {
    redirectTo: await provider.interactionResult(
      ctx.req,
      ctx.res,
      { consent: { grantId: await grant.save() } },
      { mergeWithLastSubmission: true },
    ),
  };
}
