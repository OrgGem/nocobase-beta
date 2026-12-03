/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { COLLECTION_NAME, SETTINGS_COLLECTION_NAME } from '../../shared/constants';
import PluginBuildVisualizationBlockServer from '../plugin';

/**
 * Server tests for the `plugin-build-visualization-block` schema bootstrap.
 *
 * These cover task 2.3 (Requirement 11.2): the `aiVisualizationBuilds`
 * collection is registered with its key fields, records can be created and read
 * back, and the `ensureSchema`-equivalent bootstrap is idempotent across
 * repeated `upgrade()` invocations.
 *
 * NOTE: server tests must NOT run in parallel (they share a database) — run
 * this file on its own with `yarn test <path> --run`.
 */
describe('plugin-build-visualization-block schema bootstrap', () => {
  let app: MockServer;
  beforeAll(async () => {
    app = await getApp({ plugins: [], skipSupervisor: true });
    await app.pm.add(PluginBuildVisualizationBlockServer, { name: 'plugin-build-visualization-block', enabled: true });
    const plugin = app.pm.get(PluginBuildVisualizationBlockServer);
    await plugin.beforeLoad();
    await app.db.sync();
    await plugin.load();
  });
  afterAll(async () => {
    await app?.destroy();
  });
  const requireApp = () => app;

  it('registers the aiVisualizationBuilds collection', () => {
    const server = requireApp();

    const collection = server.db.getCollection(COLLECTION_NAME);
    expect(collection).toBeTruthy();
  });

  it('registers the singleton settings collection', () => {
    const server = requireApp();

    const collection = server.db.getCollection(SETTINGS_COLLECTION_NAME);
    expect(collection).toBeTruthy();

    const expectedFields: Record<string, string> = {
      defaultDataSource: 'string',
      defaultCollections: 'json',
      defaultLLMService: 'string',
      defaultModel: 'string',
      enableAITool: 'boolean',
    };

    for (const [name, type] of Object.entries(expectedFields)) {
      const field = collection.getField(name);
      expect(field).toBeTruthy();
      expect(field.type).toBe(type);
    }
  });

  it('defines the key Build_Record fields', () => {
    const server = requireApp();

    const collection = server.db.getCollection(COLLECTION_NAME);
    expect(collection).toBeTruthy();

    // name -> expected field type, covering the fields called out by the task.
    const expectedFields: Record<string, string> = {
      requirement: 'text',
      dataSource: 'string',
      collections: 'json',
      buildPhase: 'string',
      buildRunId: 'uuid',
      blockSpec: 'json',
      blockSchema: 'json',
      usedFallback: 'boolean',
    };

    for (const [name, type] of Object.entries(expectedFields)) {
      const field = collection.getField(name);
      expect(field).toBeTruthy();
      expect(field.type).toBe(type);
    }
  });

  it('can create and read back a build record', async () => {
    const server = requireApp();

    const repo = server.db.getRepository(COLLECTION_NAME);
    expect(repo).toBeTruthy();

    const created = await repo.create({
      values: {
        title: 'Manage X and Y',
        requirement: 'Build a block to manage and visualize data from collection X and Y.',
        dataSource: 'main',
        collections: ['x', 'y'],
        primaryCollection: 'x',
        llmService: 'openai',
        model: 'gpt-4o-mini',
        buildPhase: 'queued',
        blockSpec: { version: 1, blockType: 'table', primaryCollection: 'x' },
        usedFallback: false,
      },
    });

    expect(created.id).toBeTruthy();

    const found = await repo.findOne({ filterByTk: created.id });
    expect(found).toBeTruthy();
    expect(found.requirement).toBe('Build a block to manage and visualize data from collection X and Y.');
    expect(found.dataSource).toBe('main');
    expect(found.collections).toEqual(['x', 'y']);
    expect(found.buildPhase).toBe('queued');
    expect(found.blockSpec).toMatchObject({ blockType: 'table', primaryCollection: 'x' });
    expect(found.usedFallback).toBe(false);
  });

  it('applies sensible defaults for status / buildPhase / usedFallback', async () => {
    const server = requireApp();

    const repo = server.db.getRepository(COLLECTION_NAME);
    const created = await repo.create({
      values: {
        requirement: 'Defaults check',
      },
    });

    const found = await repo.findOne({ filterByTk: created.id });
    expect(found.status).toBe('idle');
    expect(found.buildPhase).toBe('idle');
    expect(found.usedFallback).toBe(false);
  });

  it('runs the schema bootstrap idempotently across repeated upgrades', async () => {
    const server = requireApp();

    const plugin = server.pm.get(PluginBuildVisualizationBlockServer);
    expect(plugin).toBeTruthy();

    // `upgrade()` runs the ensureSchema-equivalent bootstrap. Invoking it twice
    // must not throw and must leave the collection fully functional.
    await expect(plugin.upgrade()).resolves.not.toThrow();
    await expect(plugin.upgrade()).resolves.not.toThrow();

    // The collection is still registered and writable after re-running bootstrap.
    const collection = server.db.getCollection(COLLECTION_NAME);
    expect(collection).toBeTruthy();

    const repo = server.db.getRepository(COLLECTION_NAME);
    const created = await repo.create({
      values: {
        requirement: 'Post-upgrade write',
        dataSource: 'main',
        collections: ['x'],
        buildPhase: 'queued',
      },
    });
    const found = await repo.findOne({ filterByTk: created.id });
    expect(found).toBeTruthy();
    expect(found.requirement).toBe('Post-upgrade write');
    expect(found.buildPhase).toBe('queued');
  });
});
