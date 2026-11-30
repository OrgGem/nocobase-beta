// SPDX-License-Identifier: Apache-2.0

import crypto from 'node:crypto';
import type { Application } from '@nocobase/server';
import { ALERT_CHANNELS, ALERT_RULE_TYPES, ALL_DATASOURCES_KEY, DPM_LOG_COLLECTIONS } from '../constants/logs';
import { tryRunExclusive } from '../utils/ha-lock';

export interface AlertContext {
  dataSourceKey?: string;
  title?: string;
  message?: string;
  level?: string;
  statusCode?: number;
  durationMs?: number;
  sql?: string;
  path?: string;
  method?: string;
  ip?: string;
  user?: string;
  stack?: string;
  aiSummary?: string;
  extra?: Record<string, unknown>;
}

export interface AlertTriggerPort {
  checkAndTrigger(type: string, context: AlertContext): Promise<void>;
}

export interface AlertAISummaryPort {
  generateAlertRootCauseSummary(
    context: AlertContext,
    options?: { timeoutMs?: number; llmSelection?: Record<string, unknown> },
  ): Promise<{ summary: string } | null>;
}

interface RuleRowLike {
  get?: (field?: string) => unknown;
  [key: string]: unknown;
}

function readRuleField(row: RuleRowLike, key: string): unknown {
  return typeof row.get === 'function' ? row.get(key) : row[key];
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrReservedHost(host: string): boolean {
  if (!host) return true;
  const h = host
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === 'metadata' || h.endsWith('.internal') || h.endsWith('.local')) return true;
  if (h === '0.0.0.0' || h === '::' || h === '::1') return true;

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    return isPrivateIPv4(h);
  }

  if (h.includes(':')) {
    if (/^f[cd][0-9a-f]{2}:/.test(h)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(h)) return true;
    const mapped = h.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return isPrivateIPv4(mapped[1]);
  }
  return false;
}

const BLOCKED_METADATA_ENDPOINTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata',
  'fd00:ec2::254',
]);

export class AlertService implements AlertTriggerPort {
  private app: Application;
  private silenceCache = new Map<number, number>();
  private aiAnalyzer?: AlertAISummaryPort;

  constructor(app: Application) {
    this.app = app;
  }

  setAIAnalyzer(analyzer: AlertAISummaryPort): void {
    this.aiAnalyzer = analyzer;
  }

