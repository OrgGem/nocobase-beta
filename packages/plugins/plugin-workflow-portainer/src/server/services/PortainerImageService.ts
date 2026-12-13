/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';
import type Application from '@nocobase/server';
import {
  DEFAULT_IMAGE_KEEP_COUNT,
  DEFAULT_IMAGE_MAX_AGE_DAYS,
  DEFAULT_PROTECTED_IMAGE_TAGS,
  PORTAINER_GIT_PIPELINE_RUNS_COLLECTION,
} from '../../shared/constants';
import type {
  GitPipelineRunState,
  ID,
  ImageUsageFilter,
  PortainerGitPipelineStageSummary,
  PortainerImageCleanupCandidate,
  PortainerImageCleanupResult,
  PortainerImageMatchedRun,
  PortainerImagesFilterOptions,
  PortainerImagesListSummary,
  PortainerImageSummary,
} from '../../shared/types';
import { resolvePortainerInstance, type ResolvedPortainerInstance } from '../instructions/helpers';
import { assertPositiveInt, type PortainerClient, splitDockerImageRef } from './PortainerClient';

export function clampImageKeepCount(raw?: unknown, fallback = DEFAULT_IMAGE_KEEP_COUNT): number {
  if (raw === null || typeof raw === 'undefined' || String(raw).trim() === '') {
    return fallback;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return fallback;
  }
  return Math.min(500, Math.trunc(num));
}

export function clampImageMaxAgeDays(raw?: unknown, fallback = DEFAULT_IMAGE_MAX_AGE_DAYS): number {
  if (raw === null || typeof raw === 'undefined' || String(raw).trim() === '') {
    return fallback;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return fallback;
  }
  return Math.min(3650, Math.trunc(num));
}

