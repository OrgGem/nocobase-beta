/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { gzipSync } from 'node:zlib';
import { Form } from 'antd';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class BaseV1Plugin {
    app: Record<string, unknown> = {};
    t = (key: string) => key;
  }
  class BaseV2Plugin {
    app: Record<string, unknown> = {};
    pluginSettingsManager: Record<string, unknown> = {};
    t = (key: string) => key;
  }
  class V1Instruction {}
  class V2Instruction {}
  return { BaseV1Plugin, BaseV2Plugin, V1Instruction, V2Instruction };
});

vi.mock('@nocobase/client', () => ({
  Plugin: mocks.BaseV1Plugin,
}));

vi.mock('@nocobase/client-v2', () => ({
  Plugin: mocks.BaseV2Plugin,
  Application: class Application {},
}));

vi.mock('@nocobase/flow-engine', () => ({
  useFlowEngine: () => ({
    context: {
      t: (key: string) => key,
    },
  }),
  useFlowContext: () => ({
    api: {
      request: vi.fn(async () => ({
        data: {
          data: {
            collections: [{ name: 'orders', title: 'Orders', fields: 4 }],
            workflows: [],
            routes: [],
            uiSchemas: [],
            capabilities: {
              workflow: true,
              manualApproval: true,
              externalStorage: true,
              fileManagerStorage: true,
              gitManager: true,
            },
          },
        },
      })),
    },
  }),
  tExpr: (key: string) => key,
}));

vi.mock('@nocobase/plugin-workflow/client', () => ({
  Instruction: mocks.V1Instruction,
}));

vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: mocks.V2Instruction,
  NodeDefaultView: () => null,
  defaultFieldNames: { value: 'value', label: 'label', children: 'children' },
}));

import PluginMigrationManagerLegacyClient from '../../client';
import PluginMigrationManagerClient from '../index';
import {
  MigrationExportFieldset,
  MigrationImportFieldset,
  MigrationValidateFieldset,
} from '../instructions/MigrationInstructionFieldsets';
import { MigrationExportInstructionV2, MigrationValidateInstructionV2 } from '../instructions';
import { parseUploadedBundleBytes } from '../pages/ImportTab';
import MigrationPage from '../pages/MigrationPage';
import { ACL_SNIPPET, INSTRUCTION_TYPES } from '../../shared/constants';

describe('plugin-migration-manager dual-runtime client & workflow nodes', () => {
  test('registers settings menu, page tab, and 3 workflow instructions in client-v2', async () => {
    const addMenuItem = vi.fn();
    const addPageTabItem = vi.fn();
    const registerInstructionGroup = vi.fn();
    const registerInstruction = vi.fn();

    const plugin = new PluginMigrationManagerClient();
    (plugin as unknown as { pluginSettingsManager: Record<string, unknown> }).pluginSettingsManager = {
      addMenuItem,
      addPageTabItem,
    };
    (plugin as unknown as { app: Record<string, unknown> }).app = {
      pm: {
        get: () => ({
          registerInstructionGroup,
          registerInstruction,
        }),
      },
    };

    await plugin.load();

    expect(addMenuItem).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'migration-manager', aclSnippet: ACL_SNIPPET }),
    );
    expect(addPageTabItem).toHaveBeenCalledWith(
      expect.objectContaining({ menuKey: 'migration-manager', aclSnippet: ACL_SNIPPET }),
    );
    expect(registerInstruction).toHaveBeenCalledTimes(3);
    expect(registerInstruction).toHaveBeenCalledWith(INSTRUCTION_TYPES.export, expect.any(Function));
    expect(registerInstruction).toHaveBeenCalledWith(INSTRUCTION_TYPES.validate, expect.any(Function));
    expect(registerInstruction).toHaveBeenCalledWith(INSTRUCTION_TYPES.import, expect.any(Function));
  });

  test('registers legacy settings and 3 workflow instructions in client v1', async () => {
    const addSetting = vi.fn();
    const registerInstruction = vi.fn();

    const legacyPlugin = new PluginMigrationManagerLegacyClient();
    (legacyPlugin as unknown as { app: Record<string, unknown> }).app = {
      pluginSettingsManager: { add: addSetting },
      pm: {
        get: () => ({
          registerInstructionGroup: vi.fn(),
          registerInstruction,
        }),
      },
    };

    await legacyPlugin.load();

    expect(addSetting).toHaveBeenCalledTimes(2);
    expect(registerInstruction).toHaveBeenCalledTimes(3);
  });

  test('exposes workflow variables and renders MigrationPage + instruction fieldsets cleanly', () => {
    const exportInst = new MigrationExportInstructionV2();
    const exportVars = exportInst.useVariables({ key: 'exp1', title: 'Export Step' });
    expect(exportVars).toMatchObject({ value: 'exp1', label: 'Export Step' });

    const validateInst = new MigrationValidateInstructionV2();
    const validateVars = validateInst.useVariables({ key: 'val1', title: 'Validate Step' });
    expect(validateVars).toMatchObject({ value: 'val1', label: 'Validate Step' });

    const html = renderToStaticMarkup(
      <>
        <MigrationPage />
        <Form>
          <MigrationExportFieldset />
          <MigrationValidateFieldset />
          <MigrationImportFieldset />
        </Form>
      </>,
    );
    expect(html).toContain('Migration Manager');
    expect(html).toContain('Export');
  });

  test('parses both plain .json and Gzip .json.gz browser uploads and enforces decompressed byte limits', async () => {
    const rawJson = JSON.stringify({
      bundleVersion: 2,
      collections: [{ name: 'orders', title: 'Orders', fields: [] }],
    });
    const plainBytes = new Uint8Array(Buffer.from(rawJson, 'utf8'));
    const plainParsed = await parseUploadedBundleBytes(plainBytes, 'orders.json');
    expect(plainParsed.collections?.[0].name).toBe('orders');

    const gzBuf = gzipSync(Buffer.from(rawJson, 'utf8'));
    const gzBytes = new Uint8Array(gzBuf.buffer, gzBuf.byteOffset, gzBuf.byteLength);
    const gzParsed = await parseUploadedBundleBytes(gzBytes, 'orders.json.gz');
    expect(gzParsed.collections?.[0].name).toBe('orders');

    await expect(parseUploadedBundleBytes(gzBytes, 'orders.json.gz', 32)).rejects.toThrow(
      /exceeds maximum allowed size/,
    );
    await expect(
      parseUploadedBundleBytes(new Uint8Array([0x1f, 0x8b, 0x00, 0x01]), 'corrupt.json.gz'),
    ).rejects.toThrow();
  });
});
