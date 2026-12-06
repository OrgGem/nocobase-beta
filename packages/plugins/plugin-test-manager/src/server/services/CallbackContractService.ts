/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { verifyCallbackTokenConstantTime } from './E2ERunnerService';

export const SCOPED_CALLBACK_TOKEN_PREFIX = 'tmcb_v2.';
const DEFAULT_TOKEN_TTL_MS = 60 * 60 * 1000;

export interface ScopedCallbackTokenClaims {
  v: 2;
  tenantId: number;
  runId: number;
  groupId: string;
  attempt: number;
  exp: number;
}

export interface CallbackTokenVerificationResult {
  valid: boolean;
  mode: 'scoped_v2' | 'legacy_tenant' | 'rejected';
  claims?: ScopedCallbackTokenClaims;
  reason?: string;
}

function stableStringify(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) {
    return `[${val.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

export function computePayloadSha256(value: unknown): string {
  return createHash('sha256').update(stableStringify(value), 'utf8').digest('hex');
}

export class CallbackContractService {
  private readonly fallbackProcessSecret = randomBytes(32).toString('hex');

  private deriveSigningKey(appKey: string | undefined, tenantCallbackSecret: string): string {
    const root = (appKey || process.env.APP_KEY || this.fallbackProcessSecret).trim();
    return createHmac('sha256', root).update(`tm-cb-v2:${tenantCallbackSecret}`, 'utf8').digest('hex');
  }

  issueScopedRunToken(params: {
    appKey?: string;
    tenantCallbackSecret: string;
    tenantId: number;
    runId: number;
    groupId?: string;
    attempt?: number;
    ttlMs?: number;
  }): string {
    const claims: ScopedCallbackTokenClaims = {
      v: 2,
      tenantId: Number(params.tenantId),
      runId: Number(params.runId),
      groupId: (params.groupId || '*').trim() || '*',
      attempt: Math.max(1, Number(params.attempt || 1)),
      exp: Date.now() + Math.max(5_000, Number(params.ttlMs || DEFAULT_TOKEN_TTL_MS)),
    };
    const encodedClaims = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    const key = this.deriveSigningKey(params.appKey, params.tenantCallbackSecret);
    const sig = createHmac('sha256', key).update(encodedClaims, 'utf8').digest('hex');
    return `${SCOPED_CALLBACK_TOKEN_PREFIX}${encodedClaims}.${sig}`;
  }

  verifyRunCallbackToken(params: {
    providedToken: string;
    appKey?: string;
    tenantCallbackSecret: string;
    expectedTenantId: number;
    expectedRunId: number;
    expectedGroupId?: string | null;
    expectedAttempt?: number | null;
    requireScopedToken?: boolean;
  }): CallbackTokenVerificationResult {
    const cleanToken = String(params.providedToken || '').trim();
    if (!cleanToken) {
      return { valid: false, mode: 'rejected', reason: 'Missing callback token' };
    }

    if (cleanToken.startsWith(SCOPED_CALLBACK_TOKEN_PREFIX)) {
      const rest = cleanToken.slice(SCOPED_CALLBACK_TOKEN_PREFIX.length);
      const dotIdx = rest.lastIndexOf('.');
      if (dotIdx <= 0) {
        return { valid: false, mode: 'rejected', reason: 'Malformed scoped v2 callback token' };
      }
      const encodedClaims = rest.slice(0, dotIdx);
      const providedSig = rest.slice(dotIdx + 1);
      const key = this.deriveSigningKey(params.appKey, params.tenantCallbackSecret);
      const expectedSig = createHmac('sha256', key).update(encodedClaims, 'utf8').digest('hex');

      const sigBufA = Buffer.from(expectedSig, 'utf8');
      const sigBufB = Buffer.from(providedSig, 'utf8');
      if (sigBufA.length !== sigBufB.length || !timingSafeEqual(sigBufA, sigBufB)) {
        return { valid: false, mode: 'rejected', reason: 'Invalid scoped v2 callback token signature' };
      }

      let parsed: ScopedCallbackTokenClaims;
      try {
        parsed = JSON.parse(Buffer.from(encodedClaims, 'base64url').toString('utf8')) as ScopedCallbackTokenClaims;
      } catch {
        return { valid: false, mode: 'rejected', reason: 'Corrupted scoped v2 callback token claims' };
      }

      if (parsed.v !== 2 || parsed.exp <= Date.now()) {
        return { valid: false, mode: 'rejected', reason: 'Scoped v2 callback token has expired' };
      }
      if (Number(parsed.tenantId) !== Number(params.expectedTenantId)) {
        return { valid: false, mode: 'rejected', reason: 'Scoped v2 callback token belongs to a different tenant' };
      }
      if (Number(parsed.runId) !== Number(params.expectedRunId)) {
        return { valid: false, mode: 'rejected', reason: 'Scoped v2 callback token belongs to a different runId' };
      }
      if (
        parsed.groupId !== '*' &&
        params.expectedGroupId &&
        params.expectedGroupId.trim() &&
        parsed.groupId !== params.expectedGroupId.trim()
      ) {
        return { valid: false, mode: 'rejected', reason: 'Scoped v2 callback token groupId mismatch' };
      }
      if (
        params.expectedAttempt != null &&
        Number.isFinite(Number(params.expectedAttempt)) &&
        Number(params.expectedAttempt) > 0 &&
        Number(parsed.attempt) !== Number(params.expectedAttempt)
      ) {
        return { valid: false, mode: 'rejected', reason: 'Scoped v2 callback token attempt mismatch' };
      }

      return {
        valid: true,
        mode: 'scoped_v2',
        claims: parsed,
      };
    }

    if (params.requireScopedToken) {
      return {
        valid: false,
        mode: 'rejected',
        reason: 'Scoped v2 callback token (runId + groupId + attempt) is required for gated pipelines',
      };
    }

    if (verifyCallbackTokenConstantTime(params.tenantCallbackSecret, cleanToken)) {
      return {
        valid: true,
        mode: 'legacy_tenant',
      };
    }

    return {
      valid: false,
      mode: 'rejected',
      reason: 'Invalid callback token',
    };
  }
}
