# Crypto Toolkit

## Workflow AES node (1.1.0)

Enable NocoBase Workflow and Crypto Toolkit. In either workflow canvas (v1 or v2), add **Extended → Crypto Toolkit: AES** (`crypto-toolkit`). The existing key, file-operation and certificate pages remain available when Workflow is disabled.

1. Choose **Encrypt** or **Decrypt**. AES-256-GCM is the default.
2. Choose a key source:
   - **Crypto Toolkit key**: enter the name of an enabled own `aes-256` key with `encrypt` or `both` purpose. Its managed secret is decoded as a 32-byte base64 key. Select an AES-256 algorithm.
   - **Environment variable**: enter the variable name, such as `PARTNER_AES_KEY`. Database-backed NocoBase environment variables and process environment variables are supported. Choose the actual secret encoding: base64 (default), hex, or UTF-8. The decoded raw key must have 16, 24 or 32 bytes for AES-128, AES-192 or AES-256 respectively. **SHA-256 (compatibility)** hashes the UTF-8 secret and truncates to the required key length, matching the reference plugin; it is not a password KDF.
3. Input may be text or a workflow expression, for example `{{$context.payload}}`. Objects and JSON primitives are serialized before encryption. Empty text, `0`, `false` and `null` are valid inputs. The key reference can also be a workflow expression that resolves to a **name**, never a literal secret.
4. Downstream nodes read `{{$jobsMapByNodeKey.<nodeKey>}}`. Decrypt automatically parses valid JSON unless **Auto-parse JSON** is disabled. Object fields can be accessed with a path such as `{{$jobsMapByNodeKey.<nodeKey>.orderId}}`.
5. The node supports the canvas **Test** action with concrete input and a concrete server-side key name. During execution, expressions are resolved by the workflow processor.

No secret key value is saved in the node configuration or returned in errors. Workflow editors can use the selected server-side keys, so grant workflow configuration/test access only to trusted administrators. Plaintext inputs and decrypted results follow normal NocoBase workflow history/logging behavior; this node does not provide encrypted execution history.

### Wire compatibility

Supported algorithms: AES-256-GCM, AES-128-GCM, AES-256-CBC, AES-192-CBC, AES-128-CBC. Each part is base64 or hex encoded:

| Algorithm | Encryption output | Accepted decryption input |
| --- | --- | --- |
| GCM | `iv:tag:ciphertext` | Same; IV is 12 bytes and authentication tag is 16 bytes |
| CBC | `iv:ciphertext` | Same, or encoded binary `IV || ciphertext`; IV is 16 bytes |

A fresh random IV is generated for every encryption. CBC uses PKCS padding and does not authenticate messages; use GCM for new integrations. The plaintext limit is 1 MiB; decryption allows the corresponding encoding/container overhead. Invalid configuration, malformed ciphertext, missing keys and authentication failures return an error job and stop downstream execution.

This workflow wire format is distinct from the toolkit file-operation `NCB1` container and API-manager JSON envelopes. It does not automatically migrate nodes saved by a separately installed `plugin-workflow-crypto` plugin; that plugin's `crypto` type is left untouched. RSA/PGP file operations and gateway APIs are unchanged; this workflow node is scoped to AES.

### Reference and review

The workflow contract and wire formats were reviewed against [Albert-mah/plugin-workflow-crypto](https://github.com/Albert-mah/plugin-workflow-crypto/tree/c71ae728792e8a1cbb91bdb30e2f7bf8ece72325), particularly its server/client `CryptoInstruction` implementations. The new implementation uses this repository's existing AES-256-GCM primitives and dual-canvas contracts.

Review findings addressed here:

- Crypto Toolkit had no server or client workflow instruction registrations.
- The reference has a legacy client only; this fork needs an independent v2 form/registration as well.
- Reference UI/server defaults differ for raw/hash key processing; one shared defaults object now serves both clients and server.
- Truthiness checks in the reference reject valid empty/falsy inputs; input presence and ciphertext type are checked explicitly here.
- Algorithms, encodings, IVs, complete 16-byte GCM tags, key ownership/purpose and enabled state are validated before use.
- Raw secrets and native exception text are kept out of node configuration/error results.

Validation includes real workflow-processor encrypt/decrypt/output execution, error propagation, external-format fixtures, tamper detection, boundary sizes, client registration and form persistence. Docker UI/API verification is a separate deployment step requiring approval under this checkout's local rules.

Local verification for 1.1.0: 162 server tests passed, 4 client tests passed, and 3 existing PGP gateway tests remain explicitly skipped for the pre-existing OpenPGP/Node 24 issue. ESLint passed; both client bundles and the server build passed with `--no-dts`. Full typechecking is not clean: existing plugin errors remain in storage selection, lock-manager typing, gateway/key helpers and PGP/SSH/certificate typings, alongside workspace declaration issues. The new workflow files have no diagnostics when checked against the workspace source aliases with TypeScript 5.9.3.
