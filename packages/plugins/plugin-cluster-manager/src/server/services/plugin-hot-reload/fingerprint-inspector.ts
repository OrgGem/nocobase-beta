// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { createStoragePluginSymLink } from '@nocobase/utils/plugin-symlink';
import {
  isHotReloadablePlugin,
  isRecord,
  type PendingChangeKind,
  type PluginFingerprintSet,
  type PluginReloadInspection,
  type PluginRuntimeSnapshot,
  type ReloadTier,
} from './types';

export const PROTECTED_HOT_RELOAD_PLUGINS = new Set([
  'nocobase',
  '@nocobase/preset-nocobase',
  'plugin-cluster-manager',
  'cluster-manager',
  'plugin-startup-guardian',
  'startup-guardian',
]);

export const VERIFIED_PURE_CLIENT_PLUGINS = new Set([
  'plugin-advance-charts',
  'plugin-advance-settings',
  'plugin-ai-chat-file-preview',
  'plugin-block-json',
  'plugin-block-timeline',
  'plugin-field-fast-render',
  'plugin-field-selection-filter',
  'plugin-field-style-format',
  'plugin-header-style-format',
  'plugin-visualization-templates',
]);

function resolveStoragePluginsRoot(): string {
  if (process.env.PLUGIN_STORAGE_PATH) {
    const raw = process.env.PLUGIN_STORAGE_PATH;
    return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
  }
  const storageBase = process.env.STORAGE_PATH || path.resolve(process.cwd(), 'storage');
  return path.join(storageBase, 'plugins');
}

