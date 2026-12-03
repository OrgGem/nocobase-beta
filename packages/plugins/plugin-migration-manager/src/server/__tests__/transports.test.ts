/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import PluginExternalStorageManagerServer from '../../../../plugin-external-storage-manager/src/server/plugin';
import type { FileEntry, IStorageAdapter } from '../../../../plugin-external-storage-manager/src/server/adapters/types';
import PluginGitManagerServer from '../../../../plugin-git-manager/src/server/plugin';
import { CHANNELS, GIT_LAYOUTS } from '../../shared/constants';
import type { MigrationBundle } from '../../shared/types';
import PluginMigrationManagerServer from '../plugin';

class InMemoryStorageAdapter implements IStorageAdapter {
  private readonly blobs = new Map<string, Buffer>();

  async list(remotePath: string): Promise<FileEntry[]> {
    const prefix = remotePath ? `${remotePath.replace(/\/+$/, '')}/` : '';
    const out: FileEntry[] = [];
    for (const [key, buf] of this.blobs.entries()) {
      if (key.startsWith(prefix)) {
        const rest = key.slice(prefix.length);
        if (!rest.includes('/')) {
          out.push({
            name: rest,
            path: key,
            type: 'file',
            size: buf.length,
            modifiedAt: Date.now(),
            mimetype: 'application/json',
          });
        }
      }
    }
    return out;
  }

  async stat(remotePath: string): Promise<FileEntry> {
    const buf = this.blobs.get(remotePath);
    if (!buf) throw new Error(`Not found: ${remotePath}`);
    return {
      name: remotePath.split('/').pop() || remotePath,
      path: remotePath,
      type: 'file',
      size: buf.length,
      modifiedAt: Date.now(),
    };
  }

  async getStream(remotePath: string) {
    const buf = this.blobs.get(remotePath);
    if (!buf) throw new Error(`Not found: ${remotePath}`);
    return { stream: Readable.from(buf), size: buf.length, contentType: 'application/json' };
  }

  async putStream(remotePath: string, stream: Readable): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    this.blobs.set(remotePath, Buffer.concat(chunks));
  }

  async mkdir(): Promise<void> {}

  async delete(remotePath: string): Promise<void> {
    this.blobs.delete(remotePath);
  }

  async deleteDir(): Promise<void> {}

  async rename(): Promise<void> {}

  async exists(remotePath: string): Promise<boolean> {
    return this.blobs.has(remotePath);
  }
}

