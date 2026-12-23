# plugin-next-app-client

## Overview
Builds separate apps under `/hub/<app>` (served as `/v/hub/<app>` by the modern client), outside `/admin`. Each app is a
UI layout record, so it has the same menu, pages, blocks and UI editor as the desktop or mobile client.

## Usage
1. Enable the `UI layout` plugin and this plugin.
2. In **Settings → Next apps**, create an app (path, title, desktop or mobile layout).
3. Open the app and build its menu and pages with the UI editor. Reload open tabs after creating or changing an app.
4. In **Users & permissions → Roles → App routes**, grant each role the pages of each app.

New pages are granted automatically to roles that allow new routes by default. Deleting an app permanently deletes its
menus, pages and blocks. `/next-app/*` URLs redirect to `/hub/*`.

## Upgrading from 1.x
Apps of 1.x are not converted. The `nextAppConfig` / `nextAppRoutes` tables and their data stay in the database, but
nothing serves them any more: recreate each app in **Settings → Next apps** and grant its routes again.

The legacy client only forwards `/hub/*` and `/next-app/*` to the modern client.

See `docs/redesign-v2.vi.md` for the design and roadmap.
