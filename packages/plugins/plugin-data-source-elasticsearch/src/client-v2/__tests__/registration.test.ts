// SPDX-License-Identifier: Apache-2.0

import { createMockClient } from '@nocobase/client-v2';
import NativeManager from '@nocobase/plugin-data-source-manager/client-v2';
import { describe, expect, it, vi } from 'vitest';
import Plugin from '../plugin';
import { inferInitialEsFormModes, toCollectionOptions } from '../ElasticsearchConfigForm';

describe('Elasticsearch native V2 datasource contract', () => {
  it('registers current manager capabilities and keeps selective collection options', async () => {
    const app = createMockClient();
    const manager = new NativeManager({}, app);
    vi.spyOn(app.pm, 'get').mockReturnValue(manager);
    await new Plugin({}, app).load();
    const type = manager.getType('elasticsearch');
    expect(type.disableTestConnection).toBe(false);
    expect(type.disableAddFields).toBe(true);
    expect(
      type.normalizeValues({
        options: { addAllCollections: false, indexPattern: 'logs-*' },
        collections: ['logs-one'],
      }),
    ).toMatchObject({ options: { addAllCollections: false, indexPattern: 'logs-*' }, collections: ['logs-one'] });
    expect(toCollectionOptions({ data: { data: ['logs-one', { name: 'logs-two' }, null] } })).toEqual([
      { label: 'logs-one', value: 'logs-one' },
      { label: 'logs-two', value: 'logs-two' },
    ]);
    expect(
      inferInitialEsFormModes({
        hasBearerToken: true,
        caFingerprint: 'a'.repeat(64),
      }),
    ).toEqual({
      endpointMode: 'nodes',
      authMode: 'bearer',
      tlsMode: 'caFingerprint',
    });
    vi.restoreAllMocks();
  });
});
