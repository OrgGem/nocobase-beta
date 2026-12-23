// SPDX-License-Identifier: Apache-2.0

interface ModernAppUrlOptions {
  /** Public path of the legacy client, for example `/` or `/nocobase/`. */
  publicPath: string;
  /** Router basename of the legacy client, which also carries `apps/<name>` in a sub-app. */
  basename?: string;
  /** URL segment of the modern client, normally `v`. */
  prefix: string;
  /** Path below the basename: `/hub/...` or the older `/next-app/...`. */
  pathname: string;
}

const segments = (value: string) => value.split('/').filter(Boolean);

export function getModernAppUrl({ publicPath, basename = '', prefix, pathname }: ModernAppUrlOptions) {
  const root = segments(publicPath);
  const app = segments(basename).slice(root.length);
  const path = segments(pathname.replace(/^\/next-app(?=\/|$)/, '/hub'));
  return `/${[...root, prefix, ...app, ...path].join('/')}`;
}