export function parsePatternList(raw?: string | null, defaultValue = ''): string[] {
  const source = raw === null || typeof raw === 'undefined' ? defaultValue : String(raw);
  return Array.from(
    new Set(
      source
        .split(/[,;\r\n]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
}

export function matchesWildcardPattern(value: string, pattern: string): boolean {
  const cleanVal = value.trim().toLowerCase();
  const cleanPat = pattern.trim().toLowerCase();
  if (!cleanVal || !cleanPat) {
    return false;
  }
  if (!cleanPat.includes('*')) {
    return cleanVal === cleanPat;
  }
  const escaped = cleanPat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(cleanVal);
}

export function matchesRepositoryFilter(repository: string, patterns: string[]): boolean {
  if (patterns.length === 0) {
    return true;
  }
  const cleanRepo = repository.trim().toLowerCase();
  return patterns.some((pat) => {
    const cleanPat = pat.trim().toLowerCase();
    if (!cleanPat) return false;
    if (cleanPat.includes('*')) {
      return matchesWildcardPattern(cleanRepo, cleanPat);
    }
    return cleanRepo === cleanPat || cleanRepo.startsWith(`${cleanPat}/`) || cleanRepo.endsWith(`/${cleanPat}`);
  });
}

function cleanInterpolatedImageRepo(rawImageExpr: string, knownEnv?: Record<string, string>): string | null {
  let expr = rawImageExpr.trim().replace(/^['"]|['"]$/g, '');
  if (!expr) return null;

  expr = expr.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, varName: string, defVal?: string) => {
    if (knownEnv && typeof knownEnv[varName] === 'string' && knownEnv[varName]) {
      return knownEnv[varName];
    }
    return typeof defVal === 'string' && defVal ? defVal : '__TAG__';
  });
  expr = expr.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_match, varName: string) => {
    if (knownEnv && typeof knownEnv[varName] === 'string' && knownEnv[varName]) {
      return knownEnv[varName];
    }
    return '__TAG__';
  });

  const { repository } = splitDockerImageRef(expr);
  if (!repository || repository.includes('__TAG__') || repository.includes('$')) {
    return null;
  }
  return repository;
}

export function extractComposeServiceImages(
  stackFileContent: string,
  stackName?: string | null,
  knownEnv?: Record<string, string>,
): Array<{ serviceName?: string; repository: string }> {
  const entries: Array<{ serviceName?: string; repository: string }> = [];
  const seen = new Set<string>();
  const addEntry = (serviceName: string | null, repository: string) => {
    const key = `${serviceName ?? ''}::${repository}`;
    if (!seen.has(key)) {
      seen.add(key);
      entries.push({ ...(serviceName ? { serviceName } : {}), repository });
    }
  };

  const text = String(stackFileContent ?? '');
  if (!text.trim()) {
    return [];
  }

  const lines = text.split(/\r?\n/);
  let inServices = false;
  let currentService: string | null = null;
  let currentServiceHasBuild = false;
  let currentServiceHasExplicitImage = false;

  const flushServiceBuildDefault = () => {
    if (currentService && currentServiceHasBuild && !currentServiceHasExplicitImage && stackName) {
      const cleanStack = stackName.trim();
      if (cleanStack) {
        addEntry(currentService, `${cleanStack}-${currentService}`);
        addEntry(currentService, `${cleanStack}_${currentService}`);
      }
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (/^services\s*:\s*(?:#.*)?$/.test(line)) {
      inServices = true;
      currentService = null;
      continue;
    }

    if (inServices && /^\S/.test(line) && !/^services\s*:/.test(line)) {
      flushServiceBuildDefault();
      inServices = false;
      currentService = null;
    }

    if (inServices) {
      const serviceMatch = line.match(/^ {2}([A-Za-z0-9_.-]+)\s*:\s*(?:#.*)?$/);
      if (serviceMatch) {
        flushServiceBuildDefault();
        currentService = serviceMatch[1];
        currentServiceHasBuild = false;
        currentServiceHasExplicitImage = false;
        continue;
      }
      if (currentService && /^ {4}build\s*:/.test(line)) {
        currentServiceHasBuild = true;
      }
    }

    const imageMatch = line.match(/^\s*image\s*:\s*(.+?)(?:\s+#.*)?$/);
    if (imageMatch) {
      if (currentService) {
        currentServiceHasExplicitImage = true;
      }
      const parsed = cleanInterpolatedImageRepo(imageMatch[1], knownEnv);
      if (parsed) {
        addEntry(currentService, parsed);
      }
    }

    for (const cliMatch of line.matchAll(/(?:(?:-t|--tag)(?:=|\s+)|name=)([^\s,'";]+)/g)) {
      const parsed = cleanInterpolatedImageRepo(cliMatch[1], knownEnv);
      if (parsed) {
        addEntry(currentService, parsed);
      }
    }
  }
  flushServiceBuildDefault();

  return entries;
}

export function extractComposeImageRepositories(
  stackFileContent: string,
  stackName?: string | null,
  knownEnv?: Record<string, string>,
): string[] {
  return Array.from(
    new Set(extractComposeServiceImages(stackFileContent, stackName, knownEnv).map((e) => e.repository)),
  );
}

export function summarizeImages(images: PortainerImageSummary[]): PortainerImagesListSummary {
  let inUseCount = 0;
  let unusedCount = 0;
  let danglingCount = 0;
  let totalSizeBytes = 0;
  let unusedSizeBytes = 0;

  for (const img of images) {
    totalSizeBytes += img.sizeBytes;
    if (img.dangling) {
      danglingCount += 1;
    }
    if (img.inUse) {
      inUseCount += 1;
    } else {
      unusedCount += 1;
      unusedSizeBytes += img.sizeBytes;
    }
  }

  return {
    totalCount: images.length,
    inUseCount,
    unusedCount,
    danglingCount,
    totalSizeBytes,
    unusedSizeBytes,
  };
}

export function extractImageFilterOptions(images: PortainerImageSummary[]): PortainerImagesFilterOptions {
  const repoSet = new Set<string>();
  const tagSet = new Set<string>();
  const svcSet = new Set<string>();

  for (const img of images) {
    for (const r of img.repositories) {
      if (r) repoSet.add(r);
    }
    for (const rt of img.repoTags) {
      const { tag } = splitDockerImageRef(rt);
      if (tag) tagSet.add(tag);
    }
    for (const c of img.usedByContainers) {
      if (c.serviceName) svcSet.add(c.serviceName);
      if (c.name) svcSet.add(c.name);
    }
  }

  return {
    repositories: Array.from(repoSet).sort((a, b) => a.localeCompare(b)),
    tags: Array.from(tagSet).sort((a, b) => a.localeCompare(b)),
    services: Array.from(svcSet).sort((a, b) => a.localeCompare(b)),
  };
}

export function filterImagesByQuery(
  images: PortainerImageSummary[],
  options?: {
    usageFilter?: ImageUsageFilter;
    repository?: string | null;
    tag?: string | null;
    containerService?: string | null;
    search?: string | null;
  },
): PortainerImageSummary[] {
  const usage = options?.usageFilter ?? 'all';
  const repoFilter = String(options?.repository ?? '')
    .trim()
    .toLowerCase();
  const tagFilter = String(options?.tag ?? '')
    .trim()
    .toLowerCase();
  const svcFilter = String(options?.containerService ?? '')
    .trim()
    .toLowerCase();
  const q = String(options?.search ?? '')
    .trim()
    .toLowerCase();

  return images.filter((img) => {
    if (usage === 'unused' && img.inUse) return false;
    if (usage === 'in_use' && !img.inUse) return false;
    if (usage === 'dangling' && !img.dangling) return false;

    if (repoFilter) {
      if (repoFilter === '<none>') {
        if (!img.dangling) return false;
      } else if (!img.repositories.some((r) => r.toLowerCase().includes(repoFilter))) {
        return false;
      }
    }

    if (tagFilter) {
      const hasMatchingTag = img.repoTags.some((rt) => splitDockerImageRef(rt).tag.toLowerCase().includes(tagFilter));
      if (!hasMatchingTag) return false;
    }

    if (svcFilter) {
      const hasMatchingService = img.usedByContainers.some(
        (c) =>
          c.name.toLowerCase().includes(svcFilter) ||
          c.serviceName?.toLowerCase().includes(svcFilter) ||
          c.stackName?.toLowerCase().includes(svcFilter),
      );
      if (!hasMatchingService) return false;
    }

    if (!q) return true;
    if (img.shortId.toLowerCase().includes(q) || img.id.toLowerCase().includes(q)) {
      return true;
    }
    if (img.endpointName?.toLowerCase().includes(q)) {
      return true;
    }
    if (img.repoTags.some((tag) => tag.toLowerCase().includes(q))) {
      return true;
    }
    if (img.matchedRun) {
      if (
        String(img.matchedRun.runId).includes(q) ||
        img.matchedRun.commitSha.toLowerCase().includes(q) ||
        img.matchedRun.branch.toLowerCase().includes(q)
      ) {
        return true;
      }
    }
    if (
      img.usedByContainers.some(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.serviceName?.toLowerCase().includes(q) ||
          c.stackName?.toLowerCase().includes(q),
      )
    ) {
      return true;
    }
    return false;
  });
}

export const KNOWN_BUILDER_REPOS = new Set([
  'moby/buildkit',
  'docker',
  'library/docker',
  'gcr.io/kaniko-project/executor',
  'quay.io/buildah/stable',
]);

export interface ResolvedPipelineImageScope {
  instance: ResolvedPortainerInstance;
  endpointId: number;
  matchedRepositories: string[];
  tagToRunMap: Map<string, PortainerImageMatchedRun>;
  protectedRunTags: string[];
  protectedImageIds: string[];
  stackNames: string[];
}

export async function collectCiProtectedImageRefs(
  app: Application,
  options?: { portainerPipelineId?: number | null },
): Promise<{ protectedTags: string[]; protectedImageIds: string[] }> {
  const protectedTags = new Set<string>();
  const protectedImageIds = new Set<string>();

  const hasCollection = (name: string): boolean => {
    try {
      return Boolean(app.db.getCollection(name));
    } catch {
      return false;
    }
  };

  let matchingCiPipelineIds: number[] = [];
  if (hasCollection('ciPipelines')) {
    const ciPipelines = (await app.db
      .getRepository('ciPipelines')
      .find({
        filter: options?.portainerPipelineId ? { portainerPipelineId: options.portainerPipelineId } : {},
        limit: 200,
      })
      .catch(() => [])) as Model[];

    matchingCiPipelineIds = ciPipelines.map((p) => Number(p.get('id'))).filter((n) => Number.isFinite(n) && n > 0);
    for (const ciPipe of ciPipelines) {
      const lkg = ciPipe.get('lastKnownGoodSnapshot') as Record<string, unknown> | null;
      if (lkg && typeof lkg === 'object') {
        if (typeof lkg.verifiedImageTag === 'string' && lkg.verifiedImageTag.trim()) {
          protectedTags.add(lkg.verifiedImageTag.trim());
        }
        const verifiedImages = Array.isArray(lkg.verifiedAppImages) ? lkg.verifiedAppImages : [];
        for (const item of verifiedImages) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          for (const field of ['imageId', 'imageConfigId', 'repoDigest', 'imageRef']) {
            const rawValue = rec[field];
            const val = typeof rawValue === 'string' ? rawValue.trim() : '';
            if (!val) continue;
            protectedImageIds.add(val);
            if (!val.startsWith('sha256:') && !val.includes('@sha256:')) {
              const { tag } = splitDockerImageRef(val);
              if (tag) protectedTags.add(tag);
            }
          }
        }
      }
    }
  }

  if (hasCollection('ciGateRuns')) {
    if (!options?.portainerPipelineId || matchingCiPipelineIds.length > 0) {
      const gateFilter: Record<string, unknown> = {
        state: { $notIn: ['succeeded', 'failed', 'canceled'] },
        ...(options?.portainerPipelineId ? { pipelineId: { $in: matchingCiPipelineIds } } : {}),
      };
      const activeGates = (await app.db
        .getRepository('ciGateRuns')
        .find({ filter: gateFilter, limit: 200 })
        .catch(() => [])) as Model[];

      const activeBuildRunIds: number[] = [];
      for (const g of activeGates) {
        const sha = String(g.get('commitSha') ?? '').trim();
        if (sha) {
          protectedTags.add(sha);
          protectedTags.add(sha.slice(0, 7));
          protectedTags.add(sha.slice(0, 8));
        }
        const bId = Number(g.get('buildRunId') ?? 0);
        if (Number.isFinite(bId) && bId > 0) {
          activeBuildRunIds.push(bId);
        }
      }

      if (activeBuildRunIds.length > 0 && hasCollection(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION)) {
        const linkedBuilds = (await app.db
          .getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION)
          .find({ filter: { id: { $in: Array.from(new Set(activeBuildRunIds)) } } })
          .catch(() => [])) as Model[];
        for (const b of linkedBuilds) {
          const buildRes = b.get('buildResult') as PortainerGitPipelineStageSummary | null;
          if (buildRes?.resolvedImageTag) {
            protectedTags.add(buildRes.resolvedImageTag);
          }
          for (const art of buildRes?.serviceArtifacts ?? []) {
            if (art.tag) protectedTags.add(art.tag);
            if (art.imageConfigId) protectedImageIds.add(art.imageConfigId);
            if (art.repoDigest) protectedImageIds.add(art.repoDigest);
            if (art.imageRef) protectedImageIds.add(art.imageRef);
          }
        }
      }
    }
  }

  return {
    protectedTags: Array.from(protectedTags),
    protectedImageIds: Array.from(protectedImageIds),
  };
}

export async function resolvePipelineImageScope(
  app: Application,
  pipeline: Model,
  options?: {
    overrideInstanceId?: ID | null;
    overrideEndpointId?: ID | null;
    signal?: AbortSignal;
  },
): Promise<ResolvedPipelineImageScope> {
  const pipelineId = Number(pipeline.get('id'));
  const pipelineName = String(pipeline.get('name') ?? '');
  const buildInstanceId = pipeline.get('buildInstanceId') != null ? Number(pipeline.get('buildInstanceId')) : null;
  const deployEnabled = Boolean(pipeline.get('deployEnabled'));
  const deployInstanceId =
    pipeline.get('deployInstanceId') != null ? Number(pipeline.get('deployInstanceId')) : buildInstanceId;

  const targetInstanceId =
    options?.overrideInstanceId != null && String(options.overrideInstanceId).trim() !== ''
      ? options.overrideInstanceId
      : buildInstanceId;
  const instance = await resolvePortainerInstance(app, targetInstanceId);

  const buildStackId = Number(pipeline.get('buildStackId'));
  const deployStackId = pipeline.get('deployStackId') != null ? Number(pipeline.get('deployStackId')) : null;

  let endpointId: number;
  if (options?.overrideEndpointId != null && String(options.overrideEndpointId).trim() !== '') {
    endpointId = assertPositiveInt(options.overrideEndpointId, 'Environment (Endpoint) ID');
  } else if (pipeline.get('buildEndpointId') != null && Number(pipeline.get('buildEndpointId')) > 0) {
    endpointId = Number(pipeline.get('buildEndpointId'));
  } else {
    const stackDetail = await instance.client.getStackDetail(buildStackId, options?.signal);
    endpointId = stackDetail.endpointId;
  }

  const runs = app.db.getCollection(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION)
    ? await app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).find({
        filter: { pipelineId },
        sort: ['-id'],
        limit: 100,
      })
    : [];

  const imageTagEnvName = String(pipeline.get('imageTagEnvName') ?? 'IMAGE_TAG').trim();
  const tagToRunMap = new Map<string, PortainerImageMatchedRun>();
  const protectedRunTags = new Set<string>();
  const inferredRepos = new Set<string>();
  const stackNames = new Set<string>();

  const buildStackName = String(pipeline.get('buildStackName') ?? '').trim();
  const deployStackName = String(pipeline.get('deployStackName') ?? '').trim();
  if (buildStackName) stackNames.add(buildStackName);
  if (deployStackName) stackNames.add(deployStackName);

  const isExitZeroBuilder = pipeline.get('buildWaitMode') === 'container_exit_zero';
  let latestSucceededCaptured = false;

  for (const run of runs) {
    const runId = Number(run.get('id'));
    const commitSha = String(run.get('commitSha') ?? '');
    const shortSha = commitSha.slice(0, 7);
    const branch = String(run.get('branch') ?? '');
    const state = (run.get('state') as GitPipelineRunState) ?? 'queued';
    const createdAt = run.get('createdAt') ? new Date(String(run.get('createdAt'))).toISOString() : undefined;
    const rawEnv = (run.get('appliedEnv') as Record<string, string> | null) ?? null;

    const candidateTags: string[] = [];
    if (imageTagEnvName && rawEnv?.[imageTagEnvName]) {
      candidateTags.push(String(rawEnv[imageTagEnvName]).trim());
    }
    if (shortSha) candidateTags.push(shortSha);
    if (commitSha) candidateTags.push(commitSha);

    if (!latestSucceededCaptured && (state === 'succeeded' || state === 'running')) {
      if (imageTagEnvName && rawEnv?.[imageTagEnvName]) {
        protectedRunTags.add(String(rawEnv[imageTagEnvName]).trim());
      }
      if (state === 'succeeded') {
        latestSucceededCaptured = true;
      }
    }
    if (state === 'running' && shortSha) {
      protectedRunTags.add(shortSha);
    }

    for (const tagVal of candidateTags) {
      if (tagVal && !tagToRunMap.has(tagVal)) {
        tagToRunMap.set(tagVal, {
          runId,
          pipelineId,
          pipelineName,
          commitSha,
          branch,
          state,
          matchedTag: tagVal,
          createdAt,
        });
      }
    }

    const buildRes = run.get('buildResult') as PortainerGitPipelineStageSummary | null;
    if (buildRes?.stackName) stackNames.add(buildRes.stackName);
    if (!isExitZeroBuilder && Array.isArray(buildRes?.containers)) {
      for (const c of buildRes.containers) {
        const { repository } = splitDockerImageRef(c.image || '');
        if (repository && !KNOWN_BUILDER_REPOS.has(repository.toLowerCase())) {
          inferredRepos.add(repository);
        }
      }
    }

    const deployRes = run.get('deployResult') as PortainerGitPipelineStageSummary | { skipped?: boolean } | null;
    if (deployRes && 'stackId' in deployRes) {
      if (deployRes.stackName) stackNames.add(deployRes.stackName);
      if (Array.isArray(deployRes.containers)) {
        for (const c of deployRes.containers) {
          const { repository } = splitDockerImageRef(c.image || '');
          if (repository) {
            inferredRepos.add(repository);
          }
        }
      }
    }
  }

  const explicitRepos = parsePatternList(pipeline.get('imageRepoFilter') as string | null);
  if (explicitRepos.length === 0) {
    const buildFile = await instance.client.getStackFile(buildStackId, options?.signal).catch(() => '');
    for (const repo of extractComposeImageRepositories(buildFile, buildStackName)) {
      if (!isExitZeroBuilder || !KNOWN_BUILDER_REPOS.has(repo.toLowerCase())) {
        inferredRepos.add(repo);
      }
    }

    if (deployEnabled && deployStackId && deployStackId > 0) {
      const deployInst =
        deployInstanceId && deployInstanceId !== instance.id
          ? await resolvePortainerInstance(app, deployInstanceId).catch(() => null)
          : instance;
      if (deployInst) {
        const deployFile = await deployInst.client.getStackFile(deployStackId, options?.signal).catch(() => '');
        for (const repo of extractComposeImageRepositories(deployFile, deployStackName)) {
          inferredRepos.add(repo);
        }
      }
    }
  }

  const matchedRepositories = explicitRepos.length > 0 ? explicitRepos : Array.from(inferredRepos);
  const ciProtected = await collectCiProtectedImageRefs(app, { portainerPipelineId: pipelineId });
  for (const t of ciProtected.protectedTags) {
    protectedRunTags.add(t);
  }

  return {
    instance,
    endpointId,
    matchedRepositories,
    tagToRunMap,
    protectedRunTags: Array.from(protectedRunTags),
    protectedImageIds: ciProtected.protectedImageIds,
    stackNames: Array.from(stackNames),
  };
}

export function correlateAndFilterPipelineImages(
  images: PortainerImageSummary[],
  scope: Pick<ResolvedPipelineImageScope, 'matchedRepositories' | 'tagToRunMap' | 'stackNames'>,
  options?: { filterToPipeline?: boolean },
): PortainerImageSummary[] {
  const stackNameSet = new Set(scope.stackNames.map((n) => n.toLowerCase()));
  const result: PortainerImageSummary[] = [];

  for (const img of images) {
    let matchedRun: PortainerImageMatchedRun | null = null;
    for (const repoTag of img.repoTags) {
      const { tag } = splitDockerImageRef(repoTag);
      const found = scope.tagToRunMap.get(tag);
      if (found) {
        matchedRun = found;
        break;
      }
    }

    const repoMatched =
      scope.matchedRepositories.length > 0 &&
      img.repositories.some((repo) => matchesRepositoryFilter(repo, scope.matchedRepositories));
    const stackLabel = img.labels?.['com.docker.compose.project']?.toLowerCase();
    const labelMatched = Boolean(stackLabel && stackNameSet.has(stackLabel));
    const usedByStack = img.usedByContainers.some((c) => c.stackName && stackNameSet.has(c.stackName.toLowerCase()));
    const nonBuilderTagMatched =
      Boolean(matchedRun) && img.repositories.every((r) => !KNOWN_BUILDER_REPOS.has(r.toLowerCase()));

    const belongsToPipeline =
      scope.matchedRepositories.length > 0
        ? repoMatched || labelMatched
        : labelMatched || usedByStack || nonBuilderTagMatched;

    if (options?.filterToPipeline && !belongsToPipeline) {
      continue;
    }

    result.push({
      ...img,
      ...(matchedRun ? { matchedRun } : {}),
    });
  }

  return result;
}

export async function evaluateAndCleanupImages(params: {
  client: PortainerClient;
  instanceId: number;
  endpointId: number;
  repositoryPatterns?: string[];
  skipTaggedImages?: boolean;
  keepLatestCount?: number;
  maxAgeDays?: number;
  protectedTags?: string | string[] | null;
  extraProtectedTags?: string[];
  extraProtectedImageIds?: string[];
  removeDangling?: boolean;
  pruneBuildCache?: boolean;
  dryRun?: boolean;
  nowMs?: number;
  signal?: AbortSignal;
}): Promise<PortainerImageCleanupResult> {
  const dryRun = Boolean(params.dryRun);
  const keepLatestCount = clampImageKeepCount(params.keepLatestCount, DEFAULT_IMAGE_KEEP_COUNT);
  const maxAgeDays = clampImageMaxAgeDays(params.maxAgeDays, DEFAULT_IMAGE_MAX_AGE_DAYS);
  const maxAgeMs = maxAgeDays > 0 ? maxAgeDays * 86_400_000 : 0;
  const nowMs = params.nowMs ?? Date.now();
  const repoPatterns = (params.repositoryPatterns ?? []).map((p) => p.trim()).filter(Boolean);
  const removeDangling = Boolean(params.removeDangling);
  const pruneBuildCache = Boolean(params.pruneBuildCache);

  const baseProtected = Array.isArray(params.protectedTags)
    ? params.protectedTags
    : parsePatternList(
        typeof params.protectedTags === 'string' ? params.protectedTags : null,
        DEFAULT_PROTECTED_IMAGE_TAGS,
      );
  const protectedTagPatterns = Array.from(new Set([...baseProtected, ...(params.extraProtectedTags ?? [])])).filter(
    Boolean,
  );
  const protectedImageIdSet = new Set(
    (params.extraProtectedImageIds ?? []).map((item) => String(item ?? '').trim()).filter(Boolean),
  );
  const isImageProtectedByIdOrDigest = (img: PortainerImageSummary): boolean => {
    if (protectedImageIdSet.size === 0) return false;
    if (protectedImageIdSet.has(img.id) || protectedImageIdSet.has(img.shortId)) return true;
    const rawHex = img.id.replace(/^sha256:/i, '');
    if (rawHex && protectedImageIdSet.has(rawHex)) return true;
    if (img.repoDigests.some((d) => protectedImageIdSet.has(d))) return true;
    if (img.repoTags.some((t) => protectedImageIdSet.has(t))) return true;
    return false;
  };
  let hasProtectedDanglingImage = false;

  const allImages = await params.client.listImages(params.endpointId, { signal: params.signal });
  const candidates: PortainerImageCleanupCandidate[] = [];

  // Group tagged images by repository (already sorted newest -> oldest by listImages)
  const repoRankCounter = new Map<string, number>();

  for (const img of allImages) {
    if (img.dangling) {
      if (!removeDangling) {
        continue;
      }
      if (isImageProtectedByIdOrDigest(img)) {
        hasProtectedDanglingImage = true;
        candidates.push({
          id: img.id,
          shortId: img.shortId,
          targetRef: img.id,
          repoTags: [],
          sizeBytes: img.sizeBytes,
          created: img.created,
          dangling: true,
          decision: 'keep_protected',
          reason: 'Protected by active CI quality gate or last-known-good snapshot',
        });
        continue;
      }
      if (img.inUse) {
        candidates.push({
          id: img.id,
          shortId: img.shortId,
          targetRef: img.id,
          repoTags: [],
          sizeBytes: img.sizeBytes,
          created: img.created,
          dangling: true,
          decision: 'keep_in_use',
          reason: `In use by container (${img.usedByContainers.map((c) => c.name).join(', ') || 'active'})`,
        });
        continue;
      }
      if (maxAgeMs > 0 && img.created && nowMs - img.created * 1000 < maxAgeMs) {
        candidates.push({
          id: img.id,
          shortId: img.shortId,
          targetRef: img.id,
          repoTags: [],
          sizeBytes: img.sizeBytes,
          created: img.created,
          dangling: true,
          decision: 'keep_age',
          reason: `Newer than ${maxAgeDays} day(s)`,
        });
        continue;
      }
      candidates.push({
        id: img.id,
        shortId: img.shortId,
        targetRef: img.id,
        repoTags: [],
        sizeBytes: img.sizeBytes,
        created: img.created,
        dangling: true,
        decision: 'delete_image',
        reason: 'Unused dangling (<none>) image',
      });
      continue;
    }

    if (params.skipTaggedImages) {
      continue;
    }

    const matchingRepoTags = img.repoTags.filter((rt) =>
      matchesRepositoryFilter(splitDockerImageRef(rt).repository, repoPatterns),
    );
    if (matchingRepoTags.length === 0) {
      continue;
    }

    // Advance per-repository rank for every matching repository on this image
    const seenReposOnImage = new Set<string>();
    const tagRankByRepo = new Map<string, number>();
    for (const rt of matchingRepoTags) {
      const { repository } = splitDockerImageRef(rt);
      if (!seenReposOnImage.has(repository)) {
        seenReposOnImage.add(repository);
        const currentRank = repoRankCounter.get(repository) ?? 0;
        tagRankByRepo.set(repository, currentRank);
        repoRankCounter.set(repository, currentRank + 1);
      }
    }

    if (img.inUse) {
      candidates.push({
        id: img.id,
        shortId: img.shortId,
        targetRef: matchingRepoTags[0],
        repoTags: img.repoTags,
        sizeBytes: img.sizeBytes,
        created: img.created,
        dangling: false,
        decision: 'keep_in_use',
        reason: `In use by container (${img.usedByContainers.map((c) => c.name).join(', ') || 'active'})`,
      });
      continue;
    }

    if (isImageProtectedByIdOrDigest(img)) {
      candidates.push({
        id: img.id,
        shortId: img.shortId,
        targetRef: matchingRepoTags[0],
        repoTags: img.repoTags,
        sizeBytes: img.sizeBytes,
        created: img.created,
        dangling: false,
        decision: 'keep_protected',
        reason: 'Protected by active CI quality gate or last-known-good snapshot',
      });
      continue;
    }

    const removableTags: string[] = [];
    const keepDecisions: Array<{ decision: 'keep_protected' | 'keep_recent' | 'keep_age'; reason: string }> = [];

    for (const rt of matchingRepoTags) {
      const { repository, tag } = splitDockerImageRef(rt);
      const isProtected = protectedTagPatterns.some((pat) => matchesWildcardPattern(tag, pat));
      if (isProtected) {
        keepDecisions.push({ decision: 'keep_protected', reason: `Protected tag "${tag}"` });
        continue;
      }

      const rank = tagRankByRepo.get(repository) ?? 0;
      if (rank < keepLatestCount) {
        keepDecisions.push({
          decision: 'keep_recent',
          reason: `Kept within latest ${keepLatestCount} image(s) of ${repository} (#${rank + 1})`,
        });
        continue;
      }

      if (maxAgeMs > 0 && img.created && nowMs - img.created * 1000 < maxAgeMs) {
        keepDecisions.push({
          decision: 'keep_age',
          reason: `Newer than ${maxAgeDays} day(s)`,
        });
        continue;
      }

      removableTags.push(rt);
    }

    if (removableTags.length === 0) {
      const primaryKeep = keepDecisions[0] ?? { decision: 'keep_recent' as const, reason: 'Retained by rule' };
      candidates.push({
        id: img.id,
        shortId: img.shortId,
        targetRef: matchingRepoTags[0],
        repoTags: img.repoTags,
        sizeBytes: img.sizeBytes,
        created: img.created,
        dangling: false,
        decision: primaryKeep.decision,
        reason: primaryKeep.reason,
      });
      continue;
    }

    // Only delete the entire image when ALL tags on the image (including any non-targeted repo tags) are removable
    if (removableTags.length === img.repoTags.length) {
      candidates.push({
        id: img.id,
        shortId: img.shortId,
        targetRef: img.id,
        repoTags: img.repoTags,
        sizeBytes: img.sizeBytes,
        created: img.created,
        dangling: false,
        decision: 'delete_image',
        reason: `Unused image exceeding keep=${keepLatestCount}${maxAgeDays > 0 ? `, age>=${maxAgeDays}d` : ''}`,
      });
    } else {
      for (const staleTag of removableTags) {
        candidates.push({
          id: img.id,
          shortId: img.shortId,
          targetRef: staleTag,
          repoTags: img.repoTags,
          sizeBytes: 0,
          created: img.created,
          dangling: false,
          decision: 'untag_only',
          reason: `Untagging stale tag "${staleTag}" while keeping remaining protected/recent tag(s)`,
        });
      }
    }
  }

  let deletedImagesCount = 0;
  let untaggedCount = 0;
  let danglingPrunedCount = 0;
  let reclaimedBytes = 0;
  let buildCacheReclaimedBytes = 0;
  const deletedRefs: string[] = [];
  const errors: string[] = [];

  if (dryRun) {
    for (const c of candidates) {
      if (c.decision === 'delete_image') {
        deletedImagesCount += 1;
        if (c.dangling) danglingPrunedCount += 1;
        reclaimedBytes += c.sizeBytes;
        deletedRefs.push(c.repoTags[0] || c.shortId);
      } else if (c.decision === 'untag_only') {
        untaggedCount += 1;
        deletedRefs.push(c.targetRef);
      }
    }
  } else {
    for (const c of candidates) {
      if (c.decision !== 'delete_image' && c.decision !== 'untag_only') {
        continue;
      }
      try {
        await params.client.removeImage(params.endpointId, c.targetRef, {
          force: false,
          noprune: false,
          signal: params.signal,
        });
        if (c.decision === 'delete_image') {
          deletedImagesCount += 1;
          if (c.dangling) danglingPrunedCount += 1;
          reclaimedBytes += c.sizeBytes;
          deletedRefs.push(c.repoTags[0] || c.shortId);
        } else {
          untaggedCount += 1;
          deletedRefs.push(c.targetRef);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        errors.push(`${c.repoTags[0] || c.targetRef}: ${msg}`);
      }
    }

    if (removeDangling && maxAgeMs === 0 && !hasProtectedDanglingImage) {
      try {
        const pruned = await params.client.pruneDanglingImages(params.endpointId, params.signal);
        danglingPrunedCount += pruned.deletedCount;
        reclaimedBytes += pruned.reclaimedBytes;
        for (const ref of pruned.deletedRefs) {
          if (!deletedRefs.includes(ref)) {
            deletedRefs.push(ref);
          }
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        errors.push(`pruneDanglingImages: ${msg}`);
      }
    }

    if (pruneBuildCache) {
      try {
        const cacheRes = await params.client.pruneBuildCache(params.endpointId, {
          olderThanHours: maxAgeDays > 0 ? maxAgeDays * 24 : 24,
          signal: params.signal,
        });
        buildCacheReclaimedBytes += cacheRes.reclaimedBytes;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        errors.push(`pruneBuildCache: ${msg}`);
      }
    }
  }

  return {
    dryRun,
    endpointId: params.endpointId,
    instanceId: params.instanceId,
    deletedImagesCount,
    untaggedCount,
    danglingPrunedCount,
    reclaimedBytes,
    buildCacheReclaimedBytes,
    totalReclaimedBytes: reclaimedBytes + buildCacheReclaimedBytes,
    deletedRefs,
    errors,
    candidates,
    executedAt: new Date(nowMs).toISOString(),
  };
}
