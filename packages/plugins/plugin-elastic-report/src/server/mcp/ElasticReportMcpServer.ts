/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import { MCP_SERVER_NAME } from '../../shared/constants';
import type { ElasticReportToolDefinition } from './ElasticReportToolCatalog';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface McpSdkModules {
  McpServer: new (
    serverInfo: { name: string; version: string },
    options: { capabilities: { tools: Record<string, never> } },
  ) => {
    server: {
      setRequestHandler: (
        schema: unknown,
        handler: (request: { params: Record<string, unknown> }) => Promise<unknown>,
      ) => void;
    };
    connect: (transport: unknown) => Promise<void>;
    close: () => Promise<void>;
  };
  StreamableHTTPServerTransport: new (options: { sessionIdGenerator?: undefined }) => {
    onerror?: (err: unknown) => void;
    handleRequest: (req: unknown, res: unknown, body: unknown) => Promise<void>;
  };
  CallToolRequestSchema: unknown;
  ListToolsRequestSchema: unknown;
}

let sdkModulesPromise: Promise<McpSdkModules | null> | null = null;

function loadOptionalMcpSdk(): Promise<McpSdkModules | null> {
  if (!sdkModulesPromise) {
    sdkModulesPromise = Promise.all([
      import('@modelcontextprotocol/sdk/server/mcp.js'),
      import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
      import('@modelcontextprotocol/sdk/types.js'),
    ])
      .then(([mcpMod, httpMod, typesMod]) => ({
        McpServer: mcpMod.McpServer as unknown as McpSdkModules['McpServer'],
        StreamableHTTPServerTransport:
          httpMod.StreamableHTTPServerTransport as unknown as McpSdkModules['StreamableHTTPServerTransport'],
        CallToolRequestSchema: typesMod.CallToolRequestSchema,
        ListToolsRequestSchema: typesMod.ListToolsRequestSchema,
      }))
      .catch(() => null);
  }
  return sdkModulesPromise;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function serializeToolResult(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export class ElasticReportMcpServer {
  private readonly toolMap: Map<string, ElasticReportToolDefinition>;

  constructor(
    private readonly options: {
      version: string;
      tools: ElasticReportToolDefinition[];
      logger?: { error?: (...args: unknown[]) => void };
    },
  ) {
    this.toolMap = new Map(options.tools.map((tool) => [tool.name, tool]));
  }

  getToolsMetadata() {
    return this.options.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
  }

  async handleRequest(ctx: Context): Promise<void> {
    const method = (ctx.method || 'POST').toUpperCase();

    if (method === 'GET') {
      const accept = String(ctx.request?.headers?.accept || '');
      if (accept.includes('text/event-stream')) {
        // Stateless Streamable HTTP MCP servers return 405 on standalone SSE GET streams per MCP spec.
        ctx.withoutDataWrapping = true;
        ctx.status = 405;
        ctx.set('Allow', 'POST');
        ctx.body = {
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Method not allowed: stateless Streamable HTTP MCP endpoint' },
          id: null,
        };
        return;
      }
      ctx.withoutDataWrapping = true;
      ctx.status = 200;
      ctx.type = 'application/json';
      ctx.body = {
        name: MCP_SERVER_NAME,
        version: this.options.version,
        protocol: 'mcp-streamable-http',
        tools: this.getToolsMetadata(),
      };
      return;
    }

    if (method !== 'POST') {
      ctx.withoutDataWrapping = true;
      ctx.status = 405;
      ctx.set('Allow', 'GET, POST');
      ctx.body = {
        jsonrpc: '2.0',
        error: { code: -32000, message: `Unsupported HTTP method: ${method}` },
        id: null,
      };
      return;
    }

    const accept = String(ctx.request?.headers?.accept || '');
    const prefersEventStream = accept.includes('text/event-stream') && accept.includes('application/json');

    if (prefersEventStream) {
      const sdk = await loadOptionalMcpSdk();
      if (sdk && ctx.req && ctx.res && typeof ctx.res.writeHead === 'function') {
        await this.handleWithSdk(sdk, ctx);
        return;
      }
    }

    await this.handleStatelessJsonRpc(ctx);
  }

  private async handleWithSdk(sdk: McpSdkModules, ctx: Context): Promise<void> {
    const server = new sdk.McpServer(
      { name: MCP_SERVER_NAME, version: this.options.version },
      { capabilities: { tools: {} } },
    );

    server.server.setRequestHandler(sdk.ListToolsRequestSchema, async () => ({
      tools: this.getToolsMetadata(),
    }));

    server.server.setRequestHandler(sdk.CallToolRequestSchema, async (request) => {
      const toolName = typeof request.params?.name === 'string' ? request.params.name : '';
      const rawArgs = isRecord(request.params?.arguments) ? request.params.arguments : {};
      const tool = this.toolMap.get(toolName);
      if (!tool) {
        return {
          content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
          isError: true,
        };
      }
      try {
        const output = await tool.execute(rawArgs, ctx);
        return {
          content: [{ type: 'text', text: serializeToolResult(output) }],
          isError: false,
        };
      } catch (error) {
        return {
          content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
          isError: true,
        };
      }
    });

    const transport = new sdk.StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    transport.onerror = (err) => {
      this.options.logger?.error?.('[plugin-elastic-report] MCP transport error:', err);
    };

    await server.connect(transport);
    try {
      await transport.handleRequest(ctx.req, ctx.res, ctx.request.body ?? {});
    } finally {
      await server.close();
    }
    ctx.respond = false;
  }

  private async handleStatelessJsonRpc(ctx: Context): Promise<void> {
    ctx.withoutDataWrapping = true;
    ctx.type = 'application/json';

    const payload = ctx.request?.body;
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        ctx.status = 400;
        ctx.body = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request: empty batch' },
        };
        return;
      }
      const responses: JsonRpcResponse[] = [];
      for (const entry of payload) {
        const res = await this.dispatchRpcMessage(entry, ctx);
        if (res) responses.push(res);
      }
      if (responses.length === 0) {
        ctx.status = 202;
        ctx.body = '';
        return;
      }
      ctx.status = 200;
      ctx.body = responses;
      return;
    }

    if (!isRecord(payload)) {
      ctx.status = 400;
      ctx.body = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC request payload' },
      };
      return;
    }

    const response = await this.dispatchRpcMessage(payload, ctx);
    if (!response) {
      ctx.status = 202;
      ctx.body = '';
      return;
    }
    ctx.status = 200;
    ctx.body = response;
  }

  private async dispatchRpcMessage(raw: unknown, ctx: Context): Promise<JsonRpcResponse | null> {
    if (!isRecord(raw)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const req = raw as JsonRpcRequest;
    const hasId = Object.prototype.hasOwnProperty.call(raw, 'id') && req.id !== undefined;
    const id: string | number | null =
      typeof req.id === 'string' || typeof req.id === 'number' || req.id === null ? req.id : null;
    const method = typeof req.method === 'string' ? req.method : '';

    if (!hasId && method.startsWith('notifications/')) {
      return null;
    }

    if (!method) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid Request: missing method' },
      };
    }

    switch (method) {
      case 'initialize': {
        const requestedProtocol =
          isRecord(req.params) && typeof req.params.protocolVersion === 'string'
            ? req.params.protocolVersion
            : '2025-03-26';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: requestedProtocol,
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: MCP_SERVER_NAME,
              version: this.options.version,
            },
          },
        };
      }

      case 'ping':
        return {
          jsonrpc: '2.0',
          id,
          result: {},
        };

      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: this.getToolsMetadata(),
          },
        };

      case 'tools/call': {
        const params = isRecord(req.params) ? req.params : {};
        const toolName = typeof params.name === 'string' ? params.name : '';
        const toolArgs = isRecord(params.arguments) ? params.arguments : {};
        const tool = this.toolMap.get(toolName);
        if (!tool) {
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32602,
              message: `Unknown tool: ${toolName}`,
            },
          };
        }

        try {
          const output = await tool.execute(toolArgs, ctx);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: serializeToolResult(output),
                },
              ],
              isError: false,
            },
          };
        } catch (error) {
          const errStatus = (error as { status?: number } | undefined)?.status;
          const message = error instanceof Error ? error.message : String(error);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: errStatus ? `[${errStatus}] ${message}` : message,
                },
              ],
              isError: true,
            },
          };
        }
      }

      default:
        if (!hasId) return null;
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: `Method not found: ${method}`,
          },
        };
    }
  }
}
