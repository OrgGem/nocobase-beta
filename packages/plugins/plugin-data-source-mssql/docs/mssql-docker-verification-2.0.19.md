# MSSQL 2.0.19 deployment verification

Verified 2026-12-01 (Asia/Bangkok), existing NocoBase 2.2.52 Docker stack `nocobase-portal`.

- Named build `yarn nocobase build plugin-data-source-mssql --no-dts` succeeded; npm pack succeeded. Server, both client bundles, locales and externalVersion are present. The archive includes updated integration tests and the typecheck report.
- SHA-256: `5449d2c84fd123ed6bf53956ea895ba19269cc45281df59065e09d738eab9f29`.
- Source validation from the preceding repair: 221 tests passed, including 15 real SQL Server tests; zero MSSQL production-source diagnostics with TypeScript 5.9.3. The external core/dependency typecheck limitations remain documented in `mssql-typecheck-2026-12-01.md`. No source changes followed that validation; this release updates version and packaged reports.
- Backed up PostgreSQL (36,464,602 bytes), shared storage (873,825,508 bytes) and previous plugin 2.0.18 (10,385,640 bytes) before installation. Full storage archive listing passed.
- Verified transfer hash, installed with `yarn pm pull`, restarted app2 then app1, waiting for healthy before moving to the next node. Both nodes and the enabled registry entry report 2.0.19. Deployed collection manager, datasource and repository files match local build hashes.
- Legacy client and client-v2 bundles return HTTP 200 (21,608 and 33,348 bytes).

## API/UI acceptance

Used a disposable SQL Server 2019 container and temporary datasource, with the existing admin API credential and permissions restricted to that test datasource.

- Anonymous access: 401; ungranted test-source access: 403.
- Exact DECIMAL(38,8) strings preserved on create/update; NUMERIC(38,38) fixture retained.
- Metadata: decimal precision/scale 38/8; computed precision/scale 28/4, computed and readOnly true.
- Update quantity from 3 to 4 at price 12.3456 returns computed total `49.3824` immediately, matching the following read.
- Explicit computed create/update: 400.
- Legacy settings UI: datasource Loaded; opened computed-field form, confirmed disabled physical precision/scale controls, saved a display-label change and reopened it successfully. API confirmed label persisted with computed/readOnly/x-read-pretty protections intact. Client-v2 checked for bundle delivery only.
- Browser recorded a transient routes-refresh 502 during restarts. App1 subsequently restarted again during verification; final verification waited for healthy and the datasource UI loaded successfully. No unexpected MSSQL runtime errors were found in the verification logs; deliberate computed-write rejections were expected.

Deleted only the temporary datasource through the API, then removed its isolated SQL container/test storage and temporary credential file. Existing main and es_demo_logs source configuration matches the pre-test snapshot; both show Loaded in the final UI. No writes to existing business collections, no data reset, and no core source changes. Deployment results are kept separate from the tested archive to preserve its checksum.
