/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import {
  ElasticsearchDataSource,
  buildClientOptions,
  getElasticsearchConnectionOptions,
  normalizeCaFingerprint,
  normalizeElasticsearchCollectionNames,
} from '../data-source/ElasticsearchDataSource';
import { mergeStoredElasticsearchSecrets } from '../plugin';

describe('elasticsearch data source helpers & ES 8.x connection options', () => {
  it('normalizes selected collection names from strings and table rows', () => {
    expect(
      normalizeElasticsearchCollectionNames([
        'logs-2026',
        { name: 'products', selected: true },
        { name: 'ignored', selected: false },
        { value: 'events' },
        'logs-2026',
      ]),
    ).toEqual(['logs-2026', 'products', 'events']);
  });

  it('extracts nested connection options from datasource payloads', () => {
    expect(
      getElasticsearchConnectionOptions({
        key: 'elastic',
        options: {
          nodes: 'http://localhost:9200',
          indexPattern: 'sample-*',
        },
      }),
    ).toMatchObject({
      nodes: 'http://localhost:9200',
      indexPattern: 'sample-*',
    });
  });

  it('builds ES 8.x ClientOptions for CA fingerprint, PEM cert, Bearer token, API key, and Cloud ID', () => {
    const rawFp = 'AA:BB:CC:DD:' + '0123456789abcdef'.repeat(3) + '01234567';
    const normalizedFp = normalizeCaFingerprint(rawFp);
    expect(normalizedFp).toHaveLength(64);
    expect(normalizedFp.startsWith('aabbccdd')).toBe(true);

    const fpClientOpts = buildClientOptions({
      nodes: 'https://es1.local:9200, https://es2.local:9200',
      authMode: 'bearer',
      bearerToken: 'aae_service_token_123',
      tlsMode: 'caFingerprint',
      caFingerprint: rawFp,
      tlsServerName: 'es.internal',
      requestTimeoutMs: 45000,
      maxRetries: 5,
      compression: true,
    });
    expect(fpClientOpts).toMatchObject({
      nodes: ['https://es1.local:9200', 'https://es2.local:9200'],
      auth: { bearer: 'aae_service_token_123' },
      caFingerprint: normalizedFp,
      tls: { rejectUnauthorized: false, servername: 'es.internal' },
      requestTimeout: 45000,
      maxRetries: 5,
      compression: true,
    });

    const cloudClientOpts = buildClientOptions({
      endpointMode: 'cloud',
      cloudId: 'logs-prod:dXMtZWFzdC0xLmF3cy5mb3VuZC5pbzo0NDMkYWJjJGRlZg==',
      apiKey: 'myId:mySecret',
    });
    expect(cloudClientOpts.cloud).toEqual({
      id: 'logs-prod:dXMtZWFzdC0xLmF3cy5mb3VuZC5pbzo0NDMkYWJjJGRlZg==',
    });
    expect(cloudClientOpts.auth).toEqual({
      apiKey: Buffer.from('myId:mySecret').toString('base64'),
    });

    expect(() => normalizeCaFingerprint('invalid-short-fp')).toThrow(/64 hexadecimal/);
  });

  it('preserves existing stored secrets when omitted during edit while redacting publicOptions', () => {
    const existing = {
      nodes: 'https://es:9200',
      authMode: 'apiKey' as const,
      apiKey: 'id1:secret1',
      tlsMode: 'caCert' as const,
      caCert: '-----BEGIN CERTIFICATE-----\nMIIB...\n-----END CERTIFICATE-----',
    };

    const merged = mergeStoredElasticsearchSecrets(existing, {
      nodes: 'https://es-new:9200',
      authMode: 'apiKey',
      apiKey: '',
      tlsMode: 'caCert',
      caCert: '',
      hasApiKey: true,
      hasCaCert: true,
    });

    expect(merged.apiKey).toBe('id1:secret1');
    expect(merged.caCert).toContain('BEGIN CERTIFICATE');
    expect(merged.hasApiKey).toBeUndefined();
    expect(merged.rejectUnauthorized).toBe(true);
  });

  it('discovers ES 8.x Data Streams via _resolve/index and supports index-scoped 403 fallback in testConnection', async () => {
    const server: Server = createServer((req, res) => {
      res.setHeader('x-elastic-product', 'Elasticsearch');
      res.setHeader('content-type', 'application/json');

      if (req.url === '/') {
        // Simulate least-privilege index-scoped API key denied on root cluster info
        res.statusCode = 403;
        res.end(JSON.stringify({ error: { type: 'security_exception', reason: 'unauthorized for /' }, status: 403 }));
        return;
      }
      if (req.url?.includes('_field_caps')) {
        res.end(JSON.stringify({ fields: { '@timestamp': { date: { searchable: true, aggregatable: true } } } }));
        return;
      }
      if (req.url?.includes('_resolve/index')) {
        res.end(
          JSON.stringify({
            indices: [{ name: 'app-events-2026', open: true }],
            data_streams: [{ name: 'logs-nginx.access-default' }],
            aliases: [{ name: 'logs-active' }],
          }),
        );
        return;
      }
      if (req.url?.includes('_cat/indices')) {
        // Simulate _cat/indices returning hidden .ds-* backing index or 403 under least-privilege role
        res.statusCode = 403;
        res.end(JSON.stringify({ error: { type: 'security_exception' }, status: 403 }));
        return;
      }
      res.end('{}');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const nodes = `http://127.0.0.1:${port}`;

    try {
      const ok = await ElasticsearchDataSource.testConnection({
        nodes,
        authMode: 'apiKey',
        apiKey: 'scoped:key',
        indexPattern: 'logs-*',
      });
      expect(ok).toBe(true);

      const indices = await ElasticsearchDataSource.readIndices({
        nodes,
        indexPattern: 'logs-*',
      });
      expect(indices).toEqual([
        { name: 'app-events-2026' },
        { name: 'logs-active' },
        { name: 'logs-nginx.access-default' },
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
