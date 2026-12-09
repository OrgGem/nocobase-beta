// SPDX-License-Identifier: Apache-2.0
import type { LookupAddress, LookupAllOptions } from 'dns';
import { callbackLookup, isBlockedCallbackHost } from '../services/callback-egress';

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));
vi.mock('dns', () => ({ lookup: lookupMock }));

describe('DU callback connection policy', () => {
  it.each([
    '[::1]',
    '::',
    '[::ffff:127.0.0.1]',
    '::ffff:a9fe:a9fe',
    'fe90::1',
    'fd00::1',
    '10.0.0.1',
    '169.254.169.254',
    'localhost.',
  ])('blocks %s', (host) => {
    expect(isBlockedCallbackHost(host)).toBe(true);
  });

  function resolveAs(addresses: LookupAddress[]) {
    lookupMock.mockImplementation(
      (
        _hostname: string,
        _options: LookupAllOptions,
        callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
      ) => callback(null, addresses),
    );
  }

  function lookup(all = false) {
    return new Promise<unknown>((resolve, reject) => {
      const callback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => {
        if (error) reject(error);
        else resolve({ address, family });
      };
      if (all) callbackLookup('callback.example', { all: true }, callback);
      else callbackLookup('callback.example', { all: false }, callback);
    });
  }

  it('returns validated addresses in both Node lookup modes', async () => {
    const addresses = [{ address: '8.8.8.8', family: 4 }];
    resolveAs(addresses);
    await expect(lookup()).resolves.toEqual({ address: '8.8.8.8', family: 4 });
    await expect(lookup(true)).resolves.toEqual({ address: addresses, family: undefined });
  });

  it('rejects mixed public/private answers and DNS rebinding at connection time', async () => {
    resolveAs([{ address: '8.8.8.8', family: 4 }]);
    await expect(lookup()).resolves.toBeTruthy();
    resolveAs([
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    await expect(lookup(true)).rejects.toThrow('blocked');
    resolveAs([{ address: '::ffff:7f00:1', family: 6 }]);
    await expect(lookup()).rejects.toThrow('blocked');
  });
});
