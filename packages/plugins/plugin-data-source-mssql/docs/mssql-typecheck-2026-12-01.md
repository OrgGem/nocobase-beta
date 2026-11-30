# MSSQL typecheck repair

Verified on 2026-12-01 (Asia/Bangkok) against the NocoBase 2.2.52 workspace. This follow-up changes the plugin source; the previously deployed 2.0.18 archive remains the artifact documented in the deployment report.

## Scope and changes

The initial semantic check found 22 MSSQL diagnostics, all in server source. The check now reports **zero MSSQL source diagnostics**, covering server, legacy client and client-v2.

- Use the collection's declared options type instead of widening it to `{}`; return the removed collection as required by `SequelizeCollectionManager`.
- Use `IDatabaseOptions['logger']` for logger inputs. Only call `warn` on a logger instance that exposes that method; logger configuration objects remain valid database options.
- Declare the private query-option Symbol keys explicitly alongside NocoBase `FindOptions`, and model Sequelize's runtime `primaryKeyField` locally.
- Accept Sequelize's string data-type representation while retaining the existing conservative fallback for deferred joins.
- Type collection-name sets as strings and supply the physical table name when rebuilding a previous collection definition after a failure.

No core source, dependency manifest, lockfile or installed dependency was changed for these repairs. No `@ts-ignore`, `@ts-nocheck`, stub declarations, or replacement core types were added.

## Reproduce the semantic check

From the repository root:

```powershell
npm exec --yes --package=typescript@5.9.3 -- tsc -p packages/plugins/plugin-data-source-mssql/tsconfig.typecheck.json --pretty false
```

The plugin configuration extends the workspace compiler options and path mappings, with `noEmit`. Its roots are production `.ts`/`.tsx` source; test fixtures under `__tests__` are excluded from this semantic check and exercised by Vitest instead. Imported core source is still checked; it is not stubbed or suppressed.

The command still exits 2 because of four diagnostics outside this plugin:

| Core file | Diagnostic |
| --- | --- |
| `packages/core/actions/src/actions/compound-action.ts:37` | TS2322: repository union does not satisfy Repository |
| `packages/core/auth/src/auth-manager.ts:264` | TS2345: Buffer / ArrayBufferView incompatibility |
| `packages/core/client/src/schema-component/antd/variable/TextArea.tsx:423` | TS2322: sanitizer transformer may omit required tagName |
| `packages/core/client/src/schema-settings/DataTemplates/FormDataTemplates.tsx:70` | TS2872: expression is always truthy |

The workspace's installed TypeScript 5.1.3 stops earlier with three parse errors in `node_modules/@types/sanitize-html/index.d.ts:1`, before a useful semantic check can complete. TypeScript 5.9.3 was invoked through npm exec without upgrading the workspace compiler or changing dependencies. These remaining external errors are deliberately left for a separate core/dependency task; this is not a claim that the whole workspace typechecks cleanly.

## Regression validation

ESLint `--fix` passed on all seven touched TypeScript files. Regression tests now use a real NocoBase logger, cover plain logger configuration with benchmark forwarding, and assert that removing a collection returns the collection and removes it from the manager. The lifecycle fixture now implements the real collection contract's `tableName()` method, preserving the physical table name even when its metadata is updated. Existing lifecycle assertions remain unchanged.

The final sequential run passed **221 tests in 19 files** in 143.33 seconds:

```powershell
yarn test packages/plugins/plugin-data-source-mssql --run --reporter=dot
```

`MSSQL_INTEGRATION=1` and the documented `MSSQL_TEST_*` variables enabled all **15 real SQL Server 2019 tests**. The test used an isolated disposable SQL Server container, including exact decimal, precision/scale, computed-write protection and fresh update responses. Temporary databases were dropped by test teardown; the test container, its test storage and the temporary credential file were removed after verification. Existing application containers and business data were not changed.
