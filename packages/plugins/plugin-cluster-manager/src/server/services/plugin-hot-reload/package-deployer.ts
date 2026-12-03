// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import * as zlib from 'zlib';
import type { Application } from '@nocobase/server';
import { resolvePluginStoragePath } from '@nocobase/utils/plugin-symlink';
import type { RedisNodeRegistry } from '../../adapters/redis-node-registry';
import { ensureNodeModulesSymlinkToStorage } from './fingerprint-inspector';
import { orchestratePluginHotReload, orchestratePluginStageSymlink } from './hot-reload-service';
import {
  isRecord,
  type BatchDeployItemResult,
  type BatchDeploySummary,
  type BatchTarballInput,
  type DeployPackageSummary,
  type HotReloadMode,
} from './types';

const gunzipAsync = promisify(zlib.gunzip);
const MAX_COMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 250 * 1024 * 1024;
const VALID_PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;

interface StagedPackageCandidate {
  uploadIndex: number;
  fileName: string;
  contentRoot: string;
  packageName: string;
  derivedName: string;
  deployedVersion: string;
  declaredDependencies: string[];
}

function readNullTerminatedUtf8(buf: Buffer, start: number, length: number): string {
  let end = start;
  const limit = start + length;
  while (end < limit && buf[end] !== 0) {
    end += 1;
  }
  return buf.subarray(start, end).toString('utf8');
}

function parseTarSize(buf: Buffer, start: number, length: number): number {
  const firstByte = buf[start];
  // Base-256 binary encoding (high bit set)
  if ((firstByte & 0x80) !== 0) {
    let value = 0;
    for (let i = start + 1; i < start + length; i += 1) {
      value = value * 256 + buf[i];
    }
    return value;
  }
  const raw = readNullTerminatedUtf8(buf, start, length).trim();
  if (!raw) {
    return 0;
  }
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid tar entry size "${raw}"`);
  }
  return parsed;
}

function parsePaxRecords(payload: Buffer): Record<string, string> {
  const text = payload.toString('utf8');
  const records: Record<string, string> = {};
  let offset = 0;
  while (offset < text.length) {
    const spaceIdx = text.indexOf(' ', offset);
    if (spaceIdx === -1) {
      break;
    }
    const recordLen = Number.parseInt(text.slice(offset, spaceIdx), 10);
    if (!Number.isFinite(recordLen) || recordLen <= 0) {
      break;
    }
    const recordBody = text.slice(spaceIdx + 1, offset + recordLen - 1);
    const eqIdx = recordBody.indexOf('=');
    if (eqIdx !== -1) {
      records[recordBody.slice(0, eqIdx)] = recordBody.slice(eqIdx + 1);
    }
    offset += recordLen;
  }
  return records;
}

function assertSafeArchiveRelativePath(entryPath: string): string {
  const normalized = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) {
    return '';
  }
  if (normalized.includes('\0') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Unsafe archive entry path "${entryPath}"`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`Path traversal detected in archive entry "${entryPath}"`);
    }
  }
  return segments.filter((seg) => seg !== '' && seg !== '.').join('/');
}

