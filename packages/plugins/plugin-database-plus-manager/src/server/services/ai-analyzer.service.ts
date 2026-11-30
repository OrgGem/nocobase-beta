// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import { DPM_LOG_COLLECTIONS, LOG_CONFIG_KEYS } from '../constants/logs';
import { isSqlDatabase, resolveDataSource } from '../utils/datasource';
import { listIndexes } from '../utils/indexes';
import { extractCollectionSchema, resolveCollectionTableInfo } from '../utils/stats';
import { compressLogContext, sanitizeLogText } from './ai-sanitizer';
import type { AlertAISummaryPort, AlertContext } from './alert.service';
import type { LogConfigService } from './log-config.service';

export interface LLMServiceSelection {
  llmService?: string;
  model?: string;
}

export interface AIAnalysisRequest {
  logText: string;
  dataSourceKey?: string;
  collectionName?: string;
  recordType?: 'error' | 'slow_sql' | 'audit' | 'trace';
  reqId?: string;
  employeeName?: string;
  llmSelection?: LLMServiceSelection;
  sanitize?: boolean;
  forceHeuristic?: boolean;
  context?: Record<string, unknown>;
}

export interface AIAnalysisResponse {
  id?: number | string;
  success: boolean;
  analyzerName: string;
  analysisReport: string;
  reasoningContent?: string;
  durationMs: number;
  engine: 'llm' | 'heuristic';
  llmService?: string;
  model?: string;
  maskedCount: number;
  maskedTypes: string[];
  schemaAttached: boolean;
}

export function createThinkStreamSplitter(onText: (chunk: string) => void, onReasoning?: (chunk: string) => void) {
  let inThink = false;
  let pending = '';
  let fullText = '';
  let fullReasoning = '';

  const OPEN_TAG = '<think>';
  const CLOSE_TAG = '</think>';

  const emitText = (s: string) => {
    if (!s) return;
    fullText += s;
    onText(s);
  };
  const emitReasoning = (s: string) => {
    if (!s) return;
    fullReasoning += s;
    onReasoning?.(s);
  };

  const pushText = (chunk: string) => {
    if (!chunk) return;
    pending += chunk;
    while (pending.length > 0) {
      const targetTag = inThink ? CLOSE_TAG : OPEN_TAG;
      const idx = pending.toLowerCase().indexOf(targetTag);
      if (idx >= 0) {
        const before = pending.slice(0, idx);
        if (inThink) emitReasoning(before);
        else emitText(before);
        pending = pending.slice(idx + targetTag.length);
        inThink = !inThink;
        continue;
      }

      let holdLen = 0;
      const lower = pending.toLowerCase();
      const maxCheck = Math.min(pending.length, targetTag.length - 1);
      for (let len = maxCheck; len >= 1; len -= 1) {
        if (lower.endsWith(targetTag.slice(0, len))) {
          holdLen = len;
          break;
        }
      }
      const safePart = holdLen > 0 ? pending.slice(0, pending.length - holdLen) : pending;
      if (inThink) emitReasoning(safePart);
      else emitText(safePart);
      pending = holdLen > 0 ? pending.slice(pending.length - holdLen) : '';
      break;
    }
  };

  const flush = () => {
    if (pending) {
      if (inThink) emitReasoning(pending);
      else emitText(pending);
      pending = '';
    }
    return { content: fullText, reasoningContent: fullReasoning };
  };

  return { pushText, flush };
}

interface RowLike {
  get?: (field?: string) => unknown;
  toJSON?: () => Record<string, unknown>;
  [key: string]: unknown;
}

function readRowField(row: RowLike, key: string): unknown {
  return typeof row.get === 'function' ? row.get(key) : row[key];
}

export class AIAnalyzerService implements AlertAISummaryPort {
  private app: Application;
  private configService: LogConfigService;

  constructor(app: Application, configService: LogConfigService) {
    this.app = app;
    this.configService = configService;
  }