  public assertSafeWebhookUrl(rawUrl: string): void {
    if (!rawUrl || typeof rawUrl !== 'string') {
      throw Object.assign(new Error('Webhook URL is required'), { status: 400 });
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw Object.assign(new Error(`Invalid webhook URL: ${rawUrl.slice(0, 100)}`), { status: 400 });
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw Object.assign(new Error(`Webhook URL protocol not allowed: ${parsed.protocol}`), { status: 400 });
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (BLOCKED_METADATA_ENDPOINTS.has(host)) {
      throw Object.assign(new Error(`Webhook URL points to a blocked metadata endpoint: ${host}`), { status: 400 });
    }
    if (process.env.DPM_ALLOW_PRIVATE_WEBHOOK === 'true') {
      return;
    }
    if (isPrivateOrReservedHost(host)) {
      throw Object.assign(
        new Error(
          `Webhook URL points to a private/loopback/reserved address (${host}). Set DPM_ALLOW_PRIVATE_WEBHOOK=true to allow internal webhooks.`,
        ),
        { status: 400 },
      );
    }
  }

  private async safeFetch(
    rawUrl: string,
    init: { method?: string; headers?: Record<string, string>; body?: string },
    maxRedirects = 3,
  ): Promise<Response> {
    let currentUrl = rawUrl;
    let method = init.method || 'POST';
    let body = init.body;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      this.assertSafeWebhookUrl(currentUrl);
      const res = await fetch(currentUrl, {
        method,
        headers: init.headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
        redirect: 'manual',
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return res;
        currentUrl = new URL(location, currentUrl).toString();
        if (new URL(currentUrl).origin !== new URL(rawUrl).origin) {
          method = 'GET';
          body = undefined;
        }
        continue;
      }
      return res;
    }

    throw new Error(`Webhook redirect exceeded ${maxRedirects} hops`);
  }

  async testAlert(ruleInput: Record<string, unknown>): Promise<{ success: boolean; error?: string }> {
    const context: AlertContext = {
      dataSourceKey: String(ruleInput.dataSourceKey || 'main'),
      title: `[Test Alert] ${String(ruleInput.name || 'Database Plus Manager Alert Rule')}`,
      message: 'Connectivity verification alert dispatched from Database Plus Manager.',
      level: 'TEST',
      statusCode: 200,
      path: '/api/databasePlusManager:logsTestAlert',
      method: 'POST',
      ip: '127.0.0.1',
      user: 'Admin',
    };

    try {
      await this.sendToChannel(
        String(ruleInput.channelType || ''),
        (ruleInput.channelConfig as Record<string, unknown>) || {},
        context,
      );
      return { success: true };
    } catch (error: unknown) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async checkAndTrigger(type: string, context: AlertContext): Promise<void> {
    try {
      const ruleRepo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.ALERT_RULES) as
        | { find?: (opts: Record<string, unknown>) => Promise<RuleRowLike[]> }
        | undefined;
      if (!ruleRepo?.find) return;

      const rules = await ruleRepo.find({ filter: { type, enabled: true } });
      if (!rules.length) return;

      const now = Date.now();
      for (const rule of rules) {
        const ruleDs = String(readRuleField(rule, 'dataSourceKey') || ALL_DATASOURCES_KEY);
        if (ruleDs !== ALL_DATASOURCES_KEY && context.dataSourceKey && ruleDs !== context.dataSourceKey) {
          continue;
        }
        if (!this.matchCondition(rule, type, context)) {
          continue;
        }

        const ruleId = Number(readRuleField(rule, 'id'));
        if (!Number.isFinite(ruleId)) continue;

        const rawSilence = Number(readRuleField(rule, 'silenceMinutes'));
        const silenceMs =
          Number.isFinite(rawSilence) && rawSilence <= 0
            ? 0
            : (Number.isFinite(rawSilence) ? rawSilence : 5) * 60 * 1000;
        const lastTriggeredVal = readRuleField(rule, 'lastTriggeredAt');
        const persistedLast = lastTriggeredVal ? new Date(String(lastTriggeredVal)).getTime() : 0;
        const lastTriggered = Math.max(
          this.silenceCache.get(ruleId) || 0,
          Number.isFinite(persistedLast) ? persistedLast : 0,
        );

        if (silenceMs > 0 && lastTriggered > 0 && now - lastTriggered < silenceMs) {
          continue;
        }

        this.silenceCache.set(ruleId, now);
        tryRunExclusive(this.app, `alert-rule-${ruleId}`, 15_000, async () => {
          await this.dispatchAlert(rule, ruleId, context);
        }).catch((err: unknown) => {
          if (this.silenceCache.get(ruleId) === now) {
            this.silenceCache.delete(ruleId);
          }
          const msg = err instanceof Error ? err.message : String(err);
          this.app.logger?.warn?.(`[dpm-logs] Alert dispatch failed: ${msg}`);
        });
      }
    } catch {
      // Ignore alert check errors during DB initialization
    }
  }

  private matchCondition(rule: RuleRowLike, type: string, context: AlertContext): boolean {
    const rawCond = readRuleField(rule, 'condition');
    const condition = rawCond && typeof rawCond === 'object' ? (rawCond as Record<string, unknown>) : {};

    if (type === ALERT_RULE_TYPES.KEYWORD) {
      const keyword = typeof condition.keyword === 'string' ? condition.keyword.trim() : '';
      if (!keyword) return false;
      const haystack = `${context.message || ''} ${context.title || ''} ${context.stack || ''} ${context.sql || ''}`;
      return haystack.toLowerCase().includes(keyword.toLowerCase());
    }
    if (type === ALERT_RULE_TYPES.SLOW_SQL) {
      const threshold = Number(condition.thresholdMs) || 1000;
      return (context.durationMs || 0) >= threshold;
    }
    if (type === ALERT_RULE_TYPES.STATUS_5XX) {
      const code = context.statusCode || 0;
      return code >= 500 && code <= 599;
    }
    if (type === ALERT_RULE_TYPES.ERROR_LOG) {
      return (context.level || '').toUpperCase() === 'ERROR';
    }
    return true;
  }

  private async dispatchAlert(rule: RuleRowLike, ruleId: number, context: AlertContext): Promise<void> {
    const ruleRepo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.ALERT_RULES) as
      | { update?: (opts: { filterByTk: number; values: Record<string, unknown> }) => Promise<unknown> }
      | undefined;
    const logRepo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.ALERT_LOGS) as
      | { create?: (opts: { values: Record<string, unknown> }) => Promise<unknown> }
      | undefined;

    if (ruleRepo?.update) {
      await ruleRepo.update({ filterByTk: ruleId, values: { lastTriggeredAt: new Date() } }).catch(() => undefined);
    }

