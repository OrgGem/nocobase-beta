# Portal shared storage and signing — 2026-11-29

Completed at 01:06 +07:00 on both `nocobase-portal` app nodes. Skill Registry is now **0.2.13**; readiness is **ready**, artifact storage is **shared**, and signing is **enabled**.

## Root cause and configuration

Both containers already mounted the same Docker volume, `nocobase-portal_app_storage`, at `/app/nocobase/storage`. The registry had not declared that topology, so readiness reported `process-local` storage and `degraded`. Signing was independently unconfigured; `unsigned` does not itself affect the current readiness status calculation.

A temporary file written under the artifact directory on app1 was read and appended on app2, then read back on app1 and removed. Only after this check, the shared `x-app` Compose configuration was updated to load `.secrets/skill-registry-signing.env` with:

```dotenv
SKILL_REGISTRY_STORAGE_PATH=/app/nocobase/storage/skill-registry
SKILL_REGISTRY_STORAGE_SHARED=true
SKILL_REGISTRY_REQUIRE_DISTRIBUTED_BACKENDS=true
SKILL_REGISTRY_SIGNING_KEY_ID=portal-ed25519-20261129
```

The same file supplies the Ed25519 private/public PEM pair to both replicas. Its contents were not printed or committed. Windows ACLs limit the directory/file to the current operator, SYSTEM and Administrators. It is outside the repository and web-served storage. Compose configuration was validated and the key pair checked before rolling recreation of app1 and app2. Each step waited for three consecutive HTTP 200 responses from `/api/app:getInfo`.

Public-key fingerprint (SHA-256 of SPKI DER):
`2ea182ba3009d663b5f68d60ec46294350bf961e1b403133a1ca0c47b67adb68`.

Keep this deployment key file in restricted operational backups and retain it through container replacement. For rotation, distribute the new active pair consistently and retain previous public keys through `SKILL_REGISTRY_SIGNING_PUBLIC_KEYS`; never generate a new key on every startup. Existing unsigned versions are not retroactively signed.

## Artifact defect found and fixed

The first live signed Markdown publish exposed a separate defect: the ZIP manifest omitted the published version. Its signature could be valid while full artifact verification rejected the manifest/version binding.

Version 0.2.13 puts the requested package name/version into the manifest used by both the ZIP builder and the persisted version record. A regression test first reproduced the failure, then passed after the fix. It creates real ZIPs for two versions of the same Markdown, checks their manifest bindings, verifies signatures, rejects altered envelopes and confirms distinct artifact digests.

The failed synthetic artifact (skill 3, version record 1) was withdrawn through the API, preserving its immutable bytes and audit history. It was the only pre-existing published version found during this check. New successful tests use skills 4 and 5; no production artifact was rewritten.

## Verification

- All **184 server tests in 24 files** passed for Skill Registry, including readiness, signing and the new artifact regression. Server tests ran sequentially.
- The four-plugin strict source typecheck still reports **0 diagnostics across 339 source roots**.
- ESLint with `--fix` passed on changed source/test files; build and npm pack succeeded with client v1/v2, server, locale and externalVersion outputs checked.
- App1 updated through the plugin manager, followed by a rolling app2 restart. Both load 0.2.13. Installed Markdown service bundle SHA-256 on both nodes: `1bb2713355d5f1828e350be371d631c1c6ed1a6a6acbe1f528ccfe1df37b3cb2`.
- A real envelope signed with app1's configured service verified on app2. Altered content and an unknown key ID were rejected. Both nodes exposed the same public fingerprint.

The authenticated API was routed explicitly to each node with temporary Nginx routing. Both returned:

```json
{
  "ready": true,
  "status": "ready",
  "checks": {
    "database": "ready",
    "artifactStorage": "ready",
    "artifactStorageScope": "shared",
    "operationLocks": "shared",
    "rateLimiter": "ready",
    "rateLimitScope": "shared",
    "distributedRateLimit": "required",
    "signing": "enabled"
  }
}
```

| Published through | Private skill | Version record | Verified through |
| --- | --- | --- | --- |
| app1 (`172.18.0.4:13000`) | 4 | 2 (`1.0.0`) | app1 and app2: HTTP 200, `signatureVerified: true` |
| app2 (`172.18.0.6:13000`) | 5 | 3 (`1.0.0`) | app2 and app1: HTTP 200, `signatureVerified: true` |

Each verification also checked the ZIP bytes, manifest digest and persisted version binding. Anonymous verification returned 401 on both nodes. The fixtures remain private under `portal-signing-test`; no skill was installed into an Agent or executed. The native Markdown UI loaded through each node and displayed the correct content and published `1.0.0` version in the detail drawer.

The final approximately four-minute log window after the plugin update contained no registry maintenance failures, skipped maintenance, signature errors or artifact-binding errors. Both containers were healthy. This was a bounded functional test, not a load/soak test.

## Backup and cleanup

Pre-change database dump, Compose/Nginx files, the old plugin archive, public key metadata and final logs are in:
`C:/Users/Gem/nocobase-portal/backup-registry-signing-20261129/`.

The persistent signing file remains at:
`C:/Users/Gem/nocobase-portal/.secrets/skill-registry-signing.env`.

Nginx was restored byte-for-byte to SHA-256 `3BDCAE2DE57794041090471032D7C1A01FA66C02A7DE46C169A0572B6E879F5A`; only the intended Compose `env_file` change persists. The served test harness and its browser tab were removed, and its URL returned 404. The load-balanced API returned 200. No commit or push was made; unrelated working-tree changes were preserved.
