// SPDX-License-Identifier: Apache-2.0
import * as dns from 'dns';
import ipaddr from 'ipaddr.js';

type AllAddressesCallback = (error: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void;
type OneAddressCallback = (error: NodeJS.ErrnoException | null, address: string, family: number) => void;

export function isBlockedCallbackHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) return true;
  // process() converts IPv4-mapped IPv6 addresses before classifying their range.
  return ipaddr.isValid(host) && ipaddr.process(host).range() !== 'unicast';
}

// Validate the addresses returned to the socket, not a separate DNS lookup that can be rebound.
export function callbackLookup(hostname: string, options: dns.LookupAllOptions, callback: AllAddressesCallback): void;
export function callbackLookup(hostname: string, options: dns.LookupOneOptions, callback: OneAddressCallback): void;
export function callbackLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: AllAddressesCallback | OneAddressCallback,
): void {
  const finish = (error: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[] = []) => {
    if (options.all) {
      (callback as AllAddressesCallback)(error, addresses);
    } else {
      (callback as OneAddressCallback)(error, addresses[0]?.address || '', addresses[0]?.family || 0);
    }
  };
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error || !addresses?.length) {
      finish(error || new Error('Callback DNS lookup returned no addresses'));
      return;
    }
    if (addresses.some(({ address }) => isBlockedCallbackHost(address))) {
      finish(new Error('Callback resolved to a blocked address'));
      return;
    }
    finish(null, addresses);
  });
}