  async getMetadata(): Promise<{
    employees: Array<{ name: string; title: string; role: string }>;
    llmServices: Array<{ llmService: string; title: string; provider: string; models: string[] }>;
  }> {
    const employees: Array<{ name: string; title: string; role: string }> = [
      {
        name: 'dpm-db-log-expert',
        title: 'Database & Runtime Diagnostics Expert',
        role: 'Built-in SQL query optimizer, schema/index advisor, and Node.js error root-cause specialist',
      },
    ];

    try {
      const empRepo = this.app.db?.getRepository?.('aiEmployees') as { find?: () => Promise<RowLike[]> } | undefined;
      if (empRepo?.find) {
        const rows = await empRepo.find();
        for (const r of rows) {
          const username = String(readRowField(r, 'username') || readRowField(r, 'name') || '');
          if (!username) continue;
          employees.push({
            name: username,
            title: String(readRowField(r, 'nickname') || username),
            role: String(readRowField(r, 'role') || readRowField(r, 'description') || 'NocoBase AI Employee'),
          });
        }
      }
    } catch {
      // Optional plugin-ai table may not exist
    }

    const llmServices: Array<{ llmService: string; title: string; provider: string; models: string[] }> = [];
    try {
      const svcRepo = (this.app.db?.getRepository?.('llmServices') || this.app.db?.getRepository?.('llm_services')) as
        | { find?: () => Promise<RowLike[]> }
        | undefined;
      if (svcRepo?.find) {
        const rows = await svcRepo.find();
        for (const r of rows) {
          const name = String(readRowField(r, 'name') || readRowField(r, 'id') || '');
          if (!name) continue;
          const provider = String(readRowField(r, 'provider') || readRowField(r, 'type') || 'openai');
          const title = String(readRowField(r, 'title') || name);
          const rawOpts = readRowField(r, 'options');
          const opts =
            typeof rawOpts === 'string'
              ? (() => {
                  try {
                    return JSON.parse(rawOpts) as Record<string, unknown>;
                  } catch {
                    return {};
                  }
                })()
              : rawOpts && typeof rawOpts === 'object'
                ? (rawOpts as Record<string, unknown>)
                : {};
          const rawModels = readRowField(r, 'enabledModels') || readRowField(r, 'models') || opts.models;
          const models: string[] = [];
          if (Array.isArray(rawModels)) {
            for (const m of rawModels) {
              const id =
                typeof m === 'string'
                  ? m
                  : m && typeof m === 'object'
                    ? String((m as Record<string, unknown>).value || (m as Record<string, unknown>).model || '')
                    : '';
              if (id) models.push(id);
            }
          }
          if (models.length === 0 && typeof opts.model === 'string') {
            models.push(opts.model);
          }
          llmServices.push({ llmService: name, title, provider, models });
        }
      }
    } catch {
      // Optional llmServices table may not exist
    }

    return { employees, llmServices };
  }

