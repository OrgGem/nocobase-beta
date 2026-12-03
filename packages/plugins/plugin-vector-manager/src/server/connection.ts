/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { ControllerClient, ControllerError } from './controller';

export interface StoredConnection {
  id: string;
  url: string | null;
  encryptedToken: string | null;
  revision: number;
  updatedBy: string | null;
}

export interface ConnectionStore {
  read(): Promise<StoredConnection | null>;
  write(expectedRevision: number, values: Omit<StoredConnection, 'id'>): Promise<boolean>;
}

export function normalizeOrigin(value: unknown): string {
  try {
    if (typeof value !== 'string' || value.length > 512) throw new Error();
    const url = new URL(value);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new ControllerError(400, 'Invalid controller URL');
  }
}

export class ConnectionService {
  constructor(
    private readonly store: ConnectionStore,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  allowedOrigins() {
    return [
      ...new Set(
        [this.env.VECTOR_MANAGER_URL, ...(this.env.VECTOR_MANAGER_ALLOWED_ORIGINS || '').split(',')]
          .filter(Boolean)
          .map(normalizeOrigin),
      ),
    ];
  }

  private key() {
    const secret = this.env.VECTOR_MANAGER_ENCRYPTION_KEY || this.env.APP_KEY;
    if (!secret || secret.length < 32) throw new ControllerError(503, 'Connection encryption key is not configured');
    return Buffer.from(hkdfSync('sha256', secret, 'plugin-vector-manager', 'connection-v1', 32));
  }

  private seal(token: string, url: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    cipher.setAAD(Buffer.from(url));
    const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return [
      'v1',
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      ciphertext.toString('base64url'),
    ].join('.');
  }

  private open(value: string, url: string) {
    try {
      const [version, iv, tag, data, extra] = value.split('.');
      if (version !== 'v1' || !iv || !tag || !data || extra) throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', this.key(), Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(url));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    } catch {
      throw new ControllerError(503, 'Unable to decrypt controller credential');
    }
  }

  async current() {
    const stored = await this.store.read();
    const url = normalizeOrigin(stored?.url || this.env.VECTOR_MANAGER_URL);
    if (!this.allowedOrigins().includes(url)) throw new ControllerError(400, 'Controller origin is not allowed');
    const token = stored?.encryptedToken ? this.open(stored.encryptedToken, url) : this.env.VECTOR_MANAGER_TOKEN;
    if (!token || token.length < 32) throw new ControllerError(503, 'Controller is not configured');
    return { url, token, revision: stored?.revision || 0, source: stored?.url ? 'database' : 'environment' };
  }

  async describe() {
    const stored = await this.store.read();
    return {
      url: stored?.url || this.env.VECTOR_MANAGER_URL || '',
      hasToken: Boolean(stored?.encryptedToken || this.env.VECTOR_MANAGER_TOKEN),
      revision: stored?.revision || 0,
      source: stored?.url ? 'database' : 'environment',
      allowedOrigins: this.allowedOrigins(),
    };
  }

  async candidate(values: Record<string, unknown>) {
    const url = normalizeOrigin(values.url);
    if (!this.allowedOrigins().includes(url)) throw new ControllerError(400, 'Controller origin is not allowed');
    let token = values.password;
    if (token === undefined || token === '') {
      const previous = await this.current();
      if (url !== previous.url)
        throw new ControllerError(400, 'A new credential is required when changing the controller');
      token = previous.token;
    }
    if (typeof token !== 'string' || token.length < 32 || token.length > 4096 || /[\r\n]/.test(token)) {
      throw new ControllerError(400, 'Invalid controller credential');
    }
    return { url, token };
  }

  async client() {
    const connection = await this.current();
    return new ControllerClient(
      { VECTOR_MANAGER_URL: connection.url, VECTOR_MANAGER_TOKEN: connection.token },
      this.fetcher,
    );
  }

  async test(values: Record<string, unknown>) {
    const connection = await this.candidate(values);
    const result = (await new ControllerClient(
      { VECTOR_MANAGER_URL: connection.url, VECTOR_MANAGER_TOKEN: connection.token },
      this.fetcher,
    ).request('/overview')) as { vectorHealthy?: unknown; container?: { name?: unknown } };
    if (typeof result?.vectorHealthy !== 'boolean') throw new ControllerError(400, 'Unexpected controller response');
    return { connected: true, vectorHealthy: result.vectorHealthy };
  }

  async save(values: Record<string, unknown>, actor: string) {
    if (!Number.isSafeInteger(values.revision) || Number(values.revision) < 0) {
      throw new ControllerError(400, 'Invalid connection revision');
    }
    const connection = await this.candidate(values);
    const encryptedToken = this.seal(connection.token, connection.url);
    await this.test(values);
    const revision = Number(values.revision);
    if (
      !(await this.store.write(revision, {
        url: connection.url,
        encryptedToken,
        revision: revision + 1,
        updatedBy: actor,
      }))
    ) {
      throw new ControllerError(409, 'Connection changed; reload before saving');
    }
    return this.describe();
  }
}
