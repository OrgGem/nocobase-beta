# plugin-oidc-auth

OpenID Connect authentication provider. Based on original NocoBase OIDC plugin with added features:

 - **RP-Initiated Logout** - uses `end_session_endpoint` to logout from issuer when logging out of NocoBase
 - **Updates user record on login** - updates mapped user fields from validated ID-token and UserInfo claims
 - **Ability to configure any mapped field in users collection**

## Client authentication

Use **Public client (none, PKCE)** for clients registered by `plugin-idp-oidc-client-manager`. A secret is not sent in this mode, even if an older configuration retained one. Authorization Code flow always uses PKCE S256, state, and nonce.

Confidential clients can continue using `client_secret_basic` or `client_secret_post`, both of which require a secret. Existing configurations without an explicit authentication method retain `client_secret_basic`.

Select **Standard OpenID Connect** for normal providers. The plugin validates the ID token and obtains additional claims from UserInfo; failures are not silently ignored. Existing configurations retain this behavior.

Select **NocoBase IdP** when the issuer uses the stock `@nocobase/plugin-idp-oauth`. Use `openid profile email`. This profile explicitly requests the issuer's API resource at authorization and code exchange, validates the ID-token signature using JWKS, and derives identity from `iss` + `sub`. It skips UserInfo because resource-bound access tokens cannot call that endpoint. The `api` scope is unnecessary for sign-in. No core plugin changes are required.

## Link an existing account with automatic signup off

For **Standard OpenID Connect**, select **Email** under **Use this field to bind the user** and enable **Bind existing users by email**. Leave **Sign up automatically when the user does not exist** off. The provider must return `email` and the boolean `email_verified: true` for that address. Any configured **Trusted email domains** still apply. A mapped field or username cannot establish email ownership.

On the next successful login, the plugin looks up the issuer and subject for this authenticator. If the link is missing, it matches the verified email against local accounts, ignoring case and surrounding spaces. Exactly one matching account is required. The plugin inserts the missing `usersAuthenticators` row and keeps the local user ID, roles and profile. This works for manually created users and for users whose link was removed. No database migration or manual insert is needed.

The plugin rejects ambiguous matches and conflicting links. It creates no account when automatic signup is off. Subsequent logins use the existing issuer and subject without needing a fresh email claim and continue normal profile synchronization. An email change requires verification and must respect the domain policy and account ownership.

For troubleshooting, look for `OIDC account linking declined` in the application logs. The reason distinguishes a missing claim, an unverified address, a disallowed domain, disabled linking, no match, an ambiguous match and an identity conflict. The plugin omits email addresses, subjects and tokens from these diagnostics.

The **NocoBase IdP** profile ignores `email_verified` because the stock provider infers it from email presence. Consequently, it never uses that claim to automatically link an existing local account. Existing issuer/subject links still work, and auto-signup can provision a new account when there is no email collision. The upstream provider's claims remain unchanged for other applications.
