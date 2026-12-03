// SPDX-License-Identifier: Apache-2.0

import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Registry } from '@nocobase/utils';
import type { Application, Plugin } from '@nocobase/server';
import {
  computePluginFingerprints,
  deployPluginTarball,
  deployPluginTarballBatch,
  diffFingerprints,
  evictPackageUrlsCache,
  evictPluginRequireCache,
  executeLocalHotReload,
  extractTgzBufferToDir,
  HOT_RELOAD_ACK_PREFIX,
  HOT_RELOAD_PUBSUB_CHANNEL,
  installHotReloadListenerTracking,
  orchestratePluginHotReload,
  PluginSnapshotStore,
  sortStagedPackagesByDependencies,
} from '../services/plugin-hot-reload';

interface TarEntryInput {
  name: string;
  content?: string | Buffer;
  typeFlag?: string;
}

function buildTarHeader(name: string, size: number, typeFlag = '0'): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Math.min(Buffer.byteLength(name), 100), 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write(
    `${Math.floor(Date.now() / 1000)
      .toString(8)
      .padStart(11, '0')}\0`,
    136,
    12,
    'ascii',
  );
  header.write('        ', 148, 8, 'ascii');
  header.write(typeFlag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');

  let checksum = 0;
  for (let i = 0; i < 512; i += 1) {
    checksum += header[i];
  }
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function createTgzArchive(entries: TarEntryInput[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const payload =
      entry.content === undefined
        ? Buffer.alloc(0)
        : typeof entry.content === 'string'
          ? Buffer.from(entry.content, 'utf8')
          : entry.content;
    const header = buildTarHeader(entry.name, payload.byteLength, entry.typeFlag || '0');
    blocks.push(header);
    if (payload.byteLength > 0) {
      blocks.push(payload);
      const remainder = payload.byteLength % 512;
      if (remainder !== 0) {
        blocks.push(Buffer.alloc(512 - remainder, 0));
      }
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}

describe('plugin-hot-reload services', () => {
  let tempRoot = '';
  const prevStoragePath = process.env.PLUGIN_STORAGE_PATH;
  const prevNodeModulesPath = process.env.NODE_MODULES_PATH;

  beforeEach(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'nb-hot-reload-test-'));
    process.env.PLUGIN_STORAGE_PATH = path.join(tempRoot, 'storage-plugins');
    process.env.NODE_MODULES_PATH = path.join(tempRoot, 'node_modules');
    await fsp.mkdir(process.env.PLUGIN_STORAGE_PATH, { recursive: true });
    await fsp.mkdir(process.env.NODE_MODULES_PATH, { recursive: true });
  });

  afterEach(async () => {
    if (prevStoragePath === undefined) {
      delete process.env.PLUGIN_STORAGE_PATH;
    } else {
      process.env.PLUGIN_STORAGE_PATH = prevStoragePath;
    }
    if (prevNodeModulesPath === undefined) {
      delete process.env.NODE_MODULES_PATH;
    } else {
      process.env.NODE_MODULES_PATH = prevNodeModulesPath;
    }
    if (tempRoot) {
      await fsp.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('evicts require.cache strictly within plugin directory boundaries without touching sibling plugins', async () => {
    const pluginAiDir = path.join(process.env.PLUGIN_STORAGE_PATH as string, 'plugin-ai');
    const pluginAiDrawioDir = path.join(process.env.PLUGIN_STORAGE_PATH as string, 'plugin-ai-drawio');
    await fsp.mkdir(path.join(pluginAiDir, 'dist', 'server'), { recursive: true });
    await fsp.mkdir(path.join(pluginAiDrawioDir, 'dist', 'server'), { recursive: true });

    const aiEntry = path.join(pluginAiDir, 'dist', 'server', 'index.js');
    const drawioEntry = path.join(pluginAiDrawioDir, 'dist', 'server', 'index.js');

    const fakeCache: Record<string, NodeModule | undefined> = {
      [aiEntry]: { id: aiEntry, children: [] } as unknown as NodeModule,
      [drawioEntry]: { id: drawioEntry, children: [] } as unknown as NodeModule,
    };

    const evicted = await evictPluginRequireCache(pluginAiDir, 'plugin-ai', fakeCache);
    expect(evicted).toBe(1);
    expect(fakeCache[aiEntry]).toBeUndefined();
    expect(fakeCache[drawioEntry]).toBeDefined();
  });

  it('evicts only the targeted plugin from PackageUrls cache', () => {
    const mockPackageUrls = {
      items: {
        'client:plugin-block-timeline': '/static/plugins/plugin-block-timeline/dist/client/index.js?hash=old1',
        'client-v2:plugin-block-timeline': '/static/plugins/plugin-block-timeline/dist/client-v2/index.js?hash=old2',
        'client:plugin-advance-charts': '/static/plugins/plugin-advance-charts/dist/client/index.js?hash=keep',
      } as Record<string, string | undefined>,
    };

    const removed = evictPackageUrlsCache('plugin-block-timeline', mockPackageUrls);
    expect(removed).toBe(2);
    expect(mockPackageUrls.items['client:plugin-block-timeline']).toBeUndefined();
    expect(mockPackageUrls.items['client-v2:plugin-block-timeline']).toBeUndefined();
    expect(mockPackageUrls.items['client:plugin-advance-charts']).toContain('hash=keep');
  });

  it('detects client-only, server-and-client, and schema-changed fingerprint transitions', async () => {
    const pkgDir = path.join(process.env.PLUGIN_STORAGE_PATH as string, 'plugin-demo');
    await fsp.mkdir(path.join(pkgDir, 'dist', 'server', 'collections'), { recursive: true });
    await fsp.mkdir(path.join(pkgDir, 'dist', 'client'), { recursive: true });

    await fsp.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'plugin-demo', version: '1.0.0' }));
    await fsp.writeFile(path.join(pkgDir, 'dist', 'server', 'index.js'), 'module.exports = 1;');
    await fsp.writeFile(
      path.join(pkgDir, 'dist', 'server', 'collections', 'items.js'),
      'module.exports = { name: "items" };',
    );
    await fsp.writeFile(path.join(pkgDir, 'dist', 'client', 'index.js'), 'console.log("v1");');

    const baseline = await computePluginFingerprints(pkgDir);
    expect(diffFingerprints(baseline, baseline)).toBe('none');

    await fsp.writeFile(path.join(pkgDir, 'dist', 'client', 'index.js'), 'console.log("v2-ui");');
    const afterClientEdit = await computePluginFingerprints(pkgDir);
    expect(diffFingerprints(baseline, afterClientEdit)).toBe('client-only');

    await fsp.writeFile(path.join(pkgDir, 'dist', 'client', 'styles.css'), '.panel { color: red; }');
    const afterCssEdit = await computePluginFingerprints(pkgDir);
    expect(diffFingerprints(afterClientEdit, afterCssEdit)).toBe('client-only');

    await fsp.writeFile(path.join(pkgDir, 'dist', 'server', 'index.js'), 'module.exports = 2;');
    const afterServerEdit = await computePluginFingerprints(pkgDir);
    expect(diffFingerprints(baseline, afterServerEdit)).toBe('server-and-client');

    await fsp.writeFile(
      path.join(pkgDir, 'dist', 'server', 'collections', 'items.js'),
      'module.exports = { name: "items", fields: [{ name: "title" }] };',
    );
    const afterSchemaEdit = await computePluginFingerprints(pkgDir);
    expect(diffFingerprints(baseline, afterSchemaEdit)).toBe('schema-changed');
  });

  it('hot-swaps a single server plugin, replaces resourcer action & Registry keys, and never calls app.reload()', async () => {
    const pkgDir = path.join(process.env.PLUGIN_STORAGE_PATH as string, 'plugin-pilot-test');
    await fsp.mkdir(path.join(pkgDir, 'dist', 'server'), { recursive: true });
    await fsp.writeFile(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'plugin-pilot-test', version: '1.0.0', main: 'dist/server/index.js' }),
    );
    await fsp.writeFile(path.join(pkgDir, 'dist', 'server', 'index.js'), '// v1');

    const definedResources = new Map<string, { actions: Record<string, () => string> }>();
    const aiToolRegistry = new Registry<{ version: string }>({ override: false });
    const appReloadSpy = vi.fn();
    const beforeHotReloadSpy = vi.fn();

    const pluginInstances = new Map<unknown, unknown>();
    const pluginAliases = new Map<string, unknown>();

    const mockApp = {
      name: 'main',
      reload: appReloadSpy,
      on: vi.fn(),
      once: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
      resourcer: {
        define(def: { name: string; actions: Record<string, () => string> }) {
          definedResources.set(def.name, def);
        },
      },
      aiManager: {
        toolsManager: {
          tools: aiToolRegistry,
        },
      },
      pm: {
        pluginInstances,
        pluginAliases,
        get(key: string) {
          return pluginAliases.get(key);
        },
      },
    } as unknown as Application;

    class PilotPluginV1 {
      app: Application;
      options: Record<string, unknown>;
      name = 'plugin-pilot-test';
      enabled = true;
      state = { loaded: true };
      readonly hotReloadMeta = {
        supported: true as const,
        registeredAiTools: ['pilot-tool'],
      };
      constructor(app: Application, options: Record<string, unknown> = {}) {
        this.app = app;
        this.options = options;
      }
      async afterAdd() {}
      async beforeLoad() {}
      async load() {
        (this.app as unknown as { resourcer: { define: (d: unknown) => void } }).resourcer.define({
          name: 'pilotRes',
          actions: { ping: () => 'pong-v1' },
        });
        aiToolRegistry.register('pilot-tool', { version: '1.0.0' });
      }
      async beforeHotReload() {
        beforeHotReloadSpy();
      }
    }

    class PilotPluginV2 {
      app: Application;
      options: Record<string, unknown>;
      name = 'plugin-pilot-test';
      enabled = true;
      state = { loaded: false };
      readonly hotReloadMeta = {
        supported: true as const,
        registeredAiTools: ['pilot-tool'],
      };
      constructor(app: Application, options: Record<string, unknown> = {}) {
        this.app = app;
        this.options = options;
      }
      async afterAdd() {}
      async beforeLoad() {}
      async load() {
        (this.app as unknown as { resourcer: { define: (d: unknown) => void } }).resourcer.define({
          name: 'pilotRes',
          actions: { ping: () => 'pong-v2' },
        });
        aiToolRegistry.register('pilot-tool', { version: '1.1.0' });
      }
      async beforeHotReload() {}
    }

    const v1Instance = new PilotPluginV1(mockApp, {
      name: 'plugin-pilot-test',
      packageName: 'plugin-pilot-test',
      version: '1.0.0',
    });
    await v1Instance.load();
    pluginInstances.set(PilotPluginV1, v1Instance);
    pluginAliases.set('plugin-pilot-test', v1Instance);

    expect(definedResources.get('pilotRes')?.actions.ping()).toBe('pong-v1');
    expect(aiToolRegistry.get('pilot-tool')).toEqual({ version: '1.0.0' });

    const snapshotStore = new PluginSnapshotStore();
    snapshotStore.set({
      name: 'plugin-pilot-test',
      packageName: 'plugin-pilot-test',
      loadedAt: new Date().toISOString(),
      fingerprint: await computePluginFingerprints(pkgDir),
    });

    // Simulate updated v1.1.0 files on disk
    await fsp.writeFile(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'plugin-pilot-test', version: '1.1.0', main: 'dist/server/index.js' }),
    );
    await fsp.writeFile(path.join(pkgDir, 'dist', 'server', 'index.js'), '// v2');

    const ack = await executeLocalHotReload(mockApp, {
      name: 'plugin-pilot-test',
      packageName: 'plugin-pilot-test',
      resolvedTier: 'server-hot-swap',
      snapshotStore,
      moduleLoader: async () =>
        PilotPluginV2 as unknown as new (app: Application, opts?: Record<string, unknown>) => Plugin,
    });

    expect(ack.status).toBe('reloaded');
    expect(ack.previousVersion).toBe('1.0.0');
    expect(ack.currentVersion).toBe('1.1.0');
    expect(beforeHotReloadSpy).toHaveBeenCalledTimes(1);
    expect(definedResources.get('pilotRes')?.actions.ping()).toBe('pong-v2');
    expect(aiToolRegistry.get('pilot-tool')).toEqual({ version: '1.1.0' });
    expect(pluginInstances.has(PilotPluginV1)).toBe(false);
    expect(pluginInstances.has(PilotPluginV2)).toBe(true);
    expect(appReloadSpy).not.toHaveBeenCalled();
  });

  it('blocks server-hot-swap when schema files changed and rolls back cleanly when new load() throws', async () => {
    const pkgDir = path.join(process.env.PLUGIN_STORAGE_PATH as string, 'plugin-rollback-test');
    await fsp.mkdir(path.join(pkgDir, 'dist', 'server', 'migrations'), { recursive: true });
    await fsp.writeFile(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'plugin-rollback-test', version: '1.0.0', main: 'dist/server/index.js' }),
    );
    await fsp.writeFile(path.join(pkgDir, 'dist', 'server', 'index.js'), '// v1');

    const definedResources = new Map<string, { actions: Record<string, () => string> }>();
    const pluginInstances = new Map<unknown, unknown>();
    const pluginAliases = new Map<string, unknown>();

    const mockApp = {
      name: 'main',
      on: vi.fn(),
      once: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      resourcer: {
        define(def: { name: string; actions: Record<string, () => string> }) {
          definedResources.set(def.name, def);
        },
      },
      pm: {
        pluginInstances,
        pluginAliases,
        get(key: string) {
          return pluginAliases.get(key);
        },
      },
    } as unknown as Application;

    class StableV1 {
      app: Application;
      options: Record<string, unknown>;
      name = 'plugin-rollback-test';
      enabled = true;
      state = { loaded: true };
      readonly hotReloadMeta = { supported: true as const };
      constructor(app: Application, options: Record<string, unknown> = {}) {
        this.app = app;
        this.options = options;
      }
      async afterAdd() {}
      async beforeLoad() {}
      async load() {
        (this.app as unknown as { resourcer: { define: (d: unknown) => void } }).resourcer.define({
          name: 'stableRes',
          actions: { check: () => 'stable-v1' },
        });
      }
      async beforeHotReload() {}
    }

    class BrokenV2 {
      app: Application;
      options: Record<string, unknown>;
      name = 'plugin-rollback-test';
      enabled = true;
      state = { loaded: false };
      readonly hotReloadMeta = { supported: true as const };
      constructor(app: Application, options: Record<string, unknown> = {}) {
        this.app = app;
        this.options = options;
      }
      async afterAdd() {}
      async beforeLoad() {}
      async load(): Promise<void> {
        throw new Error('Syntax or initialization failure in v2');
      }
      async beforeHotReload() {}
    }

    const v1 = new StableV1(mockApp, {
      name: 'plugin-rollback-test',
      packageName: 'plugin-rollback-test',
      version: '1.0.0',
    });
    await v1.load();
    pluginInstances.set(StableV1, v1);
    pluginAliases.set('plugin-rollback-test', v1);

    const snapshotStore = new PluginSnapshotStore();
    snapshotStore.set({
      name: 'plugin-rollback-test',
      packageName: 'plugin-rollback-test',
      loadedAt: new Date().toISOString(),
      fingerprint: await computePluginFingerprints(pkgDir),
    });

    // 1. Test rollback when BrokenV2 throws during load()
    const failedAck = await executeLocalHotReload(mockApp, {
      name: 'plugin-rollback-test',
      packageName: 'plugin-rollback-test',
      resolvedTier: 'server-hot-swap',
      snapshotStore,
      moduleLoader: async () => BrokenV2 as unknown as new (app: Application, opts?: Record<string, unknown>) => Plugin,
    });

    expect(failedAck.status).toBe('failed');
    expect(failedAck.restartRecommended).toBe(true);
    expect(mockApp.pm.get('plugin-rollback-test')).toBe(v1);
    expect(definedResources.get('stableRes')?.actions.check()).toBe('stable-v1');

    // 2. Test schema-change guard when a new migration file appears on disk
    await fsp.writeFile(path.join(pkgDir, 'dist', 'server', 'migrations', '20261202-init.js'), 'module.exports = {};');
    const blockedAck = await executeLocalHotReload(mockApp, {
      name: 'plugin-rollback-test',
      packageName: 'plugin-rollback-test',
      resolvedTier: 'server-hot-swap',
      snapshotStore,
    });
    expect(blockedAck.status).toBe('blocked');
    expect(blockedAck.restartRecommended).toBe(true);
  });

  it('rejects Zip-Slip tarballs and deploys valid npm pack .tgz archives without pm2-restart', async () => {
    const maliciousTgz = createTgzArchive([{ name: 'package/../../escaped.txt', content: 'pwned' }]);
    const unpackDir = path.join(tempRoot, 'unpack-malicious');
    await expect(extractTgzBufferToDir(maliciousTgz, unpackDir)).rejects.toThrow(/Path traversal/);

    const validTgz = createTgzArchive([
      {
        name: 'package/package.json',
        content: JSON.stringify({
          name: 'plugin-block-timeline',
          version: '1.2.3',
          main: 'dist/server/index.js',
        }),
      },
      {
        name: 'package/dist/server/index.js',
        content: 'module.exports = class PluginBlockTimelineServer {};',
      },
      {
        name: 'package/dist/client/index.js',
        content: 'console.log("timeline 1.2.3");',
      },
    ]);

    const updateSpy = vi.fn(async () => {});
    const mockApp = {
      name: 'main',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      db: {
        getRepository: () => ({
          findOne: async () => ({
            get: (k: string) => {
              if (k === 'name') return 'plugin-block-timeline';
              if (k === 'version') return '1.2.0';
              if (k === 'enabled') return true;
              return undefined;
            },
          }),
          update: updateSpy,
          create: vi.fn(),
        }),
      },
      pm: {
        pluginInstances: new Map(),
        pluginAliases: new Map(),
        get: () => undefined,
      },
    } as unknown as Application;

    const deployResult = await deployPluginTarball({
      app: mockApp,
      tgzBuffer: validTgz,
      autoReload: true,
      reloadMode: 'auto',
    });

    expect(deployResult.success).toBe(true);
    expect(deployResult.deployedVersion).toBe('1.2.3');
    expect(deployResult.restartRequired).toBe(false);
    expect(deployResult.reloadResult?.resolvedTier).toBe('client-only');
    expect(updateSpy).toHaveBeenCalled();
  });

  it('broadcasts hot-reload commands over Redis PubSub and aggregates peer node ACKs in HA mode', async () => {
    const pkgDir = path.join(process.env.PLUGIN_STORAGE_PATH as string, 'plugin-advance-charts');
    await fsp.mkdir(path.join(pkgDir, 'dist', 'client'), { recursive: true });
    await fsp.writeFile(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'plugin-advance-charts', version: '1.0.5' }),
    );
    await fsp.writeFile(path.join(pkgDir, 'dist', 'client', 'index.js'), 'console.log("charts 1.0.5");');

    const redisKv = new Map<string, string>();
    const publishedMessages: Array<{ channel: string; message: string }> = [];

    const mockRedis = {
      sendCommand: vi.fn(async (args: string[]) => {
        const [cmd, key, val] = args;
        if (cmd === 'SET') {
          redisKv.set(key, val);
          return 'OK';
        }
        if (cmd === 'GET') {
          return redisKv.get(key) ?? null;
        }
        return null;
      }),
    };

    const mockPubSub = {
      adapter: {},
      publish: vi.fn(async (channel: string, message: string) => {
        publishedMessages.push({ channel, message });
        const parsed = JSON.parse(message) as { requestId: string };
        redisKv.set(
          `${HOT_RELOAD_ACK_PREFIX}${parsed.requestId}:peer-app-2`,
          JSON.stringify({
            nodeId: 'peer-app-2',
            hostname: 'app-node-2',
            role: 'app',
            status: 'reloaded',
            executedTier: 'client-only',
            currentVersion: '1.0.5',
            durationMs: 11,
            message: 'Refreshed on app-node-2',
          }),
        );
      }),
    };

    const mockApp = {
      name: 'main',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      redisConnectionManager: {
        getConnection: () => mockRedis,
      },
      pubSubManager: mockPubSub,
      db: {
        getRepository: () => ({
          update: vi.fn(async () => {}),
        }),
      },
      pm: {
        pluginInstances: new Map(),
        pluginAliases: new Map(),
        get: () => undefined,
      },
    } as unknown as Application;

    const mockNodeRegistry = {
      getNodes: async () => [
        { id: 'peer-app-2', hostname: 'app-node-2', workerMode: 'main', appRole: 'app' },
        { id: 'peer-worker-1', hostname: 'worker-node-1', workerMode: '*', appRole: 'worker' },
      ],
    };

    const summary = await orchestratePluginHotReload({
      app: mockApp,
      nodeRegistry: mockNodeRegistry as never,
      name: 'plugin-advance-charts',
      packageName: 'plugin-advance-charts',
      dbVersion: '1.0.4',
      mode: 'auto',
      scope: 'cluster',
      snapshotStore: new PluginSnapshotStore(),
    });

    expect(summary.success).toBe(true);
    expect(summary.resolvedTier).toBe('client-only');
    expect(publishedMessages).toHaveLength(1);
    expect(publishedMessages[0].channel).toBe(HOT_RELOAD_PUBSUB_CHANNEL);
    // Worker node should be skipped automatically for client-only tier, so 2 nodes total (local + peer-app-2)
    expect(summary.nodes).toHaveLength(2);
    expect(summary.nodes.some((n) => n.nodeId === 'peer-app-2' && n.status === 'reloaded')).toBe(true);
  });

  it('orders multi-package batches by dependency topology while preserving upload tie-break and handling cycles', () => {
    const ordered = sortStagedPackagesByDependencies([
      {
        uploadIndex: 0,
        fileName: 'plugin-consumer-1.0.0.tgz',
        contentRoot: '/tmp/c',
        packageName: 'plugin-consumer',
        derivedName: 'plugin-consumer',
        deployedVersion: '1.0.0',
        declaredDependencies: ['plugin-provider'],
      },
      {
        uploadIndex: 1,
        fileName: 'plugin-independent-1.0.0.tgz',
        contentRoot: '/tmp/i',
        packageName: 'plugin-independent',
        derivedName: 'plugin-independent',
        deployedVersion: '1.0.0',
        declaredDependencies: [],
      },
      {
        uploadIndex: 2,
        fileName: 'plugin-provider-1.2.0.tgz',
        contentRoot: '/tmp/p',
        packageName: 'plugin-provider',
        derivedName: 'plugin-provider',
        deployedVersion: '1.2.0',
        declaredDependencies: [],
      },
    ]);

    expect(ordered.map((item) => item.packageName)).toEqual([
      'plugin-independent',
      'plugin-provider',
      'plugin-consumer',
    ]);

    const cyclic = sortStagedPackagesByDependencies([
      {
        uploadIndex: 0,
        fileName: 'cycle-a.tgz',
        contentRoot: '/tmp/a',
        packageName: 'plugin-cycle-a',
        derivedName: 'plugin-cycle-a',
        deployedVersion: '1.0.0',
        declaredDependencies: ['plugin-cycle-b'],
      },
      {
        uploadIndex: 1,
        fileName: 'cycle-b.tgz',
        contentRoot: '/tmp/b',
        packageName: 'plugin-cycle-b',
        derivedName: 'plugin-cycle-b',
        deployedVersion: '1.0.0',
        declaredDependencies: ['plugin-cycle-a'],
      },
    ]);
    expect(cyclic.map((item) => item.packageName)).toEqual(['plugin-cycle-a', 'plugin-cycle-b']);
  });

  it('deploys multi-file .tgz batches in dependency order, deduplicates versions, and isolates corrupt archives when continueOnError is true', async () => {
    const corruptArchive = Buffer.from('not-a-valid-tgz-payload', 'utf8');

    const consumerTgz = createTgzArchive([
      {
        name: 'package/package.json',
        content: JSON.stringify({
          name: 'plugin-dep-consumer',
          version: '1.0.0',
          main: 'dist/server/index.js',
          peerDependencies: {
            'plugin-base-core': '^1.2.0',
          },
        }),
      },
      {
        name: 'package/dist/server/index.js',
        content: 'module.exports = class PluginDepConsumer {};',
      },
      {
        name: 'package/dist/client/index.js',
        content: 'console.log("consumer 1.0.0");',
      },
    ]);

    const baseCoreOlderTgz = createTgzArchive([
      {
        name: 'package/package.json',
        content: JSON.stringify({
          name: 'plugin-base-core',
          version: '1.1.0',
          main: 'dist/server/index.js',
        }),
      },
      {
        name: 'package/dist/server/index.js',
        content: 'module.exports = class PluginBaseCore {};',
      },
      {
        name: 'package/dist/client/index.js',
        content: 'console.log("base-core 1.1.0");',
      },
    ]);

    const baseCoreNewerTgz = createTgzArchive([
      {
        name: 'package/package.json',
        content: JSON.stringify({
          name: 'plugin-base-core',
          version: '1.2.0',
          main: 'dist/server/index.js',
        }),
      },
      {
        name: 'package/dist/server/index.js',
        content: 'module.exports = class PluginBaseCore {};',
      },
      {
        name: 'package/dist/client/index.js',
        content: 'console.log("base-core 1.2.0");',
      },
    ]);

    const brandNewTgz = createTgzArchive([
      {
        name: 'package/package.json',
        content: JSON.stringify({
          name: 'plugin-brand-new',
          version: '0.1.0',
          main: 'dist/server/index.js',
        }),
      },
      {
        name: 'package/dist/server/index.js',
        content: 'module.exports = class PluginBrandNew {};',
      },
    ]);

    const activatedSequence: string[] = [];
    const existingDbRecords = new Map<string, { name: string; version: string; enabled: boolean }>([
      ['plugin-base-core', { name: 'plugin-base-core', version: '1.0.0', enabled: true }],
      ['plugin-dep-consumer', { name: 'plugin-dep-consumer', version: '0.9.0', enabled: true }],
    ]);

    const mockApp = {
      name: 'main',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      db: {
        getRepository: () => ({
          findOne: async (opts: { filter?: { $or?: Array<{ packageName?: string; name?: string }> } }) => {
            const candidates = opts.filter?.$or || [];
            for (const cond of candidates) {
              const key = cond.packageName || cond.name || '';
              const rec = existingDbRecords.get(key);
              if (rec) {
                return {
                  get: (field: string) => rec[field as keyof typeof rec],
                };
              }
            }
            return null;
          },
          update: vi.fn(async (opts: { filter: { name: string }; values: { version: string } }) => {
            activatedSequence.push(`${opts.filter.name}@${opts.values.version}`);
          }),
          create: vi.fn(async (opts: { values: { name: string; version: string } }) => {
            activatedSequence.push(`${opts.values.name}@${opts.values.version}`);
          }),
        }),
      },
      pm: {
        pluginInstances: new Map(),
        pluginAliases: new Map(),
        get: () => undefined,
      },
    } as unknown as Application;

    const batchSummary = await deployPluginTarballBatch({
      app: mockApp,
      archives: [
        { fileName: 'corrupt-broken.tgz', tgzBuffer: corruptArchive },
        { fileName: 'plugin-dep-consumer-1.0.0.tgz', tgzBuffer: consumerTgz },
        { fileName: 'plugin-base-core-1.1.0.tgz', tgzBuffer: baseCoreOlderTgz },
        { fileName: 'plugin-base-core-1.2.0.tgz', tgzBuffer: baseCoreNewerTgz },
        { fileName: 'plugin-brand-new-0.1.0.tgz', tgzBuffer: brandNewTgz },
      ],
      autoReload: true,
      reloadMode: 'auto',
      continueOnError: true,
    });

    expect(batchSummary.total).toBe(5);
    expect(batchSummary.deployedCount).toBe(3);
    expect(batchSummary.failedCount).toBe(1);
    expect(batchSummary.skippedCount).toBe(1);
    expect(batchSummary.partialSuccess).toBe(true);
    expect(batchSummary.success).toBe(false);
    expect(batchSummary.executionOrder).toEqual([
      'plugin-base-core@1.2.0',
      'plugin-dep-consumer@1.0.0',
      'plugin-brand-new@0.1.0',
    ]);
    expect(activatedSequence).toEqual([
      'plugin-base-core@1.2.0',
      'plugin-dep-consumer@1.0.0',
      'plugin-brand-new@0.1.0',
    ]);

    const failedItem = batchSummary.items.find((i) => i.fileName === 'corrupt-broken.tgz');
    expect(failedItem?.status).toBe('failed');
    const skippedItem = batchSummary.items.find((i) => i.fileName === 'plugin-base-core-1.1.0.tgz');
    expect(skippedItem?.status).toBe('skipped');
    const stagedItem = batchSummary.items.find((i) => i.fileName === 'plugin-brand-new-0.1.0.tgz');
    expect(stagedItem?.status).toBe('staged_new');

    // Also verify continueOnError = false aborts remaining items cleanly
    const abortSummary = await deployPluginTarballBatch({
      app: mockApp,
      archives: [
        { fileName: 'corrupt-first.tgz', tgzBuffer: corruptArchive },
        { fileName: 'plugin-base-core-1.2.0.tgz', tgzBuffer: baseCoreNewerTgz },
      ],
      continueOnError: false,
    });
    expect(abortSummary.failedCount).toBe(1);
    expect(abortSummary.skippedCount).toBe(1);
    expect(abortSummary.deployedCount).toBe(0);
  });

  it('replaces an image-baked real node_modules directory with a storage symlink and loads the updated code (N4)', async () => {
    const nodeModulesPkgDir = path.join(process.env.NODE_MODULES_PATH as string, 'plugin-baked-real');
    await fsp.mkdir(path.join(nodeModulesPkgDir, 'dist', 'server'), { recursive: true });
    await fsp.writeFile(
      path.join(nodeModulesPkgDir, 'package.json'),
      JSON.stringify({ name: 'plugin-baked-real', version: '1.0.0', main: 'dist/server/index.js' }),
    );
    await fsp.writeFile(
      path.join(nodeModulesPkgDir, 'dist', 'server', 'index.js'),
      `module.exports = class BakedV1 {
        constructor(app, options = {}) { this.app = app; this.options = options; this.name = 'plugin-baked-real'; this.enabled = true; this.state = { loaded: true }; this.hotReloadMeta = { supported: true }; }
        async afterAdd() {}
        async beforeLoad() {}
        async load() { this.app.resourcer.define({ name: 'bakedRes', actions: { ver: () => 'v1-stale' } }); }
        async beforeHotReload() {}
      };`,
    );

    const defined = new Map<string, { actions: Record<string, () => string> }>();
    const pluginInstances = new Map<unknown, unknown>();
    const pluginAliases = new Map<string, unknown>();
    const mockApp = {
      name: 'main',
      on: vi.fn(),
      once: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      resourcer: {
        define(def: { name: string; actions: Record<string, () => string> }) {
          defined.set(def.name, def);
        },
      },
      db: {
        getRepository: () => ({
          findOne: async () => ({
            get: (k: string) => {
              if (k === 'name') return 'plugin-baked-real';
              if (k === 'version') return '1.0.0';
              if (k === 'enabled') return true;
              return undefined;
            },
          }),
          update: vi.fn(async () => {}),
          create: vi.fn(async () => {}),
        }),
      },
      pm: {
        pluginInstances,
        pluginAliases,
        get: (k: string) => pluginAliases.get(k),
      },
    } as unknown as Application;

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const BakedV1Ctor = require(path.join(nodeModulesPkgDir, 'dist', 'server', 'index.js'));
    const v1Instance = new BakedV1Ctor(mockApp, {
      name: 'plugin-baked-real',
      packageName: 'plugin-baked-real',
      version: '1.0.0',
    });
    await v1Instance.load();
    pluginInstances.set(BakedV1Ctor, v1Instance);
    pluginAliases.set('plugin-baked-real', v1Instance);
    expect(defined.get('bakedRes')?.actions.ver()).toBe('v1-stale');

    const updatedTgz = createTgzArchive([
      {
        name: 'package/package.json',
        content: JSON.stringify({ name: 'plugin-baked-real', version: '2.0.0', main: 'dist/server/index.js' }),
      },
      {
        name: 'package/dist/server/index.js',
        content: `module.exports = class BakedV2 {
          constructor(app, options = {}) { this.app = app; this.options = options; this.name = 'plugin-baked-real'; this.enabled = true; this.state = { loaded: false }; this.hotReloadMeta = { supported: true }; }
          async afterAdd() {}
          async beforeLoad() {}
          async load() { this.app.resourcer.define({ name: 'bakedRes', actions: { ver: () => 'v2-fresh' } }); }
          async beforeHotReload() {}
        };`,
      },
    ]);

    const tgzOnDisk = path.join(tempRoot, 'baked-2.0.0.tgz');
    await fsp.writeFile(tgzOnDisk, updatedTgz);

    const deployResult = await deployPluginTarball({
      app: mockApp,
      tgzPath: tgzOnDisk,
      fileName: 'baked-2.0.0.tgz',
      autoReload: true,
      reloadMode: 'server-hot-swap',
    });

    expect(deployResult.success).toBe(true);
    expect(deployResult.deployedVersion).toBe('2.0.0');
    expect(defined.get('bakedRes')?.actions.ver()).toBe('v2-fresh');

    const linkStat = await fsp.lstat(nodeModulesPkgDir);
    expect(linkStat.isSymbolicLink()).toBe(true);
  });

  it('tracks boot-time and rollback app/db listeners so no duplicate handlers remain across hot-swaps (#25)', async () => {
    const pkgDir = path.join(process.env.PLUGIN_STORAGE_PATH as string, 'plugin-listener-track');
    await fsp.mkdir(path.join(pkgDir, 'dist', 'server'), { recursive: true });
    await fsp.writeFile(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'plugin-listener-track', version: '1.0.0', main: 'dist/server/index.js' }),
    );
    await fsp.writeFile(path.join(pkgDir, 'dist', 'server', 'index.js'), '// v1');

    const appListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const dbListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const pluginInstances = new Map<unknown, unknown>();
    const pluginAliases = new Map<string, unknown>();

    const makeEmitter = (store: Map<string, Set<(...args: unknown[]) => void>>) => ({
      on(ev: string, fn: (...args: unknown[]) => void) {
        if (!store.has(ev)) store.set(ev, new Set());
        store.get(ev)?.add(fn);
      },
      once(ev: string, fn: (...args: unknown[]) => void) {
        if (!store.has(ev)) store.set(ev, new Set());
        store.get(ev)?.add(fn);
      },
      addListener(ev: string, fn: (...args: unknown[]) => void) {
        if (!store.has(ev)) store.set(ev, new Set());
        store.get(ev)?.add(fn);
      },
      removeListener(ev: string, fn: (...args: unknown[]) => void) {
        store.get(ev)?.delete(fn);
      },
    });

    const mockApp = {
      name: 'main',
      ...makeEmitter(appListeners),
      db: makeEmitter(dbListeners),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      pm: {
        pluginInstances,
        pluginAliases,
        getPlugins: () => pluginInstances,
        get: (k: string) => pluginAliases.get(k),
      },
    } as unknown as Application;

    class BootPluginV1 {
      app: Application;
      options: Record<string, unknown>;
      name = 'plugin-listener-track';
      enabled = true;
      state = { loaded: false };
      readonly hotReloadMeta = { supported: true as const };
      constructor(app: Application, options: Record<string, unknown> = {}) {
        this.app = app;
        this.options = options;
      }
      async afterAdd() {}
      async beforeLoad() {}
      async load() {
        (this.app as unknown as { on: (e: string, f: () => void) => void }).on('customEvent', () => {});
        (this.app.db as unknown as { on: (e: string, f: () => void) => void }).on('items.afterSave', () => {});
      }
      async beforeHotReload() {}
    }

    const v1 = new BootPluginV1(mockApp, {
      name: 'plugin-listener-track',
      packageName: 'plugin-listener-track',
      version: '1.0.0',
    });
    pluginInstances.set(BootPluginV1, v1);
    pluginAliases.set('plugin-listener-track', v1);

    // Simulate PluginClusterManagerServer.beforeLoad() installing tracking before PluginManager runs v1.load()
    installHotReloadListenerTracking(mockApp);
    await v1.load();
    v1.state.loaded = true;

    expect(appListeners.get('customEvent')?.size).toBe(1);
    expect(dbListeners.get('items.afterSave')?.size).toBe(1);

    const snapshotStore = new PluginSnapshotStore();
    snapshotStore.set({
      name: 'plugin-listener-track',
      packageName: 'plugin-listener-track',
      loadedAt: new Date().toISOString(),
      fingerprint: await computePluginFingerprints(pkgDir),
    });

    // 1st hot-swap fails mid-load -> rolls back to v1 without leaking duplicate boot/rollback listeners
    class FailingV2 extends BootPluginV1 {
      async load(): Promise<void> {
        (this.app as unknown as { on: (e: string, f: () => void) => void }).on('customEvent', () => {});
        throw new Error('v2 broken');
      }
    }

    const failedAck = await executeLocalHotReload(mockApp, {
      name: 'plugin-listener-track',
      packageName: 'plugin-listener-track',
      resolvedTier: 'server-hot-swap',
      snapshotStore,
      moduleLoader: async () =>
        FailingV2 as unknown as new (app: Application, opts?: Record<string, unknown>) => Plugin,
    });
    expect(failedAck.status).toBe('failed');
    expect(appListeners.get('customEvent')?.size).toBe(1);
    expect(dbListeners.get('items.afterSave')?.size).toBe(1);

    // 2nd hot-swap succeeds -> detaches rollback listeners and leaves exactly 1 listener from HealthyV3
    class HealthyV3 extends BootPluginV1 {}
    const okAck = await executeLocalHotReload(mockApp, {
      name: 'plugin-listener-track',
      packageName: 'plugin-listener-track',
      resolvedTier: 'server-hot-swap',
      snapshotStore,
      moduleLoader: async () =>
        HealthyV3 as unknown as new (app: Application, opts?: Record<string, unknown>) => Plugin,
    });
    expect(okAck.status).toBe('reloaded');
    expect(appListeners.get('customEvent')?.size).toBe(1);
    expect(dbListeners.get('items.afterSave')?.size).toBe(1);
  });

  it('flags restartRequired on staged_new plugins in HA when peer nodes cannot link shared storage (#23)', async () => {
    const newPluginTgz = createTgzArchive([
      {
        name: 'package/package.json',
        content: JSON.stringify({ name: 'plugin-ha-new', version: '0.1.0', main: 'dist/server/index.js' }),
      },
      {
        name: 'package/dist/server/index.js',
        content: 'module.exports = class PluginHaNew {};',
      },
    ]);

    const redisKv = new Map<string, string>();
    const mockApp = {
      name: 'main',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      redisConnectionManager: {
        getConnection: () => ({
          sendCommand: vi.fn(async (args: string[]) => {
            const [cmd, key, val] = args;
            if (cmd === 'SET') {
              redisKv.set(key, val);
              return 'OK';
            }
            if (cmd === 'GET') return redisKv.get(key) ?? null;
            return null;
          }),
        }),
      },
      pubSubManager: {
        adapter: {},
        publish: vi.fn(async (_ch: string, message: string) => {
          const parsed = JSON.parse(message) as { requestId: string };
          redisKv.set(
            `${HOT_RELOAD_ACK_PREFIX}${parsed.requestId}:peer-app-2`,
            JSON.stringify({
              nodeId: 'peer-app-2',
              hostname: 'app-2',
              role: 'app',
              status: 'failed',
              executedTier: 'stage-symlink',
              restartRecommended: true,
              durationMs: 5,
              message: 'Shared storage/plugins missing on app-2',
            }),
          );
        }),
      },
      db: {
        getRepository: () => ({
          findOne: async () => null,
          create: vi.fn(async () => {}),
          update: vi.fn(async () => {}),
        }),
      },
      pm: {
        pluginInstances: new Map(),
        pluginAliases: new Map(),
        get: () => undefined,
      },
    } as unknown as Application;

    const mockNodeRegistry = {
      getNodes: async () => [{ id: 'peer-app-2', hostname: 'app-2', appRole: 'app', status: 'online' }],
    };

    const summary = await deployPluginTarball({
      app: mockApp,
      nodeRegistry: mockNodeRegistry as never,
      tgzBuffer: newPluginTgz,
    });

    expect(summary.isNewPlugin).toBe(true);
    expect(summary.restartRequired).toBe(true);
    expect(summary.message).toContain('Rolling Restart');
  });
});
