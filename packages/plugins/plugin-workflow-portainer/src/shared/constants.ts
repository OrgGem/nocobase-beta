/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const PLUGIN_NAMESPACE = 'plugin-workflow-portainer';
export const PORTAINER_INSTANCES_COLLECTION = 'portainerInstances';
export const PORTAINER_GIT_PIPELINES_COLLECTION = 'portainerGitPipelines';
export const PORTAINER_GIT_PIPELINE_RUNS_COLLECTION = 'portainerGitPipelineRuns';
export const PORTAINER_RESOURCE = 'portainerWorkflow';
export const PORTAINER_ACL_SNIPPET = 'pm.plugin-workflow-portainer';

export const INSTRUCTION_GROUP_KEY = 'portainer';
export const GIT_PIPELINE_WORKFLOW_KEY = 'portainer-git-pipeline';

export const INSTRUCTION_TYPES = {
  redeploy: 'portainer-stack-redeploy',
  control: 'portainer-stack-control',
  gitPipeline: 'portainer-git-pipeline-run',
} as const;

export const SECRET_MASK = '••••••••';
export const DEFAULT_TIMEOUT_MS = 600_000;
export const DEFAULT_BUILD_TIMEOUT_MS = 900_000;
export const DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC = 2;
export const MAX_DEPLOY_COOLDOWN_BUFFER_SEC = 300;
export const DEFAULT_POLL_INTERVAL_SEC = 300;
export const MIN_POLL_INTERVAL_SEC = 30;
export const MAX_POLL_INTERVAL_SEC = 86_400;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 3_600_000;

export const DEFAULT_IMAGE_KEEP_COUNT = 5;
export const DEFAULT_IMAGE_MAX_AGE_DAYS = 0;
export const DEFAULT_PROTECTED_IMAGE_TAGS = 'latest,prod,production,stable';

export const DEFAULT_LIST_PAGE_SIZE = 10;
export const MAX_LIST_PAGE_SIZE = 100;
export const LIST_SNAPSHOT_CACHE_TTL_MS = 15_000;

export function normalizeDeployCooldownBufferSec(value: unknown): number {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) {
    return DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC;
  }
  const seconds = Number(value);
  return Number.isFinite(seconds)
    ? Math.min(MAX_DEPLOY_COOLDOWN_BUFFER_SEC, Math.max(0, Math.trunc(seconds)))
    : DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC;
}
