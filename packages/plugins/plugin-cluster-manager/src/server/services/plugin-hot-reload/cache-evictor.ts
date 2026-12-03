// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { isRecord } from './types';

interface PackageUrlsLike {
  items: Record<string, string | undefined>;
  clear?: () => void;
}

function hasPackageUrlsExport(exportsVal: unknown): exportsVal is { PackageUrls: PackageUrlsLike } {
  if (!isRecord(exportsVal)) {
    return false;
  }
  const candidate = exportsVal.PackageUrls;
  if (typeof candidate !== 'function' && !isRecord(candidate)) {
    return false;
  }
  const items = (candidate as unknown as Record<string, unknown>).items;
  return isRecord(items);
}

export function locateCorePackageUrls(): PackageUrlsLike | null {
  for (const mod of Object.values(require.cache)) {
    if (mod && hasPackageUrlsExport(mod.exports)) {
      return mod.exports.PackageUrls;
    }
  }

  try {
    const serverEntry = require.resolve('@nocobase/server');
    const serverDir = path.dirname(serverEntry);
    const resourceModulePath = path.join(serverDir, 'plugin-manager', 'options', 'resource');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const loaded: unknown = require(resourceModulePath);
    if (hasPackageUrlsExport(loaded)) {
      return loaded.PackageUrls;
    }
  } catch {
    // PackageUrls may not be resolvable in isolated unit test environments without @nocobase/server
  }

  return null;
}

export function evictPackageUrlsCache(packageName: string, targetUrls?: PackageUrlsLike | null): number {
  const packageUrls = targetUrls !== undefined ? targetUrls : locateCorePackageUrls();
  if (!packageUrls || !isRecord(packageUrls.items)) {
    return 0;
  }

  let removed = 0;
  const keys = [`client:${packageName}`, `client-v2:${packageName}`];
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(packageUrls.items, key)) {
      delete packageUrls.items[key];
      removed += 1;
    }
  }
  return removed;
}

export async function touchClientBundlesForHashBust(packageDir: string): Promise<void> {
  const candidates = [
    path.join(packageDir, 'dist', 'client', 'index.js'),
    path.join(packageDir, 'dist', 'client-v2', 'index.js'),
  ];
  const now = new Date();
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        await fsp.utimes(filePath, now, now);
      }
    } catch {
      // Read-only filesystems may reject utimes; version/stat fallback in PackageUrls still applies
    }
  }
}

function normalizeCachePath(targetPath: string): string {
  const resolved = path.resolve(targetPath).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isStrictlyInsideDir(normalizedCandidate: string, normalizedRootDir: string): boolean {
  if (!normalizedRootDir) {
    return false;
  }
  if (normalizedCandidate === normalizedRootDir) {
    return true;
  }
  return normalizedCandidate.startsWith(`${normalizedRootDir}${path.sep}`);
}

export async function collectPluginRootPaths(packageDir: string, packageName: string): Promise<string[]> {
  const rawDirs = new Set<string>();
  if (packageDir) {
    rawDirs.add(path.resolve(packageDir));
  }

  const nodeModulesPath = String(process.env.NODE_MODULES_PATH || '').trim();
  if (nodeModulesPath && packageName) {
    rawDirs.add(path.resolve(nodeModulesPath, packageName));
  }

  const expanded = new Set<string>();
  for (const candidate of rawDirs) {
    expanded.add(normalizeCachePath(candidate));
    try {
      if (fs.existsSync(candidate)) {
        const real = await fsp.realpath(candidate);
        expanded.add(normalizeCachePath(real));
      }
    } catch {
      // Broken symlink or inaccessible path is ignored
    }
  }

  return [...expanded];
}

export async function evictPluginPackageJsonCache(
  packageDir: string,
  packageName: string,
  cacheStore: Record<string, NodeModule | undefined> = require.cache,
): Promise<number> {
  const roots = await collectPluginRootPaths(packageDir, packageName);
  const pkgJsonTargets = new Set(roots.map((root) => normalizeCachePath(path.join(root, 'package.json'))));
  let evicted = 0;

  for (const key of Object.keys(cacheStore)) {
    if (pkgJsonTargets.has(normalizeCachePath(key))) {
      delete cacheStore[key];
      evicted += 1;
    }
  }
  return evicted;
}

export async function evictPluginRequireCache(
  packageDir: string,
  packageName: string,
  cacheStore: Record<string, NodeModule | undefined> = require.cache,
): Promise<number> {
  const roots = await collectPluginRootPaths(packageDir, packageName);
  if (roots.length === 0) {
    return 0;
  }

  let evicted = 0;
  for (const key of Object.keys(cacheStore)) {
    const normalizedKey = normalizeCachePath(key);
    if (roots.some((root) => isStrictlyInsideDir(normalizedKey, root))) {
      const cachedModule = cacheStore[key];
      if (cachedModule?.parent && Array.isArray(cachedModule.parent.children)) {
        const idx = cachedModule.parent.children.indexOf(cachedModule);
        if (idx !== -1) {
          cachedModule.parent.children.splice(idx, 1);
        }
      }
      delete cacheStore[key];
      evicted += 1;
    }
  }

  return evicted;
}

export function evictPluginManagerStaticCaches(pmCtor: unknown, name: string, packageName: string): void {
  if (typeof pmCtor !== 'function' && !isRecord(pmCtor)) {
    return;
  }
  const ctorRecord = pmCtor as unknown as Record<string, unknown>;

  const compatibleCache = ctorRecord.compatibleCache;
  if (compatibleCache instanceof Map) {
    compatibleCache.delete(name);
    compatibleCache.delete(packageName);
  }

  const parsedNames = ctorRecord.parsedNames;
  if (isRecord(parsedNames)) {
    delete parsedNames[name];
    delete parsedNames[packageName];
  }
}
