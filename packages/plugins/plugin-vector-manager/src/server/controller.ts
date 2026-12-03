/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export class ControllerError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class ControllerClient {
  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async request(
    path:
      | '/overview'
      | '/logs'
      | '/audit'
      | '/control'
      | '/config'
      | '/config/validate'
      | '/config/apply'
      | '/config/rollback',
    query = '',
    body?: Record<string, unknown>,
  ) {
    const token = this.env.VECTOR_MANAGER_TOKEN;
    const base = this.env.VECTOR_MANAGER_URL;
    if (!base || !token || token.length < 32) throw new ControllerError(503, 'Controller is not configured');
    let url: URL;
    try {
      url = new URL(base);
    } catch {
      throw new ControllerError(503, 'Controller is not configured');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new ControllerError(503, 'Controller is not configured');
    }
    // The destination is deployment-owned. User parameters can never select a host or path.
    url.pathname = path;
    url.search = query;
    url.hash = '';
    try {
      const response = await this.fetcher(url, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(path.startsWith('/config/') ? 120000 : 45000),
        redirect: 'error',
      });
      if (!response.ok) {
        const status = [400, 409].includes(response.status) ? response.status : 503;
        throw new ControllerError(status, status === 409 ? 'Control operation conflict' : 'Controller request failed');
      }
      return (await response.json()) as unknown;
    } catch (error) {
      if (error instanceof ControllerError) throw error;
      throw new ControllerError(503, 'Controller request failed');
    }
  }
}
