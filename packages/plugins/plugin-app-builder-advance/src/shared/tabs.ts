/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { list } from './constants';
import type { Dict } from './constants';
export function accessibleTabs(routes: unknown) {
  const nodes = new Map<string, { route: Dict; parent: string }>();
  function visit(rows: unknown, parent = '') {
    for (const r of list(rows)) {
      const id = String(r.id ?? r.schemaUid ?? '');
      if (!id) continue;
      nodes.set(id, { route: r, parent: String(r.parentId ?? parent) });
      visit(r.children, id);
    }
  }
  visit(routes);
  const result: { tab: string; page: string; label: string; visible: boolean }[] = [];
  for (const entry of nodes.values()) {
    const t = entry.route,
      p = nodes.get(entry.parent);
    if (t.type !== 'tabs' || !t.schemaUid || p?.route.type !== 'flowPage' || !p.route.schemaUid) continue;
    const names: string[] = [],
      seen = new Set<string>();
    let item = p;
    while (item && !seen.has(item.parent)) {
      seen.add(item.parent);
      names.unshift(String(item.route.title ?? item.route.schemaUid));
      item = nodes.get(item.parent);
    }
    if (p.route.enableTabs) names.push(String(t.title ?? t.schemaUid));
    result.push({
      tab: String(t.schemaUid),
      page: String(p.route.schemaUid),
      label: names.join(' / '),
      visible: p.route.enableTabs ? !t.hidden : !result.some((v) => v.page === p.route.schemaUid),
    });
  }
  return result;
}
