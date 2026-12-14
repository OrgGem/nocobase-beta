// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CrossJoinConfigurator } from '../../client/CrossJoinConfigurator';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (s: string) => s }) }));
vi.mock('@nocobase/flow-engine', () => {
  const collections = ['orders', 'details'].map((name) => ({
    name,
    getFields: () => [{ name: 'id', type: 'integer' }],
  }));
  const collectionManager = {
    getCollections: () => collections,
    getCollection: (name: string) => collections.find((c) => c.name === name),
  };
  const ds = { key: 'main', collectionManager };
  const dataSourceManager = {
    getDataSources: () => [ds],
    getDataSource: () => ds,
    getCollection: (_ds: string, name: string) => collectionManager.getCollection(name),
  };
  return { useFlowContext: () => ({ dataSourceManager }) };
});
afterEach(cleanup);
it('auto-populates both sources in the v1 configurator and saves duplicate field names separately', async () => {
  const save = vi.fn();
  const config = {
    primarySource: { dataSource: 'main', collection: 'orders' },
    joins: [
      { dataSource: 'main', collection: 'details', joinType: 'left' as const, leftField: 'id', rightField: 'id' },
    ],
    columns: [],
  };
  const { unmount } = render(
    <CrossJoinConfigurator visible initialConfig={config} onCancel={vi.fn()} onSubmit={save} />,
  );
  fireEvent.click(await screen.findByRole('tab', { name: 'Columns' }));
  fireEvent.click(await screen.findByText('Auto-populate from sources'));
  fireEvent.click(screen.getByRole('button', { name: 'OK' }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      ...config,
      columns: [
        { source: 0, field: 'id' },
        { source: 1, field: 'id' },
      ],
    }),
  );
  unmount();
  render(<CrossJoinConfigurator visible initialConfig={save.mock.calls[0][0]} onCancel={vi.fn()} onSubmit={save} />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Columns' }));
  expect(await screen.findAllByText('id')).toHaveLength(2);
  expect(screen.getAllByRole('checkbox').filter((input) => (input as HTMLInputElement).checked)).toHaveLength(2);
}, 15000);
