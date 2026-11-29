/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createServer, type IncomingMessage, type Server } from 'http';
import type { AddressInfo } from 'net';
import { createMockServer, type MockServer } from '@nocobase/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import PluginDataSourceElasticsearch from '../../../../plugin-data-source-elasticsearch/src/server/plugin';
import PluginElasticReportServer from '../plugin';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

describe('plugin-elastic-report REST, DataSource reuse, ACL, and MCP integration', () => {
  let app: MockServer;
  let upstream: Server;
  let esUrl = '';
  let viewerAgent: ReturnType<MockServer['agent']>;
  let builderAgent: ReturnType<MockServer['agent']>;
  const capturedSearchBodies: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    upstream = createServer(async (req, res) => {
      const url = req.url || '/';
      const rawBody = await readBody(req);
      res.setHeader('x-elastic-product', 'Elasticsearch');
      res.setHeader('content-type', 'application/json');

      if (req.method === 'HEAD' || url === '/') {
        res.statusCode = 200;
        res.end(JSON.stringify({ name: 'mock-es', version: { number: '8.17.0' } }));
        return;
      }

      if (url.includes('_cluster/health')) {
        res.end(JSON.stringify({ cluster_name: 'test-es', status: 'green' }));
        return;
      }

      if (url.includes('_cat/indices')) {
        res.end(JSON.stringify([{ index: 'logs-2026.11.29' }, { index: 'logs-2026.11.30' }]));
        return;
      }

      if (url.includes('_field_caps')) {
        res.end(
          JSON.stringify({
            indices: ['logs-2026.11.29', 'logs-2026.11.30'],
            fields: {
              '@timestamp': {
                date: { type: 'date', searchable: true, aggregatable: true },
              },
              service: {
                text: { type: 'text', searchable: true, aggregatable: false },
              },
              'service.keyword': {
                keyword: { type: 'keyword', searchable: true, aggregatable: true },
              },
              status: {
                integer: { type: 'integer', searchable: true, aggregatable: true },
              },
              latency_ms: {
                double: { type: 'double', searchable: true, aggregatable: true },
              },
            },
          }),
        );
        return;
      }

      if (url.includes('_mapping')) {
        res.end(
          JSON.stringify({
            'logs-2026.11.30': {
              mappings: {
                properties: {
                  '@timestamp': { type: 'date' },
                  service: { type: 'text', fields: { keyword: { type: 'keyword' } } },
                  status: { type: 'integer' },
                },
              },
            },
          }),
        );
        return;
      }

      if (url.includes('_search')) {
        const parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        capturedSearchBodies.push(parsedBody);
        res.end(
          JSON.stringify({
            took: 5,
            hits: {
              total: { value: 2, relation: 'eq' },
              hits: [
                {
                  _index: 'logs-2026.11.30',
                  _id: 'hit-1',
                  sort: [1732920000000],
                  _source: {
                    '@timestamp': '2026-11-30T01:00:00Z',
                    service: 'checkout',
                    status: 502,
                    latency_ms: 340,
                  },
                },
                {
                  _index: 'logs-2026.11.30',
                  _id: 'hit-2',
                  sort: [1732910000000],
                  _source: {
                    '@timestamp': '2026-11-30T00:50:00Z',
                    service: 'checkout',
                    status: 500,
                    latency_ms: 210,
                  },
                },
              ],
            },
            aggregations: {
              es_time_histogram: {
                buckets: [{ key_as_string: '2026-11-30T00:00:00Z', key: 1732910000000, doc_count: 2 }],
              },
              es_buckets: {
                buckets: [{ key: 'checkout', doc_count: 2, es_metric: { value: 275 } }],
              },
            },
          }),
        );
        return;
      }

      res.end(JSON.stringify({}));
    });

    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    esUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

    app = await createMockServer({
      acl: true,
      resourcer: {
        prefix: '/api',
      },
      plugins: [
        'field-sort',
        'system-settings',
        'users',
        'auth',
        'acl',
        'data-source-manager',
        'data-source-main',
        'error-handler',
        [PluginDataSourceElasticsearch, { name: 'plugin-data-source-elasticsearch' }],
        [PluginElasticReportServer, { name: 'plugin-elastic-report' }],
      ],
    });

    // Register an Elasticsearch data source record as plugin-data-source-elasticsearch does
    await app.db.getRepository('dataSources').create({
      values: {
        key: 'es_logs_cluster',
        displayName: 'ES Logs Cluster',
        type: 'elasticsearch',
        enabled: true,
        options: {
          nodes: esUrl,
          indexPattern: 'logs-*',
          addAllCollections: false,
          selectedCollections: [],
          password: 'super-secret-password',
        },
      },
    });

    for (const roleName of ['report-viewer', 'report-builder']) {
      await app.db.getRepository('roles').create({
        values: {
          name: roleName,
          title: roleName,
          snippets: roleName === 'report-builder' ? ['pm.elastic-report'] : [],
        },
      });
      const user = await app.db.getRepository('users').create({
        values: { username: roleName, roles: [roleName] },
      });
      const agent = await app.agent().login(user, roleName);
      if (roleName === 'report-viewer') viewerAgent = agent;
      else builderAgent = agent;
    }
    app.acl.getRole('report-builder').snippets.add('pm.elastic-report');
  }, 120000);

  afterAll(async () => {
    await app?.destroy();
    if (upstream) {
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('blocks unprivileged viewers from managing connections or saving reports while never leaking ES secrets', async () => {
    const deniedConn = await viewerAgent.resource('esReportService').listConnections();
    expect(deniedConn.status).toBe(403);

    const allowedConn = await builderAgent.resource('esReportService').listConnections();
    expect(allowedConn.status).toBe(200);
    expect(allowedConn.body.data).toEqual([
      expect.objectContaining({
        key: 'es_logs_cluster',
        displayName: 'ES Logs Cluster',
      }),
    ]);
    expect(JSON.stringify(allowedConn.body)).not.toContain('super-secret-password');
  });

  it('supports full AI Employee MCP workflow over /api/elastic-report-mcp and enforces viewer/builder ACL', async () => {
    // 1. Unauthenticated request to MCP endpoint is rejected
    const anonRes = await app
      .agent()
      .post('/api/elastic-report-mcp')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect([401, 403]).toContain(anonRes.status);

    // 2. Initialize & list tools as report-builder
    const initRes = await builderAgent
      .post('/api/elastic-report-mcp')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    expect(initRes.status).toBe(200);
    expect(initRes.body.result.serverInfo.name).toBe('elastic-report');

    const listToolsRes = await builderAgent
      .post('/api/elastic-report-mcp')
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(listToolsRes.status).toBe(200);
    const toolNames = (listToolsRes.body.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        'es_list_connections',
        'es_upsert_data_view',
        'es_inspect_fields',
        'es_preview_report',
        'es_save_report',
        'es_list_reports',
      ]),
    );

    // 3. Viewer cannot invoke write MCP tool `es_upsert_data_view`
    const viewerWriteMcp = await viewerAgent.post('/api/elastic-report-mcp').send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'es_upsert_data_view',
        arguments: {
          title: 'Unauthorized DV',
          dataSourceKey: 'es_logs_cluster',
          indexPattern: 'logs-*',
        },
      },
    });
    expect(viewerWriteMcp.status).toBe(200);
    expect(viewerWriteMcp.body.result.isError).toBe(true);
    expect(viewerWriteMcp.body.result.content[0].text).toContain('403');

    // 4. Builder creates Data View via MCP -> auto-detects @timestamp via _field_caps
    const createDvMcp = await builderAgent.post('/api/elastic-report-mcp').send({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'es_upsert_data_view',
        arguments: {
          title: 'Production Logs',
          dataSourceKey: 'es_logs_cluster',
          indexPattern: 'logs-*',
        },
      },
    });
    expect(createDvMcp.body.result.isError).toBe(false);
    const dvPayload = JSON.parse(createDvMcp.body.result.content[0].text) as {
      dataView: { id: number; timeField: string };
      fieldCount: number;
    };
    expect(dvPayload.dataView.timeField).toBe('@timestamp');
    expect(dvPayload.fieldCount).toBe(5);

    // 5. Builder previews and saves a Kibana Table Report via MCP
    const previewMcp = await builderAgent.post('/api/elastic-report-mcp').send({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'es_preview_report',
        arguments: {
          dataViewId: dvPayload.dataView.id,
          spec: {
            visualization: 'table',
            query: 'status >= 500 AND service: "checkout"',
            sort: [{ field: 'service', order: 'asc' }],
            timeRange: { preset: 'last_24h' },
          },
        },
      },
    });
    expect(previewMcp.body.result.isError).toBe(false);
    const previewData = JSON.parse(previewMcp.body.result.content[0].text) as { total: number };
    expect(previewData.total).toBe(2);

    const saveMcp = await builderAgent.post('/api/elastic-report-mcp').send({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'es_save_report',
        arguments: {
          title: 'Checkout 5xx Errors',
          dataViewId: dvPayload.dataView.id,
          published: true,
          spec: {
            visualization: 'table',
            query: 'status >= 500',
            filters: [{ field: 'service', operator: 'eq', value: 'checkout' }],
            sort: [{ field: '@timestamp', order: 'desc' }],
            timeRange: { preset: 'last_24h' },
            columns: ['@timestamp', 'service', 'status', 'latency_ms'],
          },
        },
      },
    });
    expect(saveMcp.body.result.isError).toBe(false);
    const savedReportPayload = JSON.parse(saveMcp.body.result.content[0].text) as {
      report: { id: number; title: string };
    };

    // 6. Regular page viewer can list published reports (for ReportSelect), fetch GET getReportMeta?reportId=..., and execute the saved report with interactive overrides!
    const publishedList = await viewerAgent.get('/api/esReportService:listPublishedReports?search=Checkout');
    expect(publishedList.status).toBe(200);
    expect(publishedList.body.data).toEqual([
      expect.objectContaining({
        id: savedReportPayload.report.id,
        title: 'Checkout 5xx Errors',
      }),
    ]);

    const metaRes = await viewerAgent.get(
      `/api/esReportService:getReportMeta?reportId=${savedReportPayload.report.id}`,
    );
    expect(metaRes.status).toBe(200);
    expect(metaRes.body.data.report.title).toBe('Checkout 5xx Errors');
    expect(metaRes.body.data.fields.length).toBeGreaterThan(0);

    const runRes = await viewerAgent.resource('esReportService').runReport({
      values: {
        reportId: savedReportPayload.report.id,
        overrides: {
          query: 'status >= 502',
          page: 1,
        },
      },
    });
    expect(runRes.status).toBe(200);
    expect(runRes.body.data.result.total).toBe(2);
    expect(runRes.body.data.result.rows[0].source.service).toBe('checkout');
    expect(capturedSearchBodies.length).toBeGreaterThanOrEqual(2);
  });
});