export async function extractTgzBufferToDir(compressedBuffer: Buffer, destDir: string): Promise<void> {
  if (compressedBuffer.byteLength > MAX_COMPRESSED_BYTES) {
    throw new Error(`Compressed package exceeds maximum allowed size (${MAX_COMPRESSED_BYTES} bytes).`);
  }

  const tarBuffer = await gunzipAsync(compressedBuffer, {
    maxOutputLength: MAX_UNCOMPRESSED_BYTES,
  });

  await fsp.mkdir(destDir, { recursive: true });
  const resolvedBase = path.resolve(destDir);

  let offset = 0;
  let pendingPaxPath: string | null = null;
  let pendingPaxSize: number | null = null;
  let pendingGnuLongName: string | null = null;

  while (offset + 512 <= tarBuffer.byteLength) {
    const header = tarBuffer.subarray(offset, offset + 512);
    offset += 512;

    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) {
      break;
    }

    const rawName = readNullTerminatedUtf8(header, 0, 100);
    const ustarMagic = readNullTerminatedUtf8(header, 257, 6);
    const prefix = ustarMagic.startsWith('ustar') ? readNullTerminatedUtf8(header, 345, 155) : '';
    const typeFlagChar = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const headerSize = parseTarSize(header, 124, 12);
    const entrySize = pendingPaxSize !== null ? pendingPaxSize : headerSize;

    if (offset + entrySize > tarBuffer.byteLength) {
      throw new Error('Truncated tar archive: entry exceeds archive bounds.');
    }

    const payload = tarBuffer.subarray(offset, offset + entrySize);
    const paddedBytes = Math.ceil(entrySize / 512) * 512;
    offset += paddedBytes;

    if (typeFlagChar === 'x') {
      const pax = parsePaxRecords(payload);
      if (pax.path) {
        pendingPaxPath = pax.path;
      }
      if (pax.size) {
        const parsedPaxSize = Number.parseInt(pax.size, 10);
        if (Number.isFinite(parsedPaxSize) && parsedPaxSize >= 0) {
          pendingPaxSize = parsedPaxSize;
        }
      }
      continue;
    }

    if (typeFlagChar === 'g') {
      continue;
    }

    if (typeFlagChar === 'L') {
      pendingGnuLongName = readNullTerminatedUtf8(payload, 0, payload.byteLength);
      continue;
    }

    const combinedName = pendingPaxPath || pendingGnuLongName || (prefix ? `${prefix}/${rawName}` : rawName);
    pendingPaxPath = null;
    pendingPaxSize = null;
    pendingGnuLongName = null;

    if (typeFlagChar !== '0' && typeFlagChar !== '5') {
      throw new Error(
        `Unsupported tar entry type "${typeFlagChar}" for "${combinedName}" (links/devices are disallowed).`,
      );
    }

    const safeRelPath = assertSafeArchiveRelativePath(combinedName);
    if (!safeRelPath) {
      continue;
    }

    const targetPath = path.resolve(resolvedBase, ...safeRelPath.split('/'));
    if (targetPath !== resolvedBase && !targetPath.startsWith(`${resolvedBase}${path.sep}`)) {
      throw new Error(`Path traversal blocked for "${combinedName}"`);
    }

    if (typeFlagChar === '5') {
      await fsp.mkdir(targetPath, { recursive: true });
    } else {
      await fsp.mkdir(path.dirname(targetPath), { recursive: true });
      await fsp.writeFile(targetPath, payload);
    }
  }
}

async function locateExtractedPackageRoot(extractDir: string): Promise<string> {
  const directPkgJson = path.join(extractDir, 'package.json');
  if (fs.existsSync(directPkgJson)) {
    return extractDir;
  }

  const entries = (await fsp.readdir(extractDir, { withFileTypes: true })).filter((entry) => entry.name !== '__MACOSX');
  if (entries.length === 1 && entries[0].isDirectory()) {
    const nested = path.join(extractDir, entries[0].name);
    if (fs.existsSync(path.join(nested, 'package.json'))) {
      return nested;
    }
  }

  throw new Error('Archive does not contain a valid root package.json (expected npm pack format).');
}

function deriveShortPluginName(packageName: string): string {
  const rawPrefixes = String(process.env.PLUGIN_PACKAGE_PREFIX || '@nocobase/plugin-,@nocobase/preset-');
  const prefixes = rawPrefixes
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const matched = prefixes.find((prefix) => packageName.startsWith(prefix));
  return matched ? packageName.slice(matched.length) : packageName;
}

