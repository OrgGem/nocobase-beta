// SPDX-License-Identifier: Apache-2.0

export function packageSearchClauses(query: string, prefix: '' | 'package.' = ''): Record<string, unknown>[] {
  const clauses: Record<string, unknown>[] = ['namespace', 'slug', 'displayName', 'description'].map((field) => ({
    [prefix + field]: { $includes: query },
  }));
  const [namespace, slug] = query.split('/');
  if (namespace && slug) {
    clauses.push({
      $and: [{ [prefix + 'namespace']: { $includes: namespace } }, { [prefix + 'slug']: { $includes: slug } }],
    });
  }
  return clauses;
}

export function sourceItemFilter(search: string, status?: string) {
  // Preserve each OR branch when the SDK serializes query parameters with arrayFormat: 'brackets'.
  return JSON.stringify({
    ...(status ? { state: status } : {}),
    ...(search && {
      $or: [
        { displayName: { $includes: search } },
        { externalKey: { $includes: search } },
        { 'source.name': { $includes: search } },
        ...packageSearchClauses(search, 'package.'),
      ],
    }),
  });
}
