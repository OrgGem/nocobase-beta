# Live OIDC acceptance — 2026-12-01

Target: `https://portal.gems.id.vn/`, Docker stack `nocobase-portal`, NocoBase `2.2.52`.

Installed packages: `plugin-idp-oidc-provider@1.0.0` and `plugin-idp-oidc-client-manager@1.1.0`.
Issuer: `https://portal.gems.id.vn/api/oidc`.

## Method

Used the existing signed-in Chrome/NocoBase session. Created temporary applications through the client manager UI, followed real browser authorization and consent screens, and received callbacks on a temporary listener bound to `127.0.0.1:8766`. The callback application exchanged codes and called the public HTTPS token, JWKS, UserInfo and revocation endpoints. It verified signatures with Node.js crypto and retained tokens only in process memory.

This exercised reuse of the existing NocoBase sign-in; it did not test entering a new password or signing in again at the upstream identity provider. No NocoBase session token was exported to the test application.

## Results

| Live check | Public / none | Confidential / Basic | Confidential / POST |
| --- | --- | --- | --- |
| Browser session bridge and explicit consent | PASS | PASS | PASS |
| Callback state validation | PASS | PASS | PASS |
| Authorization Code with S256 PKCE | PASS | PASS | PASS |
| Access token, ID token and refresh token issuance | PASS | PASS | PASS |
| RS256 signature verified against published JWKS | PASS | PASS | PASS |
| ID token issuer, audience, nonce and expiration | PASS | PASS | PASS |
| UserInfo subject matches ID token subject | PASS | PASS | PASS |
| Refresh token rotation | PASS | PASS | PASS |
| Incorrect client secret returns 401 invalid_client | N/A | PASS | PASS |
| Browser RP-initiated logout and callback state | PASS | PASS | PASS |
| Consented offline refresh after OP logout | PASS | PASS | PASS |
| Access token revocation; subsequent UserInfo returns 401 | PASS | PASS | PASS |
| Refresh replay rejected and successor refresh invalidated | PASS | PASS | PASS |
| Authorization code reuse rejected | PASS | PASS | PASS |
| Silent authorization after logout returns login_required | PASS | PASS | PASS |

Additional live checks passed:

- Discovery returns the configured HTTPS issuer and endpoints.
- Anonymous client-manager and provider-state collection requests are rejected (401 in the final checks).
- An unregistered redirect URI returns 400 without redirecting to that URI.
- A request without PKCE returns `invalid_request` at the registered callback.
- The public token endpoint accepts the registered loopback Origin for protocol processing; an unregistered Origin returns `invalid_request` with an origin-policy rejection. The surrounding NocoBase CORS middleware still reflects the Origin header on that error response, so this check validates provider request rejection, not absence of that header.
- Client manager UI creates public/confidential applications, shows the generated confidential secret once, persists a change from Basic to POST authentication, and deletes both applications.
- Both application replicas are healthy at the final runtime check. The final 15-minute log sample contains successful OIDC responses on both replicas and no OIDC response status >= 500. This is not a claim that unrelated application/startup logs are error-free.

## Observations and limits

An initial test attempted code replay before refresh. Code replay revoked its grant, so the subsequent refresh correctly failed. The final scenarios run destructive replay checks after the normal token/logout checks.

One public offline-refresh check was interrupted while application nodes were being recreated and gateway startup/maintenance responses were present. Retrying after the nodes became healthy passed. Basic and POST scenarios subsequently passed through the same public endpoint. No product source changes were needed during this acceptance run.

RP-initiated logout clears the custom provider's OP browser session. It does not sign the user out of NocoBase or an upstream identity provider. Explicitly consented `offline_access` remains usable until expiry/revocation; the live tests verified both survival after logout and explicit revocation/replay handling. This is functional acceptance, not OpenID conformance certification or a back-channel logout test.

Minor UI observations: the Provider table column wraps excessively at the tested window width, and the interaction page retains the browser title `Loading...` after rendering consent. These did not block the tested flows.

## Cleanup

Deleted `codex-oidc-acceptance-20261201` and `codex-oidc-conf-20261201` through the client manager. Reloaded the list and verified `No data`. Requests using either deleted client subsequently return `invalid_client`. Stopped the local callback listener and discarded its in-memory token/secret state. The user's NocoBase session remains signed in.

No core/base-plugin source changes were made for deployment or this acceptance run.
