/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { parseDocument } from 'yaml';
import { isPlainRecord } from '../../shared/diff';
import type { ExpectedServiceImageArtifact } from '../../shared/types';

export interface CandidateStack {
  content: string;
  replicas: Record<string, number>;
}

/** Pin only the application services. Keep the rest of the stack, including sidecars, intact. */
export function renderCandidateStack(
  source: string,
  images: ExpectedServiceImageArtifact[],
  qa?: { schema: string; runId: number },
): CandidateStack {
  const doc = parseDocument(source);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  const compose: unknown = doc.toJSON();
  if (!isPlainRecord(compose) || !isPlainRecord(compose.services)) throw new Error('Missing Compose services');
  const replicas: Record<string, number> = {};
  for (const artifact of images) {
    const name = artifact.serviceName;
    const service = compose.services[name];
    if (!name || !isPlainRecord(service) || typeof service.image !== 'string' || Object.hasOwn(replicas, name)) {
      throw new Error(`Expected exactly one Compose image for application service "${name}"`);
    }
    const path = ['services', name];
    const deploy = isPlainRecord(service.deploy) ? service.deploy : {};
    const count = Number(deploy.replicas ?? service.scale ?? 1);
    if (!Number.isSafeInteger(count) || count < 1) throw new Error(`Invalid replicas for service ${name}`);
    replicas[name] = count;
    const image = artifact.repoDigest || artifact.imageRef;
    if (!image || (artifact.repoDigest && !/@sha256:[a-f0-9]{64}$/.test(image))) {
      throw new Error(`Invalid application image for ${name}`);
    }
    doc.setIn([...path, 'image'], image);
    doc.setIn([...path, 'pull_policy'], artifact.repoDigest ? 'always' : 'never');
    if (qa) {
      const overrides = { DB_SCHEMA: qa.schema, PG_SCHEMA: qa.schema, TEST_RUN_ID: String(qa.runId) };
      const current = service.environment;
      if (Array.isArray(current)) {
        const entries = current.filter((v) => !Object.hasOwn(overrides, String(v).split('=')[0]));
        doc.setIn([...path, 'environment'], [...entries, ...Object.entries(overrides).map(([k, v]) => `${k}=${v}`)]);
      } else {
        doc.setIn([...path, 'environment'], { ...(isPlainRecord(current) ? current : {}), ...overrides });
      }
    }
  }
  return { content: String(doc), replicas };
}
