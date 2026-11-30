# MSSQL 2.0.18 Docker verification

Verified on 2026-12-01 (Asia/Bangkok) against the existing `nocobase-portal` Docker stack running NocoBase 2.2.52.

## Package and deployment

- Package: `plugin-data-source-mssql-2.0.18.tgz`.
- SHA-256: `e1d65f3c196aa761e0e7646efde8ddc5f699f358c103641e4c8eb0ef97cd77d8`.
- Named build and npm pack succeeded. Archive inspection found no errors; it includes the 15-test live integration suite and `docs/mssql-computed-response-2.0.18.md`.
- All **220 tests in 19 files passed**, including the SQL Server 2019 integration tests. See the packaged computed-response report for coverage and the workspace TypeScript/declaration limitations.
- Installed using `yarn pm pull /tmp/plugin-data-source-mssql-2.0.18.tgz` after checking the transferred archive hash.
- Restarted app2, waited for healthy, then restarted app1 and waited for healthy. Both nodes report version 2.0.18; the application plugin registry records enabled version 2.0.18.
- Deployed `mssql-decimal.js` SHA-256 matches the build: `7df7d8b1f4a9033b3d11345525eada36766a3aa811f85cbb54e310ee589bf8e1`.
- Both client bundles return HTTP 200: legacy client 21,608 bytes; client-v2 33,348 bytes.

Rollback material was created before installation under `C:/Users/Gem/nocobase-portal/backup-mssql-2.0.18-20261201-022354/`:

- `database.dump`: PostgreSQL custom-format backup, 21,217,678 bytes; archive listing readable.
- `app-storage.tgz`: shared storage backup, 873,547,286 bytes; full archive listing passed.
- `plugin-2.0.17.tgz`: previous plugin directory, 10,381,254 bytes.

## Real HTTP API

Used an existing admin API key without creating or changing credentials. Created an isolated SQL Server 2019 container, database and temporary datasource. Permissions were scoped to that datasource only.

| Check | Observed result |
| --- | --- |
| Unauthenticated read | HTTP 401 |
| Read before granting test-source permissions | HTTP 403 |
| Create exact negative DECIMAL(38,8) | HTTP 200, exact input string preserved |
| Decimal metadata | precision 38, scale 8 |
| Computed metadata | precision 28, scale 4, computed and readOnly true |
| Create quantity 3 at price 12.3456 | computed total `37.0368` |
| Update quantity to 4 | HTTP 200, **update response total `49.3824` immediately**, decimal string unchanged |
| Subsequent read | same total `49.3824` |
| Explicit computed update/create | HTTP 400, `Computed columns cannot be written: total` |
| Direct API on app1, quantity 5 | HTTP 200, response total `61.7280`, version 2.0.18 |
| Direct API on app2, quantity 6 | HTTP 200, response total `74.0736`, version 2.0.18 |

Representative update response:

```json
{
  "data": [{
    "id": 2,
    "amount": "-999999999999999999999999999999.12345678",
    "tiny": "0.00000000000000000000000000000000000001",
    "qty": 4,
    "price": "12.3456",
    "total": "49.3824"
  }]
}
```

## UI and cleanup

In the authenticated portal's legacy datasource settings, the temporary datasource showed Loaded. Opened its imported collection and computed-field form, confirmed precision/scale 28/4 in disabled controls, saved a temporary display-label change and reopened the form to verify persistence. API confirmation showed computed, readOnly and x-read-pretty protections remained true. No browser console errors were captured in this verification tab. Client-v2 was checked for bundle delivery; the interactive settings workflow exercised the legacy client.

Removed the temporary datasource through the API (HTTP 200), then removed the identity-checked isolated SQL Server container and its test storage. Removed the temporary SQL credential and datasource snapshot files. Existing `main` and `es_demo_logs` datasource keys, types, enabled states and options match the pre-test snapshot; both appear Loaded in the final UI. Both application nodes remain healthy.

Application logs during verification contain only the expected computed-write rejection errors for this MSSQL test, with no unexpected MSSQL runtime errors. No writes were issued to existing business collections, no existing schema/data was migrated or reset, and no NocoBase core source was modified. This report is separate from the deployed archive so the verified package hash remains unchanged.