// Replaces stale symlinks AND image-baked real directories under NODE_MODULES_PATH/<packageName> so both server
// resolution and PackageUrls (/static/plugins/...) read the unpacked storage/plugins/<packageName> directory.
export async function ensureNodeModulesSymlinkToStorage(
  packageName: string,
  storagePackageDir?: string,
): Promise<boolean> {
  if (!packageName) {
    return false;
  }
  const targetStorageDir = storagePackageDir
    ? path.resolve(storagePackageDir)
    : path.resolve(resolveStoragePluginsRoot(), packageName);
  if (!fs.existsSync(path.join(targetStorageDir, 'package.json'))) {
    return false;
  }

  const nodeModulesPath = String(process.env.NODE_MODULES_PATH || '').trim();
  if (nodeModulesPath) {
    const resolvedNodeModules = path.resolve(nodeModulesPath);
    const linkPath = path.resolve(resolvedNodeModules, packageName);
    if (linkPath === resolvedNodeModules || !linkPath.startsWith(`${resolvedNodeModules}${path.sep}`)) {
      throw new Error(`Unsafe node_modules link path for "${packageName}".`);
    }

    const expectedTarget = await fsp.realpath(targetStorageDir);
    const stat = await fsp.lstat(linkPath).catch(() => null);
    if (stat) {
      const currentTarget = await fsp.realpath(linkPath).catch(() => '');
      if (currentTarget !== expectedTarget) {
        await fsp.rm(linkPath, { recursive: true, force: true });
        await fsp.mkdir(path.dirname(linkPath), { recursive: true });
        await fsp.symlink(expectedTarget, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      }
    } else {
      await fsp.mkdir(path.dirname(linkPath), { recursive: true });
      await fsp.symlink(expectedTarget, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    }
  }

  await createStoragePluginSymLink(packageName);
  return true;
}

export async function resolveInstalledPluginDir(packageName: string, pluginName?: string): Promise<string | null> {
  const candidates: string[] = [];
  const nodeModulesPath = String(process.env.NODE_MODULES_PATH || '').trim();
  const storageRoot = resolveStoragePluginsRoot();

  if (packageName) {
    candidates.push(path.resolve(storageRoot, packageName));
    if (nodeModulesPath) {
      candidates.push(path.resolve(nodeModulesPath, packageName));
    }
    candidates.push(path.resolve(process.cwd(), 'packages', 'plugins', packageName));
    candidates.push(path.resolve(process.cwd(), 'packages', 'pro-plugins', packageName));
  }

  if (pluginName && pluginName !== packageName) {
    candidates.push(path.resolve(storageRoot, pluginName));
    if (nodeModulesPath) {
      candidates.push(path.resolve(nodeModulesPath, pluginName));
    }
    candidates.push(path.resolve(process.cwd(), 'packages', 'plugins', pluginName));
  }

  for (const candidate of candidates) {
    try {
      const pkgJsonPath = path.join(candidate, 'package.json');
      if (fs.existsSync(pkgJsonPath)) {
        return await fsp.realpath(candidate);
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}

function shouldIgnoreWalkEntry(relativePosixPath: string, entryName: string): boolean {
  if (entryName === '.gitkeep' || entryName === '.DS_Store') {
    return true;
  }
  if (entryName.endsWith('.d.ts') || entryName.endsWith('.map')) {
    return true;
  }
  if (relativePosixPath.includes('__tests__/') || /\.(test|spec)\.[jt]sx?$/.test(entryName)) {
    return true;
  }
  return false;
}

async function listSortedFiles(rootDir: string, filterSubtree?: (relPosix: string) => boolean): Promise<string[]> {
  if (!fs.existsSync(rootDir)) {
    return [];
  }

  const results: string[] = [];
  const walk = async (currentDir: string): Promise<void> => {
    const entries = await fsp.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = path.relative(rootDir, fullPath).split(path.sep).join('/');
      if (shouldIgnoreWalkEntry(relPosix, entry.name)) {
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') {
          continue;
        }
        await walk(fullPath);
      } else if (entry.isFile()) {
        if (!filterSubtree || filterSubtree(relPosix)) {
          results.push(relPosix);
        }
      }
    }
  };

  await walk(rootDir);
  results.sort();
  return results;
}

async function hashFileGroup(rootDir: string, relativePaths: string[]): Promise<string> {
  const hash = createHash('sha256');
  for (const relPath of relativePaths) {
    const fullPath = path.join(rootDir, ...relPath.split('/'));
    const content = await fsp.readFile(fullPath);
    hash.update(`file:${relPath}:${content.byteLength}\n`);
    hash.update(content);
    hash.update('\n');
  }
  return hash.digest('hex');
}

export async function readPackageVersionFromDisk(packageDir: string): Promise<string> {
  try {
    const raw = await fsp.readFile(path.join(packageDir, 'package.json'), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed) && typeof parsed.version === 'string') {
      return parsed.version;
    }
  } catch {
    // Ignore malformed or missing package.json
  }
  return '';
}

export async function computePluginFingerprints(packageDir: string): Promise<PluginFingerprintSet> {
  const version = await readPackageVersionFromDisk(packageDir);

  const distServerDir = path.join(packageDir, 'dist', 'server');
  const srcServerDir = path.join(packageDir, 'src', 'server');
  const activeServerDir = fs.existsSync(distServerDir) ? distServerDir : srcServerDir;

  const isSchemaPath = (relPosix: string): boolean =>
    relPosix.startsWith('collections/') || relPosix.startsWith('migrations/');

  const schemaFiles = await listSortedFiles(activeServerDir, isSchemaPath);
  const serverCodeFiles = await listSortedFiles(activeServerDir, (relPosix) => !isSchemaPath(relPosix));

  const schemaHash = await hashFileGroup(activeServerDir, schemaFiles);
  const serverHash = await hashFileGroup(activeServerDir, serverCodeFiles);

  const clientDir = path.join(packageDir, 'dist', 'client');
  const clientV2Dir = path.join(packageDir, 'dist', 'client-v2');
  const localeDir = fs.existsSync(path.join(packageDir, 'dist', 'locale'))
    ? path.join(packageDir, 'dist', 'locale')
    : path.join(packageDir, 'src', 'locale');
  const [clientFiles, clientV2Files, localeFiles] = await Promise.all([
    listSortedFiles(clientDir),
    listSortedFiles(clientV2Dir),
    listSortedFiles(localeDir),
  ]);
  const [clientV1Hash, clientV2Hash, localeHash] = await Promise.all([
    hashFileGroup(clientDir, clientFiles),
    hashFileGroup(clientV2Dir, clientV2Files),
    hashFileGroup(localeDir, localeFiles),
  ]);

  return {
    version,
    schemaHash,
    serverHash,
    clientHash: createHash('sha256').update(`${clientV1Hash}:${clientV2Hash}:${localeHash}`).digest('hex'),
    packageDir,
  };
}

export function diffFingerprints(
  baseline: PluginFingerprintSet | undefined,
  current: PluginFingerprintSet,
): PendingChangeKind {
  if (!baseline) {
    return 'none';
  }
  if (baseline.schemaHash !== current.schemaHash) {
    return 'schema-changed';
  }
  if (baseline.serverHash !== current.serverHash) {
    return 'server-and-client';
  }
  if (baseline.clientHash !== current.clientHash || baseline.version !== current.version) {
    return 'client-only';
  }
  return 'none';
}

export class PluginSnapshotStore {
  private readonly snapshots = new Map<string, PluginRuntimeSnapshot>();

  public get(packageName: string): PluginRuntimeSnapshot | undefined {
    return this.snapshots.get(packageName);
  }

  public set(snapshot: PluginRuntimeSnapshot): void {
    this.snapshots.set(snapshot.packageName, snapshot);
  }

  public async captureAllEnabled(app: unknown): Promise<void> {
    if (!isRecord(app) || !isRecord(app.pm) || typeof app.pm.getPlugins !== 'function') {
      return;
    }
    const pluginMap = app.pm.getPlugins() as Map<unknown, unknown>;
    for (const instance of pluginMap.values()) {
      if (!isRecord(instance) || !instance.enabled) {
        continue;
      }
      const options = isRecord(instance.options) ? instance.options : {};
      const name = typeof instance.name === 'string' ? instance.name : String(options.name || '');
      const packageName = typeof options.packageName === 'string' ? options.packageName : name;
      if (!packageName) {
        continue;
      }
      const pkgDir = await resolveInstalledPluginDir(packageName, name);
      if (!pkgDir) {
        continue;
      }
      const fingerprint = await computePluginFingerprints(pkgDir);
      this.set({
        name,
        packageName,
        loadedAt: new Date().toISOString(),
        fingerprint,
      });
    }
  }

  public async inspectPlugin(params: {
    name: string;
    packageName: string;
    dbVersion?: string;
    loadedInstance: unknown;
  }): Promise<PluginReloadInspection> {
    const { name, packageName, dbVersion, loadedInstance } = params;
    const isProtected = PROTECTED_HOT_RELOAD_PLUGINS.has(name) || PROTECTED_HOT_RELOAD_PLUGINS.has(packageName);
    const pureClientPlugin = VERIFIED_PURE_CLIENT_PLUGINS.has(name) || VERIFIED_PURE_CLIENT_PLUGINS.has(packageName);
    const contractSupported = isHotReloadablePlugin(loadedInstance);

    const instanceOptions = isRecord(loadedInstance) && isRecord(loadedInstance.options) ? loadedInstance.options : {};
    const runtimeVersion = typeof instanceOptions.version === 'string' ? instanceOptions.version : dbVersion || '';

    const pkgDir = await resolveInstalledPluginDir(packageName, name);
    if (!pkgDir) {
      return {
        name,
        packageName,
        loadedVersion: runtimeVersion,
        diskVersion: runtimeVersion,
        reloadTier: 'rolling-restart',
        pendingChanges: 'none',
        hotReloadContractSupported: contractSupported,
        pureClientPlugin,
        protected: isProtected,
        blockedReason: 'Package directory was not found on disk.',
      };
    }

    const diskFingerprint = await computePluginFingerprints(pkgDir);
    let baseline = this.get(packageName);
    if (!baseline && loadedInstance) {
      baseline = {
        name,
        packageName,
        loadedAt: new Date().toISOString(),
        fingerprint: {
          ...diskFingerprint,
          version: runtimeVersion || diskFingerprint.version,
        },
      };
      this.set(baseline);
    }

    const loadedVersion = baseline?.fingerprint.version || runtimeVersion || diskFingerprint.version;
    const pendingChanges = diffFingerprints(baseline?.fingerprint, diskFingerprint);

    if (isProtected) {
      return {
        name,
        packageName,
        loadedVersion,
        diskVersion: diskFingerprint.version || loadedVersion,
        reloadTier: 'rolling-restart',
        pendingChanges,
        hotReloadContractSupported: false,
        pureClientPlugin: false,
        protected: true,
        blockedReason: 'Protected core/cluster plugin requires a coordinated Rolling Restart.',
      };
    }

    if (pendingChanges === 'schema-changed') {
      return {
        name,
        packageName,
        loadedVersion,
        diskVersion: diskFingerprint.version || loadedVersion,
        reloadTier: 'rolling-restart',
        pendingChanges,
        hotReloadContractSupported: contractSupported,
        pureClientPlugin,
        protected: false,
        blockedReason: 'Collection schema or migration changes detected on disk. Run upgrade and Rolling Restart.',
      };
    }

    let reloadTier: ReloadTier = 'rolling-restart';
    if (pureClientPlugin) {
      reloadTier = 'client-only';
    } else if (contractSupported) {
      reloadTier = 'server-hot-swap';
    } else if (pendingChanges === 'client-only') {
      reloadTier = 'client-only';
    }

    return {
      name,
      packageName,
      loadedVersion,
      diskVersion: diskFingerprint.version || loadedVersion,
      reloadTier,
      pendingChanges,
      hotReloadContractSupported: contractSupported,
      pureClientPlugin,
      protected: false,
      blockedReason:
        reloadTier === 'rolling-restart'
          ? 'Server plugin holds stateful hooks/middlewares without HotReloadablePlugin contract; use Rolling Restart for server changes or Client-Only mode for UI updates.'
          : undefined,
    };
  }
}

export const globalPluginSnapshotStore = new PluginSnapshotStore();