    const enriched: AlertContext = { ...context };
    if (Boolean(readRuleField(rule, 'aiSummaryEnabled')) && this.aiAnalyzer) {
      try {
        const aiCfgRaw = readRuleField(rule, 'aiSummaryConfig');
        const aiCfg = aiCfgRaw && typeof aiCfgRaw === 'object' ? (aiCfgRaw as Record<string, unknown>) : undefined;
        const summaryRes = await this.aiAnalyzer.generateAlertRootCauseSummary(context, {
          timeoutMs: 8000,
          llmSelection: aiCfg,
        });
        if (summaryRes?.summary) {
          enriched.aiSummary = summaryRes.summary;
        }
      } catch {
        // Proceed without AI summary on timeout
      }
    }

    const channelType = String(readRuleField(rule, 'channelType') || '');
    const channelConfigRaw = readRuleField(rule, 'channelConfig');
    const channelConfig =
      channelConfigRaw && typeof channelConfigRaw === 'object' ? (channelConfigRaw as Record<string, unknown>) : {};
    const workflowKey = String(readRuleField(rule, 'workflowKey') || '').trim();

    let status = 'success';
    let errorMsg = '';

    try {
      await this.sendToChannel(channelType, channelConfig, enriched);
      if (workflowKey) {
        await this.triggerBoundWorkflow(workflowKey, enriched, ruleId);
      }
    } catch (error: unknown) {
      status = 'failed';
      errorMsg = error instanceof Error ? error.message : String(error);
    }