function compareSemverStrings(verA: string, verB: string): number {
  const cleanA = verA
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const cleanB = verB
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(cleanA.length, cleanB.length, 3);
  for (let i = 0; i < len; i += 1) {
    const diff = (cleanA[i] || 0) - (cleanB[i] || 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return verA.localeCompare(verB);
}

export function sortStagedPackagesByDependencies(candidates: StagedPackageCandidate[]): StagedPackageCandidate[] {
  if (candidates.length <= 1) {
    return [...candidates];
  }

  const byIdentifier = new Map<string, StagedPackageCandidate>();
  for (const item of candidates) {
    byIdentifier.set(item.packageName, item);
    byIdentifier.set(item.derivedName, item);
  }

  // Adjacency: prereq.packageName -> Set<dependent.packageName>
  const dependents = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();

  for (const item of candidates) {
    dependents.set(item.packageName, new Set());
    inDegree.set(item.packageName, 0);
  }

  for (const item of candidates) {
    const seenPrereqs = new Set<string>();
    for (const depName of item.declaredDependencies) {
      const prereq = byIdentifier.get(depName);
      if (prereq && prereq.packageName !== item.packageName && !seenPrereqs.has(prereq.packageName)) {
        seenPrereqs.add(prereq.packageName);
        dependents.get(prereq.packageName)?.add(item.packageName);
        inDegree.set(item.packageName, (inDegree.get(item.packageName) || 0) + 1);
      }
    }
  }

  const byPkgName = new Map(candidates.map((c) => [c.packageName, c]));
  const ready: StagedPackageCandidate[] = candidates
    .filter((c) => (inDegree.get(c.packageName) || 0) === 0)
    .sort((a, b) => a.uploadIndex - b.uploadIndex);

  const ordered: StagedPackageCandidate[] = [];
  const visited = new Set<string>();

  while (ready.length > 0) {
    const current = ready.shift() as StagedPackageCandidate;
    if (visited.has(current.packageName)) {
      continue;
    }
    visited.add(current.packageName);
    ordered.push(current);

    for (const nextPkgName of dependents.get(current.packageName) || []) {
      const nextDeg = (inDegree.get(nextPkgName) || 0) - 1;
      inDegree.set(nextPkgName, nextDeg);
      if (nextDeg === 0) {
        const nextItem = byPkgName.get(nextPkgName);
        if (nextItem) {
          ready.push(nextItem);
          ready.sort((a, b) => a.uploadIndex - b.uploadIndex);
        }
      }
    }
  }

  // Cycle fallback: append any remaining unvisited packages in original upload order
  if (ordered.length < candidates.length) {
    const remaining = candidates
      .filter((c) => !visited.has(c.packageName))
      .sort((a, b) => a.uploadIndex - b.uploadIndex);
    ordered.push(...remaining);
  }

  return ordered;
}

async function inspectAndStageArchive(
  source: { tgzBuffer?: Buffer; tgzPath?: string },
  extractDir: string,
  fileName: string,
  uploadIndex: number,
  expectedName?: string,
): Promise<StagedPackageCandidate> {
  let compressedBuffer = source.tgzBuffer;
  if (!compressedBuffer && source.tgzPath) {
    const stat = await fsp.stat(source.tgzPath);
    if (stat.size > MAX_COMPRESSED_BYTES) {
      throw new Error(`Compressed package exceeds maximum allowed size (${MAX_COMPRESSED_BYTES} bytes).`);
    }
    compressedBuffer = await fsp.readFile(source.tgzPath);
  }
  if (!compressedBuffer || compressedBuffer.byteLength === 0) {
    throw new Error('A valid .tgz plugin archive file is required.');
  }

  await extractTgzBufferToDir(compressedBuffer, extractDir);
  const contentRoot = await locateExtractedPackageRoot(extractDir);

  const pkgJsonRaw = await fsp.readFile(path.join(contentRoot, 'package.json'), 'utf8');
  const pkgJsonUnknown: unknown = JSON.parse(pkgJsonRaw);
  if (!isRecord(pkgJsonUnknown)) {
    throw new Error('Invalid package.json content.');
  }

  const packageName = typeof pkgJsonUnknown.name === 'string' ? pkgJsonUnknown.name.trim() : '';
  const deployedVersion = typeof pkgJsonUnknown.version === 'string' ? pkgJsonUnknown.version.trim() : '';
  const mainFile =
    typeof pkgJsonUnknown.main === 'string' && pkgJsonUnknown.main.trim()
      ? pkgJsonUnknown.main.trim()
      : 'dist/server/index.js';

  if (!packageName || !VALID_PACKAGE_NAME_RE.test(packageName) || packageName.includes('..')) {
    throw new Error(`Invalid plugin package name "${packageName}".`);
  }
  if (!deployedVersion) {
    throw new Error(`Plugin "${packageName}" is missing a valid version in package.json.`);
  }
  if (!fs.existsSync(path.join(contentRoot, mainFile))) {
    throw new Error(`Built entry "${mainFile}" was not found inside "${fileName}". Build the plugin before packing.`);
  }

  const derivedName = deriveShortPluginName(packageName);
  if (expectedName && expectedName !== packageName && expectedName !== derivedName) {
    throw new Error(`Uploaded package "${packageName}" does not match target plugin "${expectedName}".`);
  }

  const depsObj = isRecord(pkgJsonUnknown.dependencies) ? pkgJsonUnknown.dependencies : {};
  const peerDepsObj = isRecord(pkgJsonUnknown.peerDependencies) ? pkgJsonUnknown.peerDependencies : {};
  const declaredDependencies = [...new Set([...Object.keys(depsObj), ...Object.keys(peerDepsObj)])];

  return {
    uploadIndex,
    fileName,
    contentRoot,
    packageName,
    derivedName,
    deployedVersion,
    declaredDependencies,
  };
}

async function deployStagedCandidate(params: {
  app: Application;
  nodeRegistry?: RedisNodeRegistry | null;
  candidate: StagedPackageCandidate;
  autoReload: boolean;
  reloadMode: HotReloadMode;
}): Promise<DeployPackageSummary> {
  const { app, nodeRegistry, candidate, autoReload, reloadMode } = params;
  const { contentRoot, packageName, derivedName, deployedVersion } = candidate;

  const repo = app.db.getRepository('applicationPlugins');
  const existingRecord = await repo.findOne({
    filter: {
      $or: [{ packageName }, { name: derivedName }],
    },
  });

  const pluginName = existingRecord ? String(existingRecord.get('name')) : derivedName;
  const previousVersion = existingRecord ? String(existingRecord.get('version') || '') : null;
  const isEnabled = existingRecord ? Boolean(existingRecord.get('enabled')) : false;

  const storageRoot = resolvePluginStoragePath();
  const targetStorageDir = path.resolve(storageRoot, packageName);
  const resolvedStorageBase = path.resolve(storageRoot);
  if (!targetStorageDir.startsWith(`${resolvedStorageBase}${path.sep}`)) {
    throw new Error('Resolved storage directory escaped plugin storage root.');
  }

  await fsp.mkdir(path.dirname(targetStorageDir), { recursive: true });
  const backupDir = `${targetStorageDir}.bak-${randomUUID()}`;
  const hadPreviousDir = fs.existsSync(targetStorageDir);

  if (hadPreviousDir) {
    await fsp.rename(targetStorageDir, backupDir);
  }

  try {
    await fsp.cp(contentRoot, targetStorageDir, { recursive: true });
    await ensureNodeModulesSymlinkToStorage(packageName, targetStorageDir);
    if (hadPreviousDir && fs.existsSync(backupDir)) {
      await fsp.rm(backupDir, { recursive: true, force: true });
    }
  } catch (swapErr: unknown) {
    await fsp.rm(targetStorageDir, { recursive: true, force: true }).catch(() => {});
    if (hadPreviousDir && fs.existsSync(backupDir)) {
      await fsp.rename(backupDir, targetStorageDir).catch(() => {});
    }
    throw swapErr;
  }

  if (!existingRecord) {
    await repo.create({
      values: {
        name: pluginName,
        packageName,
        version: deployedVersion,
        enabled: false,
        installed: false,
        builtIn: false,
      },
    });

    const stageSync = await orchestratePluginStageSymlink({
      app,
      nodeRegistry,
      name: pluginName,
      packageName,
    });
    const restartRequired = !stageSync.allPeersLinked || stageSync.multiNodeUnverified;

    return {
      success: true,
      name: pluginName,
      packageName,
      previousVersion: null,
      deployedVersion,
      packageDir: targetStorageDir,
      isNewPlugin: true,
      nodes: stageSync.nodes,
      restartRequired,
      message: restartRequired
        ? `Staged new plugin "${packageName}@${deployedVersion}" locally, but one or more cluster nodes could not link shared storage/plugins — sync storage and run Rolling Restart before enabling.`
        : `Staged new plugin "${packageName}@${deployedVersion}" with symlink ready. Enable it via Plugin Manager without restarting the container.`,
    };
  }

  if (!isEnabled || !autoReload) {
    await repo.update({
      filter: { name: pluginName },
      values: { version: deployedVersion },
    });
    return {
      success: true,
      name: pluginName,
      packageName,
      previousVersion,
      deployedVersion,
      packageDir: targetStorageDir,
      isNewPlugin: false,
      restartRequired: isEnabled,
      message: isEnabled
        ? `Unpacked "${packageName}@${deployedVersion}". Run Hot-Reload or Rolling Restart to activate.`
        : `Updated disabled plugin "${packageName}" to v${deployedVersion}.`,
    };
  }

  const reloadResult = await orchestratePluginHotReload({
    app,
    nodeRegistry,
    name: pluginName,
    packageName,
    dbVersion: previousVersion || undefined,
    mode: reloadMode,
    scope: 'cluster',
  });

  if (!reloadResult.success && reloadResult.restartRequired) {
    await repo
      .update({
        filter: { name: pluginName },
        values: { version: deployedVersion },
      })
      .catch(() => {});
  }

  return {
    success: reloadResult.success,
    name: pluginName,
    packageName,
    previousVersion,
    deployedVersion,
    packageDir: targetStorageDir,
    isNewPlugin: false,
    reloadResult,
    restartRequired: reloadResult.restartRequired,
    message: reloadResult.success
      ? `Deployed "${packageName}@${deployedVersion}" and completed ${reloadResult.resolvedTier} hot-reload.`
      : reloadResult.fallbackReason ||
        `Unpacked "${packageName}@${deployedVersion}"; Rolling Restart is required to apply server/schema changes.`,
  };
}

export async function deployPluginTarball(params: {
  app: Application;
  nodeRegistry?: RedisNodeRegistry | null;
  tgzBuffer?: Buffer;
  tgzPath?: string;
  fileName?: string;
  expectedName?: string;
  autoReload?: boolean;
  reloadMode?: HotReloadMode;
}): Promise<DeployPackageSummary> {
  const {
    app,
    nodeRegistry,
    tgzBuffer,
    tgzPath,
    fileName = 'package.tgz',
    expectedName,
    autoReload = true,
    reloadMode = 'auto',
  } = params;

  const tempExtractDir = path.join(os.tmpdir(), `nocobase-hot-deploy-${randomUUID()}`);
  try {
    const candidate = await inspectAndStageArchive({ tgzBuffer, tgzPath }, tempExtractDir, fileName, 0, expectedName);
    return await deployStagedCandidate({
      app,
      nodeRegistry,
      candidate,
      autoReload,
      reloadMode,
    });
  } finally {
    await fsp.rm(tempExtractDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function deployPluginTarballBatch(params: {
  app: Application;
  nodeRegistry?: RedisNodeRegistry | null;
  archives: BatchTarballInput[];
  autoReload?: boolean;
  reloadMode?: HotReloadMode;
  continueOnError?: boolean;
}): Promise<BatchDeploySummary> {
  const { app, nodeRegistry, archives, autoReload = true, reloadMode = 'auto', continueOnError = true } = params;

  const batchTempDir = path.join(os.tmpdir(), `nocobase-batch-deploy-${randomUUID()}`);
  const results: BatchDeployItemResult[] = [];
  const stagedByPkg = new Map<string, StagedPackageCandidate>();
  let abortedEarly = false;

  try {
    await fsp.mkdir(batchTempDir, { recursive: true });

    // Phase 1: Pre-inspect all archives, isolating bad tarballs and deduplicating same-package uploads
    for (let idx = 0; idx < archives.length; idx += 1) {
      const archive = archives[idx];
      if (abortedEarly) {
        results.push({
          fileName: archive.fileName,
          status: 'skipped',
          restartRequired: false,
          durationMs: 0,
          message: 'Skipped because a previous package failed and continueOnError is false.',
        });
        continue;
      }

      const itemStart = Date.now();
      const slotDir = path.join(batchTempDir, `slot-${idx}`);
      try {
        const staged = await inspectAndStageArchive(archive, slotDir, archive.fileName, idx);
        const existing = stagedByPkg.get(staged.packageName);
        if (existing) {
          if (compareSemverStrings(staged.deployedVersion, existing.deployedVersion) >= 0) {
            results.push({
              fileName: existing.fileName,
              name: existing.derivedName,
              packageName: existing.packageName,
              deployedVersion: existing.deployedVersion,
              status: 'skipped',
              restartRequired: false,
              durationMs: Date.now() - itemStart,
              message: `Skipped duplicate archive (${existing.packageName}@${existing.deployedVersion}); superseded by ${staged.deployedVersion} in the same batch.`,
            });
            stagedByPkg.set(staged.packageName, staged);
          } else {
            results.push({
              fileName: staged.fileName,
              name: staged.derivedName,
              packageName: staged.packageName,
              deployedVersion: staged.deployedVersion,
              status: 'skipped',
              restartRequired: false,
              durationMs: Date.now() - itemStart,
              message: `Skipped older duplicate archive (${staged.packageName}@${staged.deployedVersion}); ${existing.deployedVersion} is already queued in the batch.`,
            });
          }
        } else {
          stagedByPkg.set(staged.packageName, staged);
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        app.logger.warn(`[ClusterManager] Batch pre-check failed for "${archive.fileName}": ${errMsg}`);
        results.push({
          fileName: archive.fileName,
          status: 'failed',
          restartRequired: false,
          durationMs: Date.now() - itemStart,
          error: errMsg,
          message: `Failed archive validation: ${errMsg}`,
        });
        if (!continueOnError) {
          abortedEarly = true;
        }
      }
    }

    // Phase 2: Dependency-aware topological ordering across valid staged packages
    const orderedCandidates = sortStagedPackagesByDependencies([...stagedByPkg.values()]);
    const executionOrder = orderedCandidates.map((c) => `${c.packageName}@${c.deployedVersion}`);

    // Phase 3: Sequential atomic deployment + per-plugin hot-reload
    for (const candidate of orderedCandidates) {
      if (abortedEarly) {
        results.push({
          fileName: candidate.fileName,
          name: candidate.derivedName,
          packageName: candidate.packageName,
          deployedVersion: candidate.deployedVersion,
          status: 'skipped',
          restartRequired: false,
          durationMs: 0,
          message: 'Skipped because an earlier package failed and continueOnError is false.',
        });
        continue;
      }

      const startedAt = Date.now();
      try {
        const deployed = await deployStagedCandidate({
          app,
          nodeRegistry,
          candidate,
          autoReload,
          reloadMode,
        });

        const hasFailedNode = Boolean(deployed.reloadResult?.nodes?.some((n) => n.status === 'failed'));

        if (deployed.isNewPlugin) {
          results.push({
            fileName: candidate.fileName,
            name: deployed.name,
            packageName: deployed.packageName,
            previousVersion: null,
            deployedVersion: deployed.deployedVersion,
            status: 'staged_new',
            restartRequired: Boolean(deployed.restartRequired),
            durationMs: Date.now() - startedAt,
            message: deployed.message,
            nodes: deployed.nodes,
          });
        } else if (deployed.success) {
          results.push({
            fileName: candidate.fileName,
            name: deployed.name,
            packageName: deployed.packageName,
            previousVersion: deployed.previousVersion,
            deployedVersion: deployed.deployedVersion,
            status: 'deployed',
            resolvedTier: deployed.reloadResult?.resolvedTier,
            restartRequired: Boolean(deployed.restartRequired),
            durationMs: Date.now() - startedAt,
            message: deployed.message,
            nodes: deployed.reloadResult?.nodes,
          });
        } else if (!hasFailedNode && deployed.restartRequired) {
          // Package unpacked cleanly to storage/plugins, but requires Rolling Restart (Tier 3 or schema change)
          results.push({
            fileName: candidate.fileName,
            name: deployed.name,
            packageName: deployed.packageName,
            previousVersion: deployed.previousVersion,
            deployedVersion: deployed.deployedVersion,
            status: 'restart_required',
            resolvedTier: deployed.reloadResult?.resolvedTier ?? 'rolling-restart',
            restartRequired: true,
            durationMs: Date.now() - startedAt,
            message: deployed.message,
            nodes: deployed.reloadResult?.nodes,
          });
        } else {
          results.push({
            fileName: candidate.fileName,
            name: deployed.name,
            packageName: deployed.packageName,
            previousVersion: deployed.previousVersion,
            deployedVersion: deployed.deployedVersion,
            status: 'failed',
            resolvedTier: deployed.reloadResult?.resolvedTier,
            restartRequired: Boolean(deployed.restartRequired),
            durationMs: Date.now() - startedAt,
            error: deployed.message,
            message: deployed.message,
            nodes: deployed.reloadResult?.nodes,
          });
          if (!continueOnError) {
            abortedEarly = true;
          }
        }
      } catch (deployErr: unknown) {
        const errMsg = deployErr instanceof Error ? deployErr.message : String(deployErr);
        app.logger.error(
          `[ClusterManager] Batch deploy failed for "${candidate.packageName}" (${candidate.fileName}): ${errMsg}`,
        );
        results.push({
          fileName: candidate.fileName,
          name: candidate.derivedName,
          packageName: candidate.packageName,
          deployedVersion: candidate.deployedVersion,
          status: 'failed',
          restartRequired: false,
          durationMs: Date.now() - startedAt,
          error: errMsg,
          message: `Deployment failed: ${errMsg}`,
        });
        if (!continueOnError) {
          abortedEarly = true;
        }
      }
    }

    const deployedCount = results.filter((r) => r.status === 'deployed' || r.status === 'staged_new').length;
    const restartRequiredCount = results.filter((r) => r.status === 'restart_required').length;
    const failedCount = results.filter((r) => r.status === 'failed').length;
    const skippedCount = results.filter((r) => r.status === 'skipped').length;
    const restartRequired = results.some((r) => r.restartRequired);
    const success = failedCount === 0 && archives.length > 0;
    const partialSuccess = failedCount > 0 && (deployedCount > 0 || restartRequiredCount > 0);

    const summaryParts = [`Processed ${archives.length} archive(s)`, `${deployedCount} hot-deployed`];
    if (restartRequiredCount > 0) {
      summaryParts.push(`${restartRequiredCount} unpacked (Rolling Restart needed)`);
    }
    if (failedCount > 0) {
      summaryParts.push(`${failedCount} failed`);
    }
    if (skippedCount > 0) {
      summaryParts.push(`${skippedCount} skipped`);
    }

    return {
      success,
      partialSuccess,
      total: archives.length,
      deployedCount,
      restartRequiredCount,
      failedCount,
      skippedCount,
      restartRequired,
      executionOrder,
      items: results,
      message: `${summaryParts.join(', ')}.`,
    };
  } finally {
    await fsp.rm(batchTempDir, { recursive: true, force: true }).catch(() => {});
  }
}
