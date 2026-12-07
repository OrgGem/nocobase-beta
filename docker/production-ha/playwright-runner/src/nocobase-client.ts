/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ExternalIngestRunPayload, HttpFetchFn, RunnerConfig, TestRunManifest } from './types';

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 502, 503, 504]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class NocoBaseRunnerClient {
  private readonly fetchFn: HttpFetchFn;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;

  constructor(options?: { fetchFn?: HttpFetchFn; maxRetries?: number; baseRetryDelayMs?: number }) {
    this.fetchFn = options?.fetchFn ?? ((url, init) => fetch(url, init));
    this.maxRetries = options?.maxRetries ?? 3;
    this.baseRetryDelayMs = options?.baseRetryDelayMs ?? 500;
  }

  async fetchRunManifest(config: RunnerConfig): Promise<TestRunManifest | null> {
    if (!config.manifestUrl) {
      return null;
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(config.reportToken ? { 'x-test-callback-token': config.reportToken } : {}),
    };

    const response = await this.requestWithRetry(config.manifestUrl, {
      method: 'GET',
      headers,
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw new Error(
        `Failed to fetch NocoBase run manifest from ${config.manifestUrl} (HTTP ${response.status}): ${rawText.slice(0, 400)}`,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch (error) {
      throw new Error(
        `Invalid JSON from NocoBase manifest endpoint: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const unwrapped = isPlainObject(parsed) && isPlainObject(parsed.data) ? parsed.data : parsed;
    if (!isPlainObject(unwrapped) || !Array.isArray(unwrapped.cases)) {
      throw new Error('Malformed TestRunManifest response: expected object containing cases[] array');
    }

    return unwrapped as unknown as TestRunManifest;
  }

  async submitRunReport(
    config: RunnerConfig,
    payload: ExternalIngestRunPayload,
  ): Promise<{ submitted: boolean; status: number; responseBody: unknown }> {
    if (!config.reportUrl || config.runId <= 0) {
      return { submitted: false, status: 0, responseBody: null };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(config.reportToken ? { 'x-test-callback-token': config.reportToken } : {}),
    };

    const response = await this.requestWithRetry(config.reportUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw new Error(
        `Failed to submit test report to ${config.reportUrl} (HTTP ${response.status}): ${rawText.slice(0, 500)}`,
      );
    }

    let parsedBody: unknown = rawText;
    try {
      parsedBody = rawText ? (JSON.parse(rawText) as unknown) : null;
    } catch {
      // Non-JSON 2xx acknowledgement is still valid
    }

    return {
      submitted: true,
      status: response.status,
      responseBody: parsedBody,
    };
  }

  private async requestWithRetry(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string },
  ) {
    let lastError: unknown;
    for (let attemptIdx = 0; attemptIdx <= this.maxRetries; attemptIdx += 1) {
      try {
        const resp = await this.fetchFn(url, {
          ...init,
          signal: AbortSignal.timeout(30_000),
        });
        if (!RETRYABLE_HTTP_STATUSES.has(resp.status) || attemptIdx === this.maxRetries) {
          return resp;
        }
      } catch (error) {
        lastError = error;
        if (attemptIdx === this.maxRetries) {
          throw error;
        }
      }
      await delay(this.baseRetryDelayMs * Math.pow(2, attemptIdx));
    }
    throw lastError instanceof Error ? lastError : new Error(`HTTP request to ${url} failed`);
  }
}
