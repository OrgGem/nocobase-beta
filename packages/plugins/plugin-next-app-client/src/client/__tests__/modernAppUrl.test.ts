// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { getModernAppUrl } from '../modernAppUrl';

describe('getModernAppUrl', () => {
  it('moves an app URL under the modern client', () => {
    expect(getModernAppUrl({ publicPath: '/', basename: '/', prefix: 'v', pathname: '/hub/sales/abc' })).toBe(
      '/v/hub/sales/abc',
    );
  });

  it('renames the older /next-app prefix', () => {
    expect(getModernAppUrl({ publicPath: '/', prefix: 'v', pathname: '/next-app/sales' })).toBe('/v/hub/sales');
  });

  it('keeps the public path in front and the sub-app behind the modern prefix', () => {
    expect(
      getModernAppUrl({ publicPath: '/nocobase/', basename: '/nocobase/apps/crm/', prefix: 'v', pathname: '/hub/a' }),
    ).toBe('/nocobase/v/apps/crm/hub/a');
  });
});
