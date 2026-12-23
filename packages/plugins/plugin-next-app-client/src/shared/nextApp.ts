// SPDX-License-Identifier: Apache-2.0

/** Marks the `uiLayouts` records owned by this plugin. */
export const NEXT_APP_UID_PREFIX = 'next-app-';
export const NEXT_APP_ACL_SNIPPET = 'pm.plugin-next-app-client';
export const NEXT_APP_LAYOUT_TYPES = ['desktop', 'mobile'] as const;

export type NextAppLayoutType = (typeof NEXT_APP_LAYOUT_TYPES)[number];

const SLUG_REGEX = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const SLUG_MAX_LENGTH = 64;
const RESERVED_SLUGS = ['hub', 'next-app', 'admin', 'api', 'signin', 'signup', 'static', 'storage'];

export function isValidAppSlug(slug: unknown): slug is string {
  return (
    typeof slug === 'string' &&
    slug.length <= SLUG_MAX_LENGTH &&
    SLUG_REGEX.test(slug) &&
    !RESERVED_SLUGS.includes(slug)
  );
}

export function isNextAppUid(uid: unknown): uid is string {
  return typeof uid === 'string' && uid.startsWith(NEXT_APP_UID_PREFIX);
}

export function toAppLayoutNames(slug: string) {
  return {
    uid: `${NEXT_APP_UID_PREFIX}${slug}`,
    routeName: `hub-${slug}`,
    routePath: `/hub/${slug}`,
  };
}