describe('MigrationTransportManager (Local, External Storage, Git Manager)', () => {
  let app: MockServer;
  let tempDir: string;
  let gitRepoPath: string;
  let gitReposBaseDir: string;
  const memAdapter = new InMemoryStorageAdapter();

  const sampleBundle: MigrationBundle = {
    bundleVersion: 2,
    version: '2.2.52',
    collections: [
      {
        name: 'invoices',
        title: 'Invoices',
        fields: [{ name: 'amount', type: 'double', interface: 'number' }],
      },
      {
        name: 'customers',
        title: 'Customers',
        fields: [{ name: 'email', type: 'string', interface: 'email' }],
      },
    ],
    workflows: [
      {
        key: 'wf_invoice_paid',
        title: 'Invoice Paid',
        type: 'collection',
        nodes: [{ key: 'n1', type: 'echo', title: 'Echo' }],
      },
    ],
    flowModels: [
      {
        rootUid: 'fm_invoice_page',
        data: { uid: 'fm_invoice_page', use: 'RootPageModel' },
      },
    ],
    uiSchemas: [],
    desktopRoutes: [
      {
        title: 'Billing',
        type: 'flowPage',
        schemaUid: 'fm_invoice_page',
      },
    ],
  };

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'nb-mig-transports-'));
    process.env.NOCOBASE_STORAGE_PATH = join(tempDir, 'storage');
    process.env.LOCAL_STORAGE_DEST = join(tempDir, 'storage', 'uploads');
    gitReposBaseDir = join(tempDir, 'storage', 'git-repos');
    process.env.GIT_REPOS_BASE_PATH = gitReposBaseDir;

    gitRepoPath = join(tempDir, 'git-config-repo');
    mkdirSync(gitRepoPath, { recursive: true });
    execFileSync('git', ['init', '--initial-branch=main', gitRepoPath], { stdio: 'ignore' });
    writeFileSync(join(gitRepoPath, 'README.md'), '# Config Repo\n');
    execFileSync(
      'git',
      ['-C', gitRepoPath, '-c', 'user.name=Test', '-c', 'user.email=test@nocobase.local', 'add', '-A'],
      {
        stdio: 'ignore',
      },
    );
    execFileSync(
      'git',
      ['-C', gitRepoPath, '-c', 'user.name=Test', '-c', 'user.email=test@nocobase.local', 'commit', '-m', 'init'],
      { stdio: 'ignore' },
    );

    const relCloneDir = join(gitReposBaseDir, 'my-project-main');
    mkdirSync(relCloneDir, { recursive: true });
    execFileSync('git', ['init', '--initial-branch=main', relCloneDir], { stdio: 'ignore' });
    writeFileSync(join(relCloneDir, 'README.md'), '# Relative Clone\n');
    execFileSync(
      'git',
      ['-C', relCloneDir, '-c', 'user.name=Test', '-c', 'user.email=test@nocobase.local', 'add', '-A'],
      { stdio: 'ignore' },
    );
    execFileSync(
      'git',
      ['-C', relCloneDir, '-c', 'user.name=Test', '-c', 'user.email=test@nocobase.local', 'commit', '-m', 'init'],
      { stdio: 'ignore' },
    );

    app = await getApp({
      acl: false,
      database: { storage: join(tempDir, 'transports.sqlite') },
      plugins: [
        'error-handler',
        'data-source-main',
        'file-manager',
        [PluginExternalStorageManagerServer, { name: 'plugin-external-storage-manager' }],
        [PluginGitManagerServer, { name: 'plugin-git-manager' }],
        [PluginMigrationManagerServer, { name: 'plugin-migration-manager' }],
      ],
      skipSupervisor: true,
    });

    const extPlugin = app.pm.get(PluginExternalStorageManagerServer) as PluginExternalStorageManagerServer;
    extPlugin.registerBrowserAdapter('s3-private', async () => memAdapter);
    await app.db.import({
      directory: join(__dirname, '../../../../plugin-external-storage-manager/src/server/collections'),
    });
    await app.db.sync();
  });

  afterAll(async () => {
    delete process.env.LOCAL_STORAGE_DEST;
    delete process.env.GIT_REPOS_BASE_PATH;
    if (app) {
      await app.destroy();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  test('saves and loads compressed .json.gz bundles via LocalTransportService and sanitizes filenames', async () => {
    const plugin = app.pm.get(PluginMigrationManagerServer) as PluginMigrationManagerServer;
    const meta = await plugin.transports.saveToTransport(sampleBundle, {
      channel: CHANNELS.local,
      local: { filename: '../release-v1', compress: true },
    });
    expect(meta.filename).toBe('release-v1.json.gz');

    const archives = await plugin.transports.local.listArchives();
    expect(archives.some((a) => a.filename === 'release-v1.json.gz')).toBe(true);

    const loaded = await plugin.transports.loadFromTransport({
      channel: CHANNELS.local,
      local: { filename: 'release-v1.json.gz' },
    });
    expect(loaded.collections).toHaveLength(2);
    expect(loaded.flowModels?.[0].rootUid).toBe('fm_invoice_page');
  });

  test('exports, lists, and imports bundles through External Storage Manager directory adapter', async () => {
    const plugin = app.pm.get(PluginMigrationManagerServer) as PluginMigrationManagerServer;
    const dirRepo = app.db.getRepository('externalStorageDirectories');
    const dirRecord = await dirRepo.create({
      values: {
        name: 'S3 Migration Bucket',
        slug: 's3-migrations',
        storageType: 's3-private',
        storageConfigName: 'mock-s3',
        rootPath: '/env-configs',
        enabled: true,
      },
    });
    const dirId = dirRecord.get('id') as number;

    const targets = await plugin.transports.externalStorage.listTargets();
    expect(targets.some((t) => t.provider === 'directory' && Number(t.id) === Number(dirId))).toBe(true);

    const savedMeta = await plugin.transports.saveToTransport(sampleBundle, {
      channel: CHANNELS.externalStorage,
      externalStorage: {
        provider: 'directory',
        directoryId: dirId,
        remotePath: 'staging',
        filename: 'crm-bundle.json.gz',
        compress: true,
      },
    });
    expect(savedMeta.path).toBe('staging/crm-bundle.json.gz');

    const files = await plugin.transports.externalStorage.listDirectoryFiles(dirId, 'staging');
    expect(files.some((f) => f.name === 'crm-bundle.json.gz')).toBe(true);

    const loaded = await plugin.transports.loadFromTransport({
      channel: CHANNELS.externalStorage,
      externalStorage: {
        provider: 'directory',
        directoryId: dirId,
        remotePath: 'staging/crm-bundle.json.gz',
      },
    });
    expect(loaded.workflows?.[0].key).toBe('wf_invoice_paid');
  });

  test('commits structured directory and single-file bundles to Git Manager and reads back from pinned commit SHA', async () => {
    const plugin = app.pm.get(PluginMigrationManagerServer) as PluginMigrationManagerServer;
    const gitRepoRow = await app.db.getRepository('gitRepositories').create({
      values: {
        name: 'nocobase-gitops',
        repoUrl: 'https://github.com/OrgGem/nocobase-gitops.git',
        localPath: gitRepoPath,
        defaultBranch: 'main',
        status: 'connected',
      },
    });
    const repositoryId = gitRepoRow.get('id') as number;

    // 1. Export structured directory to dedicated branch 'release/v1'
    const firstCommitMeta = await plugin.transports.saveToTransport(sampleBundle, {
      channel: CHANNELS.git,
      git: {
        repositoryId,
        branch: 'release/v1',
        targetPath: 'env/prod',
        layout: GIT_LAYOUTS.directory,
        commitMessage: 'chore(migration): initial prod bundle',
      },
    });
    expect(firstCommitMeta.commitSha).toMatch(/^[0-9a-f]{40}$/);

    // Main working tree stays untouched on 'main'
    const mainStatus = execFileSync('git', ['-C', gitRepoPath, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
    expect(mainStatus).toBe('');

    const refs = await plugin.transports.git.listRefs(repositoryId);
    expect(refs.branches).toContain('release/v1');

    // 2. Export updated bundle removing 'customers' collection to verify clean pruning
    const trimmedBundle: MigrationBundle = {
      ...sampleBundle,
      collections: sampleBundle.collections?.filter((c) => c.name === 'invoices'),
    };
    const secondCommitMeta = await plugin.transports.saveToTransport(trimmedBundle, {
      channel: CHANNELS.git,
      git: {
        repositoryId,
        branch: 'release/v1',
        targetPath: 'env/prod',
        layout: GIT_LAYOUTS.directory,
        commitMessage: 'chore(migration): drop customers from bundle',
      },
    });
    expect(secondCommitMeta.commitSha).not.toBe(firstCommitMeta.commitSha);

    // Read historical commit #1 -> still has 2 collections!
    const fromFirstSha = await plugin.transports.loadFromTransport({
      channel: CHANNELS.git,
      git: {
        repositoryId,
        ref: firstCommitMeta.commitSha,
        targetPath: 'env/prod',
      },
    });
    expect(fromFirstSha.collections).toHaveLength(2);

    // Read branch 'release/v1' HEAD -> has 1 collection!
    const fromLatestBranch = await plugin.transports.loadFromTransport({
      channel: CHANNELS.git,
      git: {
        repositoryId,
        ref: 'release/v1',
        targetPath: 'env/prod',
      },
    });
    expect(fromLatestBranch.collections).toHaveLength(1);
    expect(fromLatestBranch.collections?.[0].name).toBe('invoices');

    // Reject unsafe git refs and traversal paths
    await expect(
      plugin.transports.saveToTransport(sampleBundle, {
        channel: CHANNELS.git,
        git: {
          repositoryId,
          branch: '--upload-pack=evil',
          targetPath: 'env/prod',
        },
      }),
    ).rejects.toThrow(/Invalid branch/);

    await expect(
      plugin.transports.loadFromTransport({
        channel: CHANNELS.git,
        git: {
          repositoryId,
          ref: 'release/v1',
          targetPath: '../../etc/passwd',
        },
      }),
    ).rejects.toThrow(/Unsafe relative path/);
  });

  test('round-trips bundles via File Manager fileStorage (preserving Multer randomized filename) and resolves relative Git localPath', async () => {
    const plugin = app.pm.get(PluginMigrationManagerServer) as PluginMigrationManagerServer;
    const storageRepo = app.db.getRepository('storages');
    const existingLocal = await storageRepo.findOne({ filter: { name: 'local' } });
    if (!existingLocal) {
      await storageRepo.create({
        values: {
          title: 'Local storage',
          name: 'local',
          type: 'local',
          baseUrl: '/storage/uploads',
          path: '',
          options: { documentRoot: join(tempDir, 'storage', 'uploads') },
          default: true,
        },
      });
    } else {
      await storageRepo.update({
        filterByTk: existingLocal.get('id') as number,
        values: { options: { documentRoot: join(tempDir, 'storage', 'uploads') } },
      });
    }

    const savedFsMeta = await plugin.transports.saveToTransport(sampleBundle, {
      channel: CHANNELS.externalStorage,
      externalStorage: {
        provider: 'fileStorage',
        storageName: 'local',
        remotePath: 'mm-exports',
        filename: 'fs-roundtrip.json.gz',
        compress: true,
      },
    });

    expect(savedFsMeta.filename).toMatch(/^fs-roundtrip\.json-[a-z0-9]+\.gz$/i);
    expect(savedFsMeta.path).toBe(`mm-exports/${savedFsMeta.filename}`);

    const loadedFromFs = await plugin.transports.loadFromTransport({
      channel: CHANNELS.externalStorage,
      externalStorage: {
        provider: 'fileStorage',
        storageName: 'local',
        remotePath: savedFsMeta.path,
      },
    });
    expect(loadedFromFs.collections).toHaveLength(2);
    expect(loadedFromFs.workflows?.[0].key).toBe('wf_invoice_paid');

    // Relative localPath under GIT_REPOS_BASE_PATH is detected as cloned and supports commits + refs
    const relRepoRow = await app.db.getRepository('gitRepositories').create({
      values: {
        name: 'test-pretext',
        repoUrl: 'https://github.com/OrgGem/test-pretext.git',
        localPath: 'my-project-main',
        defaultBranch: 'main',
        status: 'connected',
      },
    });
    const relRepoId = relRepoRow.get('id') as number;

    const traversalRepoRow = await app.db.getRepository('gitRepositories').create({
      values: {
        name: 'escaped-repo',
        repoUrl: 'https://github.com/OrgGem/escaped.git',
        localPath: '../../git-config-repo',
        defaultBranch: 'main',
        status: 'connected',
      },
    });
    const traversalRepoId = traversalRepoRow.get('id') as number;

    const listedRepos = await plugin.transports.git.listRepositories();
    expect(listedRepos.find((r) => Number(r.id) === Number(relRepoId))?.hasLocalClone).toBe(true);
    expect(listedRepos.find((r) => Number(r.id) === Number(traversalRepoId))?.hasLocalClone).toBe(false);

    const relRefs = await plugin.transports.git.listRefs(relRepoId);
    expect(relRefs.branches).toContain('main');

    await expect(plugin.transports.git.listRefs(traversalRepoId)).rejects.toThrow(/valid local clone path/);
  });
});
