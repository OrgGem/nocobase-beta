# NocoBase OpenID Connect provider

Custom provider for NocoBase 2.2.52+ (v1 and v2 clients). Uses `oidc-provider` 9.12.2 for protocol processing and existing NocoBase authentication for user login. No core or base-plugin changes.

## Install and configure

Use Node.js 22.12+ or 24 and a shared database. Install and enable this plugin before `plugin-idp-oidc-client-manager` 1.1.0. Keep the built-in provider enabled if existing clients or MCP use it.

Set the canonical public URL on **every replica** before enabling:

```dotenv
APP_PUBLIC_ORIGIN=https://nocobase.example.com
# Optional explicit issuer, using exactly the API mount path:
OIDC_PROVIDER_ISSUER=https://nocobase.example.com/api/oidc
```

Use the same stable NocoBase `APP_KEY` on every replica. It protects the provider cookies and derives the encryption key for signing keys, client secrets, sessions and grants. Back up both the database and this key. Changing it without a migration invalidates existing material. Do not expose an internal/proxy origin as issuer. The reverse proxy must preserve the public host and HTTPS scheme. HTTP is allowed only on loopback for development. A non-loopback deployment requires an explicit public origin or issuer.

Run the normal NocoBase upgrade after installation; it creates `oidcProviderStates` and adds `oidcClients.provider` with default `builtin`. Existing client IDs, secrets and issuer assignments are retained. There is no automatic migration of accounts or grants between issuers.

Open **Settings → OIDC applications**, select **Custom OIDC provider**, and register exact redirect URLs and post-logout URLs. Select:

- **Public** for SPA/native applications: token authentication `none`, no secret.
- **Confidential** for a trusted backend: `client_secret_basic` or `client_secret_post`. The generated secret is shown once. Resetting it revokes that client's grants and tokens.

Never put a confidential secret in browser or mobile code. Public native loopback callbacks can opt in to dynamic ports. Both client profiles require Authorization Code + PKCE S256.

## Endpoints

The usual issuer is `https://nocobase.example.com/api/oidc`. Custom `API_BASE_PATH` and NocoBase subapplication paths are included in the published issuer. Discover exact URLs instead of constructing them.

| Path relative to issuer | Purpose |
| --- | --- |
| `/.well-known/openid-configuration` | Discovery |
| `/authorize` | Authorization Code + PKCE |
| `/token` | Code exchange and rotating refresh tokens |
| `/userinfo` | Identity claims using the access token |
| `/jwks` | Public signing keys |
| `/revoke` | Token revocation by the owning client |
| `/introspect` | Introspection by the owning confidential client |
| `/logout` | RP-initiated logout |

Scopes: `openid profile email offline_access`. Ask for `offline_access` with `prompt=consent` to obtain a refresh token. Replace the stored refresh token after each successful refresh. Reuse of an already consumed token revokes its grant family. Clients must serialize refresh attempts.

Public browser requests are allowed only from registered redirect-URI origins. UserInfo permits those origins for both client types. Confidential token exchange belongs on the backend.

ID tokens are signed with persisted RS256 keys. Clients must validate issuer, audience, signature, expiry, state and nonce using a maintained OIDC library. Identify users by `(iss, sub)`. `sub` is the NocoBase user ID; `email_verified` is always false because NocoBase's user record alone does not prove mailbox ownership. UserInfo is a raw standards-shaped JSON object, without NocoBase's `data` envelope.

Access tokens from this issuer authorize UserInfo, not NocoBase data APIs. Do not send the legacy `resource` parameter or request `api`. Existing built-in clients keep their previous API-resource integration.

## Logout semantics

Send `id_token_hint`, the exact registered `post_logout_redirect_uri`, and a fresh `state` to the discovery document's `end_session_endpoint`. The provider validates the callback and uses an XSRF-protected confirmation form. The RP must clear its own session and validate returned state.

RP-initiated logout ends the OP browser session. As with the library's standard offline-access policy, offline refresh grants can survive browser logout. Revoke the current refresh token explicitly at `/revoke` when the application wants to remove offline access as well. NocoBase's own login session is independent and may authenticate the user again on the next interactive request.

Signing out of NocoBase revokes this account's OP states and grants across replicas. Disabling/deleting a custom client, changing its configuration, or resetting its secret revokes its tokens. Other relying parties must handle token rejection; automatic back-channel/front-channel logout notifications are not implemented.

## Storage and limits

State is stored in the NocoBase database, not process memory. Token/code IDs are hashed; sensitive payloads use AES-256-GCM. Conditional database updates enforce one-time consumption across replicas. Signing keys are persisted and elected by a unique constraint at first startup. Expired states are pruned at most hourly during state writes; idle deployments may retain already-invalid expired rows until the next write.

Current lifetimes: codes 60 seconds; interactions 10 minutes; access and ID tokens 1 hour; OP sessions 1 day; refresh tokens/grants 14 days. The provider library applies its refresh/session expiration policy within these limits.

This version implements the integration profile above. It has not been submitted for OpenID conformance certification. It does not implement dynamic registration, client credentials, implicit/hybrid grants, SAML, FAPI, session-check iframes, back-channel/front-channel logout, or an admin signing-key rotation UI. Configure reverse-proxy request limits appropriate to your deployment.

## Local validation and packaging

```powershell
yarn test packages/plugins/plugin-idp-oidc-provider/src/server/__tests__/provider.test.ts --run --single-thread=true
yarn test packages/plugins/plugin-idp-oidc-provider/src/client-v2/__tests__/interaction.test.tsx --run --single-thread=true
yarn nocobase build plugin-idp-oidc-provider --no-dts
# From this plugin directory, after a successful build:
npm pack
```

The HTTP integration tests use an isolated SQLite memory database and actual NocoBase auth, ACL, client manager and provider middleware. Validate the packed plugin with your target database, proxy and browser before production rollout. The build includes the ESM provider and its transitive runtime dependencies so uploaded tarballs do not depend on a global provider installation.
