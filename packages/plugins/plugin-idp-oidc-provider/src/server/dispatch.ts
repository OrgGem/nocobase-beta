// SPDX-License-Identifier: Apache-2.0
import type { Context } from 'koa';
import type { Provider } from 'oidc-provider';
import inject from 'light-my-request';

export async function dispatch(ctx: Context, provider: Provider, mountPath: string) {
  const body = ctx.request.body;
  const contentType = ctx.get('content-type');
  const payload =
    body === undefined || body === null
      ? undefined
      : contentType.includes('application/x-www-form-urlencoded')
        ? new URLSearchParams(body as Record<string, string>).toString()
        : typeof body === 'string'
          ? body
          : JSON.stringify(body);
  const headers = {
    ...ctx.headers,
    host: new URL(provider.issuer).host,
    'x-forwarded-proto': new URL(provider.issuer).protocol.slice(0, -1),
  };
  delete headers['content-length'];
  delete headers['transfer-encoding'];
  const response = await inject(
    (req, res) => {
      // Preserve the mount prefix for oidc-provider's redirects and cookie paths, as a native Koa mount would.
      Object.assign(req, { originalUrl: req.url });
      req.url = req.url.slice(mountPath.length) || '/';
      return provider.callback()(req, res);
    },
    {
      method: ctx.method as 'GET' | 'POST' | 'OPTIONS',
      url: `${mountPath}${ctx.path.slice(ctx.path.lastIndexOf('/oidc') + 5)}${
        ctx.querystring ? `?${ctx.querystring}` : ''
      }`,
      headers,
      payload,
    },
  );
  ctx.withoutDataWrapping = true;
  ctx.status = response.statusCode;
  for (const [name, value] of Object.entries(response.headers)) {
    if (value !== undefined && !['content-length', 'transfer-encoding', 'connection'].includes(name))
      ctx.set(name, value as string | string[]);
  }
  ctx.body = response.rawPayload;
}
