// SPDX-License-Identifier: Apache-2.0

export interface AppRoute {
  id: number;
  title?: string | null;
  hidden?: boolean | null;
  children?: AppRoute[];
}

export function getRouteIds(routes: AppRoute[]): number[] {
  return routes.flatMap((route) => [route.id, ...getRouteIds(route.children ?? [])]);
}

/** The route with `id`, preceded by its ancestors from the root down. */
function findPath(routes: AppRoute[], id: number): AppRoute[] | undefined {
  for (const route of routes) {
    if (route.id === id) {
      return [route];
    }
    const path = findPath(route.children ?? [], id);
    if (path) {
      return [route, ...path];
    }
  }
}

/**
 * Checking a route grants it, everything below it (hidden default tabs included) and its ancestors, never its siblings.
 * Unchecking removes it and everything below it, then every ancestor left without a granted visible child.
 */
export function toggleRoute(routes: AppRoute[], selected: number[], id: number, checked: boolean): number[] {
  const path = findPath(routes, id);
  if (!path) {
    return selected;
  }
  const target = path[path.length - 1];
  const next = new Set(selected);

  if (checked) {
    [...path.map((route) => route.id), ...getRouteIds([target])].forEach((routeId) => next.add(routeId));
    return Array.from(next);
  }

  getRouteIds([target]).forEach((routeId) => next.delete(routeId));
  for (const ancestor of path.slice(0, -1).reverse()) {
    if (ancestor.children?.some((child) => !child.hidden && next.has(child.id))) {
      break;
    }
    getRouteIds([ancestor]).forEach((routeId) => next.delete(routeId));
  }
  return Array.from(next);
}

/** Changes limited to this app's routes, so grants in `/admin` and in other apps are never touched. */
export function getPermissionChanges(routes: AppRoute[], selected: number[], next: number[]) {
  const before = new Set(selected);
  const after = new Set(next);
  const ids = getRouteIds(routes);
  return {
    add: ids.filter((id) => after.has(id) && !before.has(id)),
    remove: ids.filter((id) => before.has(id) && !after.has(id)),
  };
}
