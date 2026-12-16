// SPDX-License-Identifier: Apache-2.0

export type N8nPreviewFieldType = 'string' | 'number' | 'boolean' | 'object' | 'array';

export interface N8nPreviewFieldSchema {
  name: string;
  type: N8nPreviewFieldType;
  fields?: N8nPreviewFieldSchema[];
  itemSchema?: N8nPreviewFieldSchema[];
}

export interface N8nNodeExecutionSchemaItem {
  executionTime?: number;
  executionStatus: 'success' | 'error' | 'canceled' | 'running' | 'waiting';
  error?: {
    message: string;
    description?: string;
  };
  outputSchema?: {
    itemCount?: number;
    fields: N8nPreviewFieldSchema[];
  };
}

export interface N8nPreviewWorkflowPayload {
  id: string;
  name: string;
  nodes: Array<Record<string, unknown>>;
  connections: Record<string, unknown>;
  pinData?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

export interface N8nOpenWorkflowCommand {
  command: 'openWorkflow';
  workflow: N8nPreviewWorkflowPayload;
  canOpenNDV?: boolean;
  tidyUp?: boolean;
  suppressNotifications?: boolean;
}

export interface N8nOpenExecutionPreviewCommand {
  command: 'openExecutionPreview';
  workflow: N8nPreviewWorkflowPayload;
  nodeExecutionSchema: Record<string, N8nNodeExecutionSchemaItem>;
  executionStatus: 'success' | 'error' | 'canceled' | 'running' | 'waiting';
  executionError?: {
    message: string;
    description?: string;
  };
  lastNodeExecuted?: string;
  canOpenNDV?: boolean;
  suppressNotifications?: boolean;
}

export interface N8nOpenDiffCommand {
  command: 'openDiff';
  oldWorkflow?: N8nPreviewWorkflowPayload | null;
  newWorkflow?: N8nPreviewWorkflowPayload | null;
  tidyUp?: boolean;
}

export type N8nEmbedCommand = N8nOpenWorkflowCommand | N8nOpenExecutionPreviewCommand | N8nOpenDiffCommand;

export interface ExtractedWebhookNode {
  nodeId: string;
  nodeName: string;
  httpMethod: string;
  path: string;
}

const ALLOWED_WORKFLOW_SETTINGS_KEYS = new Set([
  'executionOrder',
  'saveManualExecutions',
  'saveDataErrorExecution',
  'saveDataSuccessExecution',
  'saveExecutionProgress',
  'timezone',
  'errorWorkflow',
  'callerPolicy',
  'executionTimeout',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeN8nPreviewDemoUrl(
  previewUrl: string | null | undefined,
): { demoUrl: string; origin: string } | null {
  if (typeof previewUrl !== 'string' || !previewUrl.trim()) {
    return null;
  }
  const trimmed = previewUrl.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const baseNoDemo = trimmed.endsWith('/workflows/demo/diff')
      ? trimmed.slice(0, -'/workflows/demo/diff'.length)
      : trimmed.endsWith('/workflows/demo')
        ? trimmed.slice(0, -'/workflows/demo'.length)
        : trimmed;
    return {
      demoUrl: `${baseNoDemo}/workflows/demo`,
      origin: parsed.origin,
    };
  } catch {
    return null;
  }
}

export function normalizeN8nPreviewDiffUrl(
  previewUrl: string | null | undefined,
): { diffUrl: string; origin: string } | null {
  const normalized = normalizeN8nPreviewDemoUrl(previewUrl);
  if (!normalized) return null;
  return {
    diffUrl: `${normalized.demoUrl}/diff`,
    origin: normalized.origin,
  };
}

export function buildN8nOpenDiffCommand(
  oldWorkflowRaw: unknown,
  newWorkflowRaw: unknown,
  tidyUp = false,
): N8nOpenDiffCommand | null {
  const oldWorkflow = oldWorkflowRaw ? extractN8nPreviewWorkflow(oldWorkflowRaw) : null;
  const newWorkflow = newWorkflowRaw ? extractN8nPreviewWorkflow(newWorkflowRaw) : null;
  if (!oldWorkflow && !newWorkflow) {
    return null;
  }
  return {
    command: 'openDiff',
    oldWorkflow,
    newWorkflow,
    tidyUp,
  };
}

export function extractWorkflowWebhooks(workflowRaw: unknown): ExtractedWebhookNode[] {
  const wf = extractN8nPreviewWorkflow(workflowRaw);
  if (!wf) return [];
  const webhooks: ExtractedWebhookNode[] = [];
  for (const node of wf.nodes) {
    const type = typeof node.type === 'string' ? node.type : '';
    if (type !== 'n8n-nodes-base.webhook') continue;
    const params = isRecord(node.parameters) ? node.parameters : {};
    const rawPath = typeof params.path === 'string' && params.path.trim() ? params.path.trim() : '';
    if (!rawPath) continue;
    const httpMethod =
      typeof params.httpMethod === 'string' && params.httpMethod.trim()
        ? params.httpMethod.trim().toUpperCase()
        : 'GET';
    webhooks.push({
      nodeId: typeof node.id === 'string' ? node.id : rawPath,
      nodeName: typeof node.name === 'string' && node.name.trim() ? node.name : 'Webhook',
      httpMethod,
      path: rawPath.replace(/^\/+/, ''),
    });
  }
  return webhooks;
}

export function sanitizeN8nWorkflowWritePayload(raw: unknown, overrideName?: string): Record<string, unknown> {
  if (!isRecord(raw)) {
    throw new Error('Workflow payload must be a JSON object.');
  }
  const source = isRecord(raw.data) && Array.isArray(raw.data.nodes) ? raw.data : raw;
  const activeVersion = isRecord(source.activeVersion) ? source.activeVersion : null;
  const nodes = Array.isArray(source.nodes)
    ? source.nodes.filter(isRecord)
    : Array.isArray(activeVersion?.nodes)
      ? activeVersion.nodes.filter(isRecord)
      : null;
  if (!nodes) {
    throw new Error('Workflow JSON must include a valid "nodes" array.');
  }
  const connections = isRecord(source.connections)
    ? source.connections
    : isRecord(activeVersion?.connections)
      ? activeVersion.connections
      : {};
  const rawName = overrideName?.trim() || (typeof source.name === 'string' ? source.name.trim() : '');
  const name = rawName || 'Imported Workflow';

  const cleanSettings: Record<string, unknown> = {};
  if (isRecord(source.settings)) {
    for (const [key, val] of Object.entries(source.settings)) {
      if (ALLOWED_WORKFLOW_SETTINGS_KEYS.has(key) && val !== undefined) {
        cleanSettings[key] = val;
      }
    }
  }

  return {
    name,
    nodes,
    connections,
    settings: cleanSettings,
    ...(isRecord(source.staticData) ? { staticData: source.staticData } : {}),
  };
}

export function extractN8nPreviewWorkflow(workflowRaw: unknown): N8nPreviewWorkflowPayload | null {
  if (!isRecord(workflowRaw)) return null;
  const candidate =
    isRecord(workflowRaw.data) && Array.isArray(workflowRaw.data.nodes) ? workflowRaw.data : workflowRaw;
  const activeVersion = isRecord(candidate.activeVersion) ? candidate.activeVersion : null;
  const rawNodes = Array.isArray(activeVersion?.nodes)
    ? activeVersion.nodes
    : Array.isArray(candidate.nodes)
      ? candidate.nodes
      : null;
  const activeConnections = isRecord(activeVersion?.connections) ? activeVersion.connections : null;
  const candidateConnections = isRecord(candidate.connections) ? candidate.connections : null;
  const rawConnections =
    activeConnections && Object.keys(activeConnections).length > 0
      ? activeConnections
      : candidateConnections ?? activeConnections ?? {};

  if (!rawNodes) {
    return null;
  }

  const nodes = rawNodes.filter(isRecord);
  return {
    id: String(candidate.id || 'demo'),
    name: String(candidate.name || 'Workflow'),
    nodes,
    connections: rawConnections,
    ...(isRecord(candidate.pinData) ? { pinData: candidate.pinData } : {}),
    ...(isRecord(candidate.settings) ? { settings: candidate.settings } : {}),
  };
}

export function buildN8nOpenWorkflowCommand(workflowRaw: unknown): N8nOpenWorkflowCommand | null {
  const workflow = extractN8nPreviewWorkflow(workflowRaw);
  if (!workflow) return null;
  return {
    command: 'openWorkflow',
    workflow,
    canOpenNDV: true,
    tidyUp: false,
    suppressNotifications: true,
  };
}

function inferFieldSchema(value: unknown, depth = 0): Omit<N8nPreviewFieldSchema, 'name'> {
  if (depth > 3) {
    return { type: 'string' };
  }
  if (Array.isArray(value)) {
    const sampleObj = value.find(isRecord);
    return {
      type: 'array',
      itemSchema: sampleObj
        ? Object.entries(sampleObj)
            .slice(0, 16)
            .map(([key, child]) => ({ name: key, ...inferFieldSchema(child, depth + 1) }))
        : [],
    };
  }
  if (isRecord(value)) {
    return {
      type: 'object',
      fields: Object.entries(value)
        .slice(0, 16)
        .map(([key, child]) => ({ name: key, ...inferFieldSchema(child, depth + 1) })),
    };
  }
  if (typeof value === 'number') return { type: 'number' };
  if (typeof value === 'boolean') return { type: 'boolean' };
  return { type: 'string' };
}

function normalizeExecutionStatus(rawStatus: unknown): 'success' | 'error' | 'canceled' | 'running' | 'waiting' {
  const status = String(rawStatus || '').toLowerCase();
  if (status === 'error' || status === 'crashed' || status === 'failed') return 'error';
  if (status === 'canceled') return 'canceled';
  if (status === 'running' || status === 'new') return 'running';
  if (status === 'waiting') return 'waiting';
  return 'success';
}

export function buildN8nOpenExecutionPreviewCommand(
  executionRaw: unknown,
  fallbackWorkflowRaw?: unknown,
): N8nOpenExecutionPreviewCommand | null {
  if (!isRecord(executionRaw)) return null;

  const workflow =
    extractN8nPreviewWorkflow(executionRaw.workflowData) ?? extractN8nPreviewWorkflow(fallbackWorkflowRaw);
  if (!workflow) return null;

  const dataLayer = isRecord(executionRaw.data) ? executionRaw.data : executionRaw;
  const nestedData = isRecord(dataLayer.data) ? dataLayer.data : null;
  const resultData = isRecord(dataLayer.resultData)
    ? dataLayer.resultData
    : isRecord(nestedData?.resultData)
      ? nestedData.resultData
      : {};
  const runData = isRecord(resultData.runData) ? resultData.runData : {};

  const nodeExecutionSchema: Record<string, N8nNodeExecutionSchemaItem> = {};

  for (const [nodeName, runs] of Object.entries(runData)) {
    if (!Array.isArray(runs) || runs.length === 0) continue;
    const lastRunRaw = runs[runs.length - 1];
    if (!isRecord(lastRunRaw)) continue;

    const mainBranches = isRecord(lastRunRaw.data) && Array.isArray(lastRunRaw.data.main) ? lastRunRaw.data.main : [];
    const items: Record<string, unknown>[] = [];
    for (const branch of mainBranches) {
      if (Array.isArray(branch)) {
        for (const item of branch) {
          if (isRecord(item)) items.push(item);
        }
      }
    }

    const firstJson = items.length > 0 && isRecord(items[0].json) ? items[0].json : null;
    const fields: N8nPreviewFieldSchema[] = firstJson
      ? Object.entries(firstJson)
          .slice(0, 20)
          .map(([key, val]) => ({ name: key, ...inferFieldSchema(val, 0) }))
      : [];

    const runErr = isRecord(lastRunRaw.error) ? lastRunRaw.error : null;
    const execStatus = runErr ? 'error' : normalizeExecutionStatus(lastRunRaw.executionStatus || 'success');

    nodeExecutionSchema[nodeName] = {
      executionTime: typeof lastRunRaw.executionTime === 'number' ? lastRunRaw.executionTime : 0,
      executionStatus: execStatus,
      ...(runErr
        ? {
            error: {
              message: String(runErr.message || 'Node execution failed'),
              ...(typeof runErr.description === 'string' && runErr.description
                ? { description: runErr.description }
                : {}),
            },
          }
        : {}),
      ...(items.length > 0 && fields.length > 0
        ? {
            outputSchema: {
              itemCount: items.length,
              fields,
            },
          }
        : {}),
    };
  }

  const globalErr = isRecord(resultData.error) ? resultData.error : null;
  const executionStatus = globalErr ? 'error' : normalizeExecutionStatus(executionRaw.status);

  return {
    command: 'openExecutionPreview',
    workflow,
    nodeExecutionSchema,
    executionStatus,
    ...(globalErr
      ? {
          executionError: {
            message: String(globalErr.message || 'Workflow execution failed'),
            ...(typeof globalErr.description === 'string' && globalErr.description
              ? { description: globalErr.description }
              : {}),
          },
        }
      : {}),
    ...(typeof resultData.lastNodeExecuted === 'string' && resultData.lastNodeExecuted
      ? { lastNodeExecuted: resultData.lastNodeExecuted }
      : {}),
    canOpenNDV: true,
    suppressNotifications: true,
  };
}

export const NOCOBASE_N8N_TEST_RUNNER_WORKFLOW_NAME = 'NocoBase Test Manager Runner (n8n 2.x)';
export const NOCOBASE_N8N_TEST_RUNNER_WEBHOOK_PATH = 'nocobase-test-runner';

export function buildN8nTestRunnerWorkflowTemplate(): Record<string, unknown> {
  return {
    name: NOCOBASE_N8N_TEST_RUNNER_WORKFLOW_NAME,
    nodes: [
      {
        parameters: {
          httpMethod: 'POST',
          path: NOCOBASE_N8N_TEST_RUNNER_WEBHOOK_PATH,
          responseMode: 'responseNode',
          options: {},
        },
        id: 'b7c0e110-1111-4a00-8000-000000000001',
        name: 'Receive Test Manifest',
        type: 'n8n-nodes-base.webhook',
        typeVersion: 2,
        position: [220, 300],
        webhookId: NOCOBASE_N8N_TEST_RUNNER_WEBHOOK_PATH,
      },
      {
        parameters: {
          respondWith: 'json',
          responseBody:
            "={{ JSON.stringify({ accepted: true, runner: 'n8n-2.x', n8nWorkflowId: String($workflow.id), n8nWorkflowName: String($workflow.name), n8nExecutionId: String($execution.id), runId: $json.body?.manifest?.runId ?? null }) }}",
          options: {
            responseCode: 202,
          },
        },
        id: 'b7c0e110-2222-4a00-8000-000000000002',
        name: 'Acknowledge Dispatch (202)',
        type: 'n8n-nodes-base.respondToWebhook',
        typeVersion: 1.1,
        position: [470, 300],
      },
      {
        parameters: {
          method: 'GET',
          url: "={{ (($('Receive Test Manifest').item.json.body?.manifest?.targetBaseUrl || 'http://nocobase-portal-app1-1:13000').replace(/\\/$/, '').replace('http://localhost:13000', 'http://nocobase-portal-app1-1:13000').replace('http://127.0.0.1:13000', 'http://nocobase-portal-app1-1:13000')) + '/api/app:getInfo' }}",
          options: {
            response: {
              response: {
                fullResponse: true,
                neverError: true,
              },
            },
            redirect: { redirect: { followRedirects: false } },
            timeout: 10000,
          },
        },
        id: 'b7c0e110-3333-4a00-8000-000000000003',
        name: 'Probe Target System',
        type: 'n8n-nodes-base.httpRequest',
        typeVersion: 4.2,
        position: [730, 300],
      },
      {
        parameters: {
          jsCode: [
            "const webhookItem = $('Receive Test Manifest').first().json;",
            'const manifest = webhookItem.body?.manifest || {};',
            'const callbackToken =',
            '  manifest.scopedCallbackToken ||',
            "  webhookItem.headers?.['x-test-callback-token'] ||",
            "  webhookItem.headers?.['X-Test-Callback-Token'] ||",
            "  '';",
            'const probe = $input.first().json || {};',
            'const probeStatus = Number(probe.statusCode);',
            "const probeBody = probe.body && typeof probe.body === 'object' ? probe.body : {};",
            'const appVersion = probeBody?.data?.version || null;',
            'const appLang = probeBody?.data?.lang || null;',
            'const n8nMeta = {',
            '  n8nWorkflowId: String($workflow.id),',
            '  n8nWorkflowName: String($workflow.name),',
            '  n8nExecutionId: String($execution.id),',
            '};',
            'const manifestCases = Array.isArray(manifest.cases) ? manifest.cases : [];',
            'const cases = manifestCases.map((tc) => {',
            '  const identity = { caseCode: tc.caseCode, caseTitle: tc.title, suiteKind: tc.suiteKind };',
            "  const isProbe = tc.suiteKind === 'api' && tc.endpointPath === '/api/app:getInfo' &&",
            "    String(tc.httpMethod || '').toUpperCase() === 'GET';",
            '  if (!isProbe) {',
            '    return {',
            '      ...identity,',
            "      status: 'failed',",
            "      errorMessage: 'The n8n smoke template only runs GET /api/app:getInfo. Configure a runner for this case.',",
            '    };',
            '  }',
            '  const expected = tc.expectedHttpStatus ?? Number(tc.inputPayload?.expectedStatus ?? 200);',
            '  const validStatus = Number.isInteger(probeStatus) && probeStatus >= 200 && probeStatus <= 599;',
            '  const success = probeStatus >= 200 && probeStatus < 300;',
            "  const hasVersion = typeof appVersion === 'string' && appVersion.trim().length > 0;",
            '  const passed = validStatus && probeStatus === expected && (!success || hasVersion);',
            "  const result = validStatus ? `HTTP ${probeStatus}` : 'no HTTP response';",
            '  const errorMessage = probeStatus === expected && success && !hasVersion',
            "    ? 'Missing app:getInfo version metadata'",
            '    : `Expected HTTP ${expected}, received ${result}`;',
            '  return {',
            '    ...identity,',
            "    status: passed ? 'passed' : 'failed',",
            '    ...(validStatus ? {',
            "      actualOutput: { status: probeStatus, ok: success, version: appVersion, lang: appLang, runner: 'n8n-2.x' },",
            '    } : {}),',
            '    artifacts: {',
            '      ...n8nMeta,',
            '      logs: [`[probe] GET /api/app:getInfo -> ${result} (expected ${expected})`],',
            '    },',
            '    ...(passed ? {} : { errorMessage }),',
            '  };',
            '});',
            "let ingestUrl = String(manifest.callbackUrl || manifest.callback?.ingestUrl || 'http://nocobase-portal-app1-1:13000/api/testManager:ingestResults');",
            "if (ingestUrl.includes('://localhost:13000') || ingestUrl.includes('://127.0.0.1:13000')) {",
            "  ingestUrl = ingestUrl.replace(/:\\/\\/(localhost|127\\.0\\.0\\.1):13000/, '://nocobase-portal-app1-1:13000');",
            '}',
            'return [{ json: { ingestUrl, callbackToken, payload: {',
            '  runId: Number(manifest.runId),',
            '  ...(manifest.groupId ? { groupId: String(manifest.groupId) } : {}),',
            '  ...(manifest.attempt ? { attempt: Number(manifest.attempt) } : {}),',
            '  reportId: `n8n-exec-${$execution.id}`,',
            '  sequence: 1,',
            "  ...(cases.length ? {} : { runnerError: 'The n8n smoke template requires a catalog case' }),",
            "  format: 'native',",
            '  finished: true,',
            '  groupFinished: true,',
            '  n8nWorkflowId: n8nMeta.n8nWorkflowId,',
            '  n8nWorkflowName: n8nMeta.n8nWorkflowName,',
            '  n8nExecutionId: n8nMeta.n8nExecutionId,',
            '  cases,',
            '} } }];',
          ].join('\n'),
        },
        id: 'b7c0e110-4444-4a00-8000-000000000004',
        name: 'Evaluate Test Cases',
        type: 'n8n-nodes-base.code',
        typeVersion: 2,
        position: [990, 300],
      },
      {
        parameters: {
          method: 'POST',
          url: '={{ $json.ingestUrl }}',
          sendHeaders: true,
          headerParameters: {
            parameters: [
              {
                name: 'x-test-callback-token',
                value: '={{ $json.callbackToken }}',
              },
              {
                name: 'Content-Type',
                value: 'application/json',
              },
            ],
          },
          sendBody: true,
          specifyBody: 'json',
          jsonBody: '={{ JSON.stringify($json.payload) }}',
          options: {
            timeout: 15000,
          },
        },
        id: 'b7c0e110-5555-4a00-8000-000000000005',
        name: 'Report Results to NocoBase',
        type: 'n8n-nodes-base.httpRequest',
        typeVersion: 4.2,
        position: [1250, 300],
      },
    ],
    connections: {
      'Receive Test Manifest': {
        main: [[{ node: 'Acknowledge Dispatch (202)', type: 'main', index: 0 }]],
      },
      'Acknowledge Dispatch (202)': {
        main: [[{ node: 'Probe Target System', type: 'main', index: 0 }]],
      },
      'Probe Target System': {
        main: [[{ node: 'Evaluate Test Cases', type: 'main', index: 0 }]],
      },
      'Evaluate Test Cases': {
        main: [[{ node: 'Report Results to NocoBase', type: 'main', index: 0 }]],
      },
    },
    settings: {
      executionOrder: 'v1',
      saveManualExecutions: true,
      saveDataErrorExecution: 'all',
      saveDataSuccessExecution: 'all',
    },
  };
}