  private async buildSchemaAndIndexContext(
    dataSourceKey?: string,
    collectionHint?: string,
    logText?: string,
  ): Promise<string> {
    const dsKey = dataSourceKey && dataSourceKey !== '__all__' ? dataSourceKey : 'main';
    try {
      const resolved = resolveDataSource(
        {
          app: this.app as unknown as {
            db?: never;
            dataSourceManager?: never;
          },
          db: this.app.db as unknown as never,
        },
        dsKey,
      );
      const targetStore = resolved.db ?? resolved.collectionManager;
      if (!targetStore || typeof targetStore.getCollection !== 'function') return '';

      let targetCollection = collectionHint?.trim() || '';
      if (!targetCollection && logText) {
        const sqlTableMatch = logText.match(/\b(?:FROM|JOIN|UPDATE|INTO)\s+[`"[]?([A-Za-z_][A-Za-z0-9_]*)[`"\]]?/i);
        if (sqlTableMatch?.[1]) {
          targetCollection = sqlTableMatch[1];
        }
      }
      if (!targetCollection) return '';

      let matchedName = targetCollection;
      if (!targetStore.getCollection(matchedName) && resolved.db?.collections instanceof Map) {
        for (const [colName, colObj] of resolved.db.collections.entries()) {
          const info = resolveCollectionTableInfo(colObj as never, colName);
          if (info.tableName === targetCollection) {
            matchedName = colName;
            break;
          }
        }
      }
      if (!targetStore.getCollection(matchedName)) return '';

      const schemaMeta = extractCollectionSchema(targetStore, matchedName);
      const colSummary = schemaMeta.columns
        .slice(0, 30)
        .map((c) => `${c.name} (${c.type}${c.primaryKey ? ', PK' : ''}${c.allowNull ? '' : ', NOT NULL'})`)
        .join(', ');

      let indexSummary = 'N/A';
      if (resolved.isSql && resolved.db && isSqlDatabase(resolved.db)) {
        try {
          const colObj = targetStore.getCollection(matchedName);
          const { tableName, schema } = resolveCollectionTableInfo(
            colObj as never,
            matchedName,
            resolved.db.options?.schema,
          );
          const idxList = await listIndexes(resolved.db, schema ? { tableName, schema } : tableName);
          if (Array.isArray(idxList) && idxList.length > 0) {
            indexSummary = idxList
              .map((idx) => `${idx.name || 'idx'}${idx.unique ? ' [UNIQUE]' : ''}: ${JSON.stringify(idx.fields || [])}`)
              .join('; ');
          } else {
            indexSummary = 'No secondary indexes found';
          }
        } catch {
          indexSummary = 'Unable to inspect live indexes';
        }
      }

      return [
        `DataSource: ${resolved.key} (dialect: ${resolved.dialect})`,
        `Collection / Table: ${matchedName}`,
        `Columns: ${colSummary}`,
        `Existing Indexes: ${indexSummary}`,
      ].join('\n');
    } catch {
      return '';
    }
  }

  private buildHeuristicDiagnosis(inputText: string, schemaCtx: string, recordType = 'error'): string {
    const findings: string[] = [];
    const recommendations: string[] = [];

    if (/unique constraint|duplicate key|UNIQUE constraint failed/i.test(inputText)) {
      findings.push('Detected a **Unique Constraint Violation** during write/insert execution.');
      recommendations.push('Verify uniqueness before insert or use upsert/idempotency keys in concurrent workflows.');
    }
    if (/deadlock|database is locked|SQLITE_BUSY|lock timeout/i.test(inputText)) {
      findings.push('Detected **Database Lock Contention / Deadlock**.');
      recommendations.push(
        'Shorten transaction scope, avoid external HTTP calls inside DB transactions, and batch bulk deletes/updates.',
      );
    }
    if (/does not exist|no such table|Unknown column|Invalid column name/i.test(inputText)) {
      findings.push('Detected **Missing Table or Column Reference** between collection metadata and physical schema.');
      recommendations.push('Run `yarn nocobase upgrade` (for main DB) or re-sync external DataSource table fields.');
    }
    if (/403|NoPermissionError|Forbidden/i.test(inputText)) {
      findings.push('Detected an **ACL Authorization Denial (HTTP 403)**.');
      recommendations.push(
        'Check role permissions and DataSource-level role grants (`dataSourcesRoles`) for the target collection/fields.',
      );
    }
    if (recordType === 'slow_sql' || /SELECT\s+/i.test(inputText)) {
      if (/\bLIKE\s+'%[^%]/i.test(inputText)) {
        findings.push("Leading wildcard `LIKE '%...'` prevents standard B-Tree index seeks and triggers a full scan.");
        recommendations.push(
          "Consider prefix matching (`LIKE 'abc%'`), trigram/GIN index (PostgreSQL), or full-text search.",
        );
      }
      if (/\bORDER\s+BY\b/i.test(inputText) && /\bOFFSET\s+\d{4,}/i.test(inputText)) {
        findings.push('Large `OFFSET` pagination scans and discards thousands of rows.');
        recommendations.push(
          'Enable **Keyset / Cursor Pagination** for this collection in the Database Plus Manager Pagination tab.',
        );
      }
      if (findings.length === 0) {
        findings.push('Slow query execution detected on the selected data source.');
        recommendations.push(
          'Inspect filter & sort columns against the existing indexes and add a composite index in the **Indexes** tab.',
        );
      }
    }
    if (findings.length === 0) {
      findings.push('Runtime error / anomaly captured in the log snippet.');
      recommendations.push(
        'Correlate with the **Request Trace** tab using `reqId` to inspect preceding SQL statements and payload diffs.',
      );
    }

    const lines = [
      '### Diagnostic Report (Built-in Rule Engine)',
      '#### 1. Root Cause Summary',
      ...findings.map((f) => `- ${f}`),
      '',
      ...(schemaCtx ? ['#### 2. Live Schema & Index Context', '```text', schemaCtx, '```', ''] : []),
      '#### 3. Recommended Actions',
      ...recommendations.map((r) => `- ${r}`),
    ];
    return lines.join('\n');
  }

  private async invokePluginAiChatModel(
    messages: Array<{ role: string; content: string }>,
    selection?: LLMServiceSelection,
    timeoutMs = 30_000,
  ): Promise<{ content: string; reasoningContent?: string; usedService: string; usedModel: string } | null> {
    const pm = this.app.pm as unknown as { get?: (name: string) => unknown } | undefined;
    const aiPlugin = (pm?.get?.('@nocobase/plugin-ai') || pm?.get?.('ai')) as
      | {
          aiManager?: {
            getLLMService?: (opts: { llmService: string; model?: string }) => Promise<{
              provider?: {
                chatModel?: (opts: { model?: string; temperature?: number }) => {
                  invoke?: (msgs: Array<{ role: string; content: string }>) => Promise<unknown>;
                };
              };
            }>;
          };
        }
      | undefined;

    if (!aiPlugin?.aiManager?.getLLMService) return null;

    let targetService = selection?.llmService?.trim();
    let targetModel = selection?.model?.trim();

    if (!targetService) {
      const meta = await this.getMetadata();
      if (meta.llmServices.length > 0) {
        targetService = meta.llmServices[0].llmService;
        targetModel = targetModel || meta.llmServices[0].models[0];
      }
    }
    if (!targetService) return null;

    const serviceInstance = await aiPlugin.aiManager.getLLMService({
      llmService: targetService,
      model: targetModel && targetModel !== 'default' ? targetModel : undefined,
    });
    const chatModel = serviceInstance?.provider?.chatModel?.({
      model: targetModel && targetModel !== 'default' ? targetModel : undefined,
      temperature: 0.2,
    });
    if (!chatModel?.invoke) return null;

    const rawResponse = await Promise.race([
      chatModel.invoke(messages),
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error(`LLM request timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs),
      ),
    ]);

    const rawContent =
      rawResponse && typeof rawResponse === 'object' && 'content' in rawResponse
        ? String((rawResponse as { content?: unknown }).content ?? '')
        : String(rawResponse ?? '');

    let textOut = '';
    let reasoningOut = '';
    const splitter = createThinkStreamSplitter(
      (chunk) => {
        textOut += chunk;
      },
      (chunk) => {
        reasoningOut += chunk;
      },
    );
    splitter.pushText(rawContent);
    splitter.flush();

    return {
      content: textOut.trim() || rawContent,
      reasoningContent: reasoningOut.trim() || undefined,
      usedService: targetService,
      usedModel: targetModel || 'default',
    };
  }

  async analyze(request: AIAnalysisRequest): Promise<AIAnalysisResponse> {
    const startTime = Date.now();
    const rawLog = (request.logText || '').trim();
    if (!rawLog) {
      throw Object.assign(new Error('logText is required for analysis'), { status: 400 });
    }

    const shouldSanitize =
      request.sanitize !== undefined
        ? request.sanitize
        : this.configService.getBoolean(LOG_CONFIG_KEYS.AI_DEFAULT_SANITIZE, true);

    const sanitized = shouldSanitize
      ? sanitizeLogText(rawLog)
      : { sanitizedText: rawLog, maskedCount: 0, maskedTypes: [] };
    const compressed = compressLogContext(sanitized.sanitizedText, 8000);
    const schemaCtx = await this.buildSchemaAndIndexContext(
      request.dataSourceKey,
      request.collectionName,
      compressed.text,
    );

    const analyzerName =
      request.employeeName || this.configService.get(LOG_CONFIG_KEYS.AI_DEFAULT_EMPLOYEE, 'dpm-db-log-expert');
    const timeoutMs = this.configService.getNumber(LOG_CONFIG_KEYS.AI_REQUEST_TIMEOUT_MS, 45_000);

    let report = '';
    let reasoningContent: string | undefined;
    let engine: 'llm' | 'heuristic' = 'heuristic';
    let usedService: string | undefined;
    let usedModel: string | undefined;

    if (!request.forceHeuristic) {
      try {
        const systemPrompt = [
          'You are a senior NocoBase 2.x & Multi-Dialect Database Reliability Architect.',
          'Analyze the provided log/SQL snippet and live database schema/indexes.',
          'Respond in clear Markdown with: 1) Root Cause, 2) Affected DataSource/Query Chain, 3) Concrete Fix or Index Recommendation (matching the exact SQL dialect).',
        ].join(' ');

        const userPrompt = [
          `DataSource: ${request.dataSourceKey || 'main'}`,
          request.reqId ? `ReqId: ${request.reqId}` : '',
          schemaCtx ? `\n[Live Schema & Indexes]\n${schemaCtx}` : '',
          `\n[Log / SQL Content]\n${compressed.text}`,
        ]
          .filter(Boolean)
          .join('\n');

        const llmRes = await this.invokePluginAiChatModel(
          [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          request.llmSelection,
          timeoutMs,
        );

        if (llmRes?.content) {
          report = llmRes.content;
          reasoningContent = llmRes.reasoningContent;
          engine = 'llm';
          usedService = llmRes.usedService;
          usedModel = llmRes.usedModel;
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.app.logger?.warn?.(`[dpm-logs] LLM invocation unavailable (${msg}), using heuristic analyzer`);
      }
    }

    if (!report) {
      report = this.buildHeuristicDiagnosis(compressed.text, schemaCtx, request.recordType);
      engine = 'heuristic';
    }

    const durationMs = Date.now() - startTime;
    let savedId: number | string | undefined;

    try {
      const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.AI_RECORDS) as
        | { create?: (opts: { values: Record<string, unknown> }) => Promise<RowLike> }
        | undefined;
      if (repo?.create) {
        const created = await repo.create({
          values: {
            dataSourceKey: request.dataSourceKey || 'main',
            recordType: request.recordType || 'error',
            reqId: request.reqId || null,
            collectionName: request.collectionName || null,
            analyzerName,
            engine,
            llmService: usedService || null,
            model: usedModel || null,
            inputSummary: compressed.text.slice(0, 500),
            analysisReport: report,
            reasoningContent: reasoningContent || null,
            durationMs,
          },
        });
        const idVal = readRowField(created, 'id');
        if (typeof idVal === 'number' || typeof idVal === 'string') {
          savedId = idVal;
        }
      }
    } catch {
      // Ignore history persistence error
    }

    return {
      id: savedId,
      success: true,
      analyzerName,
      analysisReport: report,
      reasoningContent,
      durationMs,
      engine,
      llmService: usedService,
      model: usedModel,
      maskedCount: sanitized.maskedCount,
      maskedTypes: sanitized.maskedTypes,
      schemaAttached: Boolean(schemaCtx),
    };
  }

  async generateAlertRootCauseSummary(
    context: AlertContext,
    options?: { timeoutMs?: number; llmSelection?: Record<string, unknown> },
  ): Promise<{ summary: string } | null> {
    const snippet = [context.title, context.message, context.sql, context.stack].filter(Boolean).join('\n');
    if (!snippet) return null;
    const sanitized = sanitizeLogText(snippet);
    const llmSelection: LLMServiceSelection | undefined = options?.llmSelection
      ? {
          llmService: typeof options.llmSelection.llmService === 'string' ? options.llmSelection.llmService : undefined,
          model: typeof options.llmSelection.model === 'string' ? options.llmSelection.model : undefined,
        }
      : undefined;

    try {
      const res = await this.invokePluginAiChatModel(
        [
          {
            role: 'system',
            content: 'Summarize the likely root cause and immediate mitigation in 2 concise bullet points.',
          },
          { role: 'user', content: sanitized.sanitizedText.slice(0, 2000) },
        ],
        llmSelection,
        options?.timeoutMs || 8000,
      );
      if (res?.content) {
        return { summary: res.content };
      }
    } catch {
      // Fall back to heuristic one-liner
    }
    const fallback = this.buildHeuristicDiagnosis(sanitized.sanitizedText, '', context.sql ? 'slow_sql' : 'error');
    return { summary: fallback.split('\n').slice(0, 5).join('\n') };
  }

  async listHistory(dataSourceKey?: string, limit = 30): Promise<Array<Record<string, unknown>>> {
    const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.AI_RECORDS) as
      | { find?: (opts: Record<string, unknown>) => Promise<RowLike[]> }
      | undefined;
    if (!repo?.find) return [];
    const filter = dataSourceKey && dataSourceKey !== '__all__' ? { dataSourceKey } : {};
    const rows = await repo.find({
      filter,
      sort: ['-createdAt', '-id'],
      limit: Math.min(100, Math.max(1, limit)),
    });
    return rows.map((r) => (typeof r.toJSON === 'function' ? r.toJSON() : { ...r }));
  }

  async deleteRecord(id: number | string): Promise<boolean> {
    const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.AI_RECORDS) as
      | { destroy?: (opts: { filterByTk: number | string }) => Promise<unknown> }
      | undefined;
    if (repo?.destroy) {
      await repo.destroy({ filterByTk: id });
    }
    return true;
  }
}