    if (logRepo?.create) {
      const ruleName = String(readRuleField(rule, 'name') || `Rule #${ruleId}`);
      const content = enriched.aiSummary
        ? `${enriched.message || ''}\n\n[AI Root-Cause Summary]\n${enriched.aiSummary}`
        : enriched.message || JSON.stringify(context);
      await logRepo
        .create({
          values: {
            ruleId,
            ruleName,
            dataSourceKey: enriched.dataSourceKey || 'main',
            channelType,
            title: enriched.title || `[Alert] ${ruleName}`,
            content,
            status,
            errorMsg,
          },
        })
        .catch(() => undefined);
    }
  }

  private async triggerBoundWorkflow(workflowKey: string, context: AlertContext, ruleId: number): Promise<void> {
    const pm = this.app.pm as unknown as { get?: (name: string) => unknown } | undefined;
    const wfPlugin = (pm?.get?.('@nocobase/plugin-workflow') || pm?.get?.('workflow')) as
      | {
          trigger?: (
            workflow: unknown,
            payload: Record<string, unknown>,
            opts?: Record<string, unknown>,
          ) => Promise<unknown>;
        }
      | undefined;
    if (!wfPlugin?.trigger) return;

    const wfRepo = this.app.db?.getRepository?.('workflows') as
      | { findOne?: (opts: { filter: Record<string, unknown> }) => Promise<unknown> }
      | undefined;
    if (!wfRepo?.findOne) return;

    const workflow = await wfRepo.findOne({ filter: { key: workflowKey, enabled: true } });
    if (workflow) {
      await wfPlugin.trigger(workflow, { data: { ruleId, ...context } });
    }
  }

  private resolveNotificationPlugin(): {
    send: (payload: Record<string, unknown>) => Promise<{ status?: string; reason?: string }>;
  } | null {
    const pm = this.app.pm as unknown as { get?: (name: string) => unknown } | undefined;
    if (!pm?.get) return null;
    for (const name of ['@nocobase/plugin-notification-manager', 'notification-manager']) {
      try {
        const plugin = pm.get(name) as { send?: unknown } | undefined;
        if (plugin && typeof plugin.send === 'function') {
          return plugin as {
            send: (payload: Record<string, unknown>) => Promise<{ status?: string; reason?: string }>;
          };
        }
      } catch {
        // Continue lookup
      }
    }
    return null;
  }

  private async sendToChannel(
    channelType: string,
    config: Record<string, unknown>,
    context: AlertContext,
  ): Promise<void> {
    const title = context.title || '[NocoBase Database Plus Alert]';
    const timeStr = new Date().toISOString();
    const lines = [
      `### ${title}`,
      `- **Time**: ${timeStr}`,
      context.dataSourceKey ? `- **Data Source**: \`${context.dataSourceKey}\`` : '',
      context.level ? `- **Level**: \`${context.level}\`` : '',
      context.path ? `- **Endpoint**: \`${context.method || 'GET'} ${context.path}\`` : '',
      context.statusCode ? `- **HTTP Status**: \`${context.statusCode}\`` : '',
      context.durationMs ? `- **Duration**: \`${context.durationMs} ms\`` : '',
      context.user ? `- **User**: \`${context.user}\`` : '',
      context.sql ? `- **SQL**:\n\`\`\`sql\n${context.sql.slice(0, 1200)}\n\`\`\`` : '',
      context.message ? `- **Detail**: ${context.message}` : '',
      context.aiSummary ? `- **AI Summary**:\n${context.aiSummary}` : '',
    ].filter(Boolean);
    const markdownBody = lines.join('\n');

    if (channelType === ALERT_CHANNELS.NOTIFICATION_MANAGER) {
      const channelName = String(config.channelName || config.channelId || '').trim();
      if (!channelName) {
        throw new Error('Notification Manager channelName is required');
      }
      const plugin = this.resolveNotificationPlugin();
      if (!plugin) {
        throw new Error('@nocobase/plugin-notification-manager is not enabled');
      }
      const res = await plugin.send({
        channelName,
        message: { title, content: markdownBody, ...context },
        triggerFrom: 'plugin-database-plus-manager',
        data: { title },
      });
      if (res?.status === 'failure') {
        throw new Error(`Notification delivery failed: ${res.reason || 'unknown'}`);
      }
      return;
    }

    const webhookUrl = String(config.webhookUrl || '').trim();
    this.assertSafeWebhookUrl(webhookUrl);

    switch (channelType) {
      case ALERT_CHANNELS.SLACK: {
        const res = await this.safeFetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: `${title}\n${markdownBody}` }),
        });
        if (!res.ok) throw new Error(`Slack webhook HTTP ${res.status}`);
        break;
      }

      case ALERT_CHANNELS.TEAMS: {
        const res = await this.safeFetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, text: markdownBody }),
        });
        if (!res.ok) throw new Error(`Teams webhook HTTP ${res.status}`);
        break;
      }

      case ALERT_CHANNELS.TELEGRAM: {
        const chatId = String(config.chatId || '').trim();
        const res = await this.safeFetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(chatId ? { chat_id: chatId } : {}),
            text: `${title}\n\n${context.message || ''}${context.sql ? `\nSQL: ${context.sql.slice(0, 500)}` : ''}`,
          }),
        });
        if (!res.ok) throw new Error(`Telegram webhook HTTP ${res.status}`);
        break;
      }

      case ALERT_CHANNELS.WECOM: {
        const res = await this.safeFetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ msgtype: 'markdown', markdown: { content: markdownBody } }),
        });
        const json = (await res.json()) as { errcode?: number; errmsg?: string };
        if (json.errcode && json.errcode !== 0) {
          throw new Error(`WeCom error [${json.errcode}]: ${json.errmsg || ''}`);
        }
        break;
      }

      case ALERT_CHANNELS.DINGTALK: {
        let signedUrl = webhookUrl;
        const secret = typeof config.secret === 'string' ? config.secret.trim() : '';
        if (secret) {
          const timestamp = Date.now();
          const sign = encodeURIComponent(
            crypto.createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64'),
          );
          signedUrl += `${signedUrl.includes('?') ? '&' : '?'}timestamp=${timestamp}&sign=${sign}`;
        }
        const res = await this.safeFetch(signedUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ msgtype: 'markdown', markdown: { title, text: markdownBody } }),
        });
        const json = (await res.json()) as { errcode?: number; errmsg?: string };
        if (json.errcode && json.errcode !== 0) {
          throw new Error(`DingTalk error [${json.errcode}]: ${json.errmsg || ''}`);
        }
        break;
      }

      case ALERT_CHANNELS.FEISHU: {
        const res = await this.safeFetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msg_type: 'interactive',
            card: {
              header: { title: { tag: 'plain_text', content: title }, template: 'red' },
              elements: [{ tag: 'markdown', content: markdownBody }],
            },
          }),
        });
        const json = (await res.json()) as { code?: number; StatusCode?: number; msg?: string };
        if ((json.code ?? json.StatusCode ?? 0) !== 0) {
          throw new Error(`Feishu error: ${json.msg || 'failed'}`);
        }
        break;
      }

      case ALERT_CHANNELS.CUSTOM_WEBHOOK: {
        const method = String(config.method || 'POST').toUpperCase();
        const customHeaders =
          typeof config.headers === 'string'
            ? (JSON.parse(config.headers) as Record<string, string>)
            : isPlainRecord(config.headers)
              ? (config.headers as Record<string, string>)
              : {};
        const res = await this.safeFetch(webhookUrl, {
          method,
          headers: { 'Content-Type': 'application/json', ...customHeaders },
          body: JSON.stringify({ title, time: timeStr, context, markdown: markdownBody }),
        });
        if (!res.ok) {
          throw new Error(`Custom webhook HTTP ${res.status}`);
        }
        break;
      }

      default:
        throw new Error(`Unsupported alert channel type: ${channelType}`);
    }
  }
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}
