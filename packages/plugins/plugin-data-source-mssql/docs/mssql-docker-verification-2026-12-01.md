# MSSQL 2.0.17 Docker deployment verification

Historical report: the stale computed update response observed below was subsequently fixed and verified in [MSSQL 2.0.18](mssql-docker-verification-2.0.18.md).

Verified on 2026-12-01 (Asia/Bangkok) against the existing `nocobase-portal` stack, NocoBase 2.2.52.

## Deployment

- Package SHA-256: `ed822035e75f2d1daa8a5e874455dbaf3f0664f714a1a278e07323c0bbd548dd`.
- Updated the existing, enabled MSSQL plugin from 2.0.14 to 2.0.17 in the shared `app_storage` volume.
- `pm add` returned success through IPC without updating the files; `yarn pm pull /tmp/plugin-data-source-mssql-2.0.17.tgz` installed the verified archive successfully.
- Restarted app2, waited for healthy, then restarted app1 and waited for healthy. Both nodes report plugin 2.0.17, matching compiled decimal support, and the packaged integration test/report. The plugin registry records enabled version 2.0.17.
- Both client bundles return HTTP 200: v1 21,608 bytes; v2 33,348 bytes.
- No core source changes or manual changes to existing application data/schema were made. Other tasks were also restarting the stack during verification; browser verification was repeated after recovery.

Rollback material is saved in `C:/Users/Gem/nocobase-portal/backup-mssql-2.0.17-20261201-014931/`:

- `database.dump`: PostgreSQL custom-format backup, 8,573,350 bytes.
- `app-storage.tgz`: shared storage backup, 872,759,977 bytes.
- `plugin-data-source-mssql-2.0.14-backup.tgz`: previous plugin directory, 10,367,909 bytes.

## Real HTTP API checks

Used an existing admin API credential without creating or changing credentials. Created an isolated SQL Server 2019 container and a temporary datasource/table. Permission changes were restricted to that temporary datasource and removed with it.

| Check | Result |
| --- | --- |
| Create/load temporary MSSQL datasource | HTTP 200 |
| Read without an authenticated user | HTTP 401 |
| Read before granting access to the test datasource | HTTP 403 |
| Read with test-source access | HTTP 200; exact `999999999999999999999999999999.12345678` and `0.00000000000000000000000000000000000001` strings |
| Create a negative 38-digit decimal | HTTP 200; input and returned amount match exactly |
| Column metadata | DECIMAL(38,8), NUMERIC(38,38), DECIMAL(19,4), computed DECIMAL(28,4) correct |
| Explicit computed-column update | HTTP 400, `Computed columns cannot be written: total` |
| Explicit computed-column create | HTTP 400 with the same guard |
| Update base quantity | HTTP 200; a subsequent read returns correctly recomputed `49.3824` |
| UI metadata save | Persisted title change; `mssqlComputed`, `readOnly`, and `x-read-pretty` remain true |

**Observed limitation:** updating `qty` from 3 to 4 returns the new quantity but the previous computed `total` (`37.0368`) in the update response. A subsequent read returns `49.3824`, as stored by SQL Server. Clients must refetch after updating base columns when displaying computed values. This deployment did not change that response behavior.

## Browser verification

Used the authenticated portal at `https://portal.gems.id.vn` and the legacy settings UI. The temporary datasource showed **Loaded**, the imported collection and fields opened, and decimal precision/scale appeared as 38/8 and computed precision/scale as 28/4 in disabled physical-schema controls. Changed the temporary computed field's display label, submitted it successfully, and verified the persisted metadata and protection through the API.

Browser logs contained an initial localhost SSO 401, an earlier settings-navigation 400, and a transient 503 during concurrent stack restarts. Verification after recovery succeeded; no new MSSQL-specific browser/module-load error was observed. Server logs include the expected computed-write rejection errors from negative tests. Modern v2 bundle delivery was checked via HTTP; the interactive settings workflow above exercised v1.

## Cleanup and existing-data checks

Deleted only the temporary datasource through the API (HTTP 200), then removed its isolated SQL Server container. Compared the existing `main` and `es_demo_logs` datasource keys, types, enabled states and connection options with the pre-test snapshot: unchanged. The final browser list contains those two original sources, both **Loaded**. Both application nodes are healthy. No writes were issued against existing business collections, and no new persistent API credentials remain.
