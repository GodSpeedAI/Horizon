# Remote

## Overview

The phone remote: a second, loopback-only HTTP listener inside the cockpit process that serves two
server-rendered phone pages and a JSON + server-sent-events API, authenticated by a WebAuthn passkey.
It is an authentication and transport boundary, not an authority: every decision is executed through
the same application callbacks the cockpit uses, passed in as `RemoteDeps`, and this directory decides
nothing about what is permitted `[server.ts:RemoteDeps]`.

Trust is carried by three short-lived records rather than by a stored password: a single-use pairing
secret (five minutes, in memory), a per-request WebAuthn challenge (two minutes, in memory), and a
12-hour durable session (in the shared identity service, bound to a device id). Bumping the pairing
generation revokes every phone link, credential and session at once `[pairing.ts:Pairing]`
`[sessions.ts:sessionCookie]`.

WebAuthn verification and CBOR are the canonical implementations in `@godspeedai/cognate-identity`
(#141 S1 — the local copies were deleted); `pairing.ts` here is Horizon's thin generation wrapper
over the canonical pairing. `settings.ts` reads the environment variables that configure the listener;
`enrollment.ts` holds a registration for controller (or operator) authorization; `panel.ts` renders
the desktop-side panel; `phone.ts` renders the phone pages; `server.ts` routes. `vendor/` holds the
vendored QR encoder.

## Interface

- `server.ts`: `REMOTE_SCHEMA = "horizon.remote/1"` `[server.ts:REMOTE_SCHEMA]`; `RemoteDeps` — the
  reads and write paths the listener borrows from the application (`workspace`, `chrome`, `position`,
  `approvalIntent`, `resolveApproval`, `commitAction`, `settle`, `openCase` — the keeper-only
  case-open delegation; the same-named local Horizon writer was retired in #227, so a phone open
  never writes a local case record and never falls back to one when the keeper is absent)
  `[server.ts:RemoteDeps]`; `RemoteStatus`
  (`state: "off" | "waiting" | "expired" | "connected" | "restoring"`, `generation`, `expires_at`,
  `device`, `public_url`, `reachable`) `[server.ts:RemoteStatus]`; `labelOf(userAgent)`
  `[server.ts:labelOf]`; `RemoteController` with `start`, `refresh`, `stop`, `status`, `pairingLink`,
  `pairingExpiry`, `checkReachable`, `handle`, and getters `listening`, `origin`, `rpId`
  `[server.ts:RemoteController]`.
- `pairing.ts`: Horizon's generation/panel-secret wrapper over the canonical pairing.
  `PAIRING_TTL_MS = 5 * 60_000`, `CHALLENGE_TTL_MS = 2 * 60_000` (re-exported from the canonical
  package) `[pairing.ts:PAIRING_TTL_MS]`; `ChallengeKind = "register" | "auth"`;
  `RedeemResult` `[pairing.ts:RedeemResult]`; `Pairing` with `generation`, `isEnabled`,
  `start(now, generation, subject)`, `invite`, `refresh`, `stop`, `current`, `redeem`,
  `issueChallenge`, `takeChallenge` `[pairing.ts:Pairing]`.
- `sessions.ts`: `SESSION_TTL_MS` (the identity service default, 12h) `[sessions.ts:SESSION_TTL_MS]`,
  `COOKIE_NAME = "__Host-hz_remote"` `[sessions.ts:COOKIE_NAME]`; `sessionCookie`, `clearedCookie`,
  `cookieOf` `[sessions.ts:sessionCookie]` `[sessions.ts:cookieOf]`. Sessions themselves are durable
  records in the identity service; there is no local `Sessions` store.
- WebAuthn and CBOR come from `@godspeedai/cognate-identity`: `WebAuthnError`, `VerifiedRegistration`,
  `newChallenge`, `b64url`, `fromB64url`, `equalBytes`, `registrationOptions`, `assertionOptions`,
  `verifyRegistration`, `verifyAssertion`, `decodeCbor`, `decodeCborAt`, `CborError` — re-exported by
  the package, with `rpName` supplied by the caller (`"Horizon"`).
- `enrollment.ts`: `EnrollmentAuthority` with `request`, `waiting`, `authorize`, `commit`, `endWaiting`;
  an operator-role authorizer is recorded as `authorizer_role: "operator"` on the approval (#141 S3b).
- `workbench-proxy.ts`: `stripWorkbenchPrefix(pathname)`, `proxyWorkbenchRequest(request, config, server?)`
  and the websocket bridge (`openWorkbenchSocket`, `workbenchSocketMessage`, `closeWorkbenchSocket`)
  for the operator-only `/workbench` mount (#141 S5); `RemoteDeps.workbench` names the loopback
  target and the at-request-time token reader, `RemoteDeps.beginDeviceDecide` /
  `executeDeviceDecide` / `decideCards` are the device P2 decide seams (#141 S4).
- `settings.ts`: `RemoteSettings` `[settings.ts:RemoteSettings]`; `REMOTE_DEFAULT_PORT = 4320`
  `[settings.ts:REMOTE_DEFAULT_PORT]`; `remoteSettings(env)` `[settings.ts:remoteSettings]`;
  `publicOriginOf(raw)` `[settings.ts:publicOriginOf]`.
- `panel.ts`: `qrSvg(text)` `[panel.ts:qrSvg]`; `PanelInput` = `{ status, link, nonce, now }`
  `[panel.ts:PanelInput]`; `remotePanelPage(input)` `[panel.ts:remotePanelPage]`.
- `phone.ts`: `phonePage(nonce)` `[phone.ts:phonePage]`; `pairPage(nonce)` `[phone.ts:pairPage]`.
- Consumed by `../app.ts`, which constructs `RemoteController` from `remoteSettings(process.env)` and
  renders `remotePanelPage` into its remote panel.
- Subdirectories: `vendor/` — see `./vendor/EGM.md`.

## Invariants

- The listener binds loopback only and rejects a Host header that is not this remote
  `[server.ts:RemoteController]` `[server.ts:allowedHosts]`; a POST must also carry an `Origin` equal to
  the controller's own origin `[server.ts:route]`. The cockpit's Host allowlist is deliberately not
  reused.
- Authentication is layered and fails closed: `pairing.isEnabled` false yields `409 remote_off`, no
  session yields `401 not_signed_in`, and only `/m/api/pair/redeem`, `/m/api/pair/finish`,
  `/m/api/auth/options`, `/m/api/auth/finish`, `/m/api/signout`, `/m/api/bootstrap/redeem` and
  `/m/api/bootstrap/finish` are reachable before a session exists `[server.ts:route]`
  `[server.ts:authenticated]`.
- A session is honoured only while its durable identity record is active and unexpired and its device
  is the live device of the current generation. `stop` and `refresh` bump the generation and revoke
  stored phone devices (operator-role credentials survive, above) `[server.ts:stop]`
  `[server.ts:refresh]`.
- Only one phone controller exists at a time: completing a pairing revokes every live phone device
  and drops their sessions; operator-role credentials are kept `[server.ts:route]`.
- The pairing secret is single use and single-step: `redeem` compares the SHA-256 verifier and consumes
  it in the same synchronous call, so two concurrent redemptions cannot both succeed
  `[pairing.ts:redeem]`. Only the verifier is retained for comparison; the plain secret exists so the
  desktop panel can redisplay the same link until it is redeemed, expires or is replaced
  `[pairing.ts:current]`.
- Pairing secrets must match `^[A-Za-z0-9_-]{43}$` before any comparison, and a dead secret reports
  whether it was already `used` or has `expired` rather than collapsing to `invalid`
  `[pairing.ts:redeem]`.
- A challenge ticket is removed by `takeChallenge` whether or not verification succeeds, and is only
  returned if its kind and generation match and it has not expired `[pairing.ts:takeChallenge]`;
  expired tickets are purged on every issue `[pairing.ts:issueChallenge]`.
- A restart restores the generation exactly from a still-active phone device row (#141 S2/R6):
  `start` takes that generation, so a phone paired before a restart stays paired and its durable
  session survives; a fresh pairing link is still issued. With no active phone it starts above every
  stored generation, and revoked rows stay revoked either way `[server.ts:start]`.
- Registration accepts attestation `"none"` only, with an empty `attStmt`, and requires both user
  presence and user verification (canonical `verifyRegistration` in `@godspeedai/cognate-identity`).
  Only ES256, EdDSA and RS256 keys whose CBOR map carries the matching curve and coordinate lengths
  are accepted. Client data must name the expected type, the exact base64url challenge and the
  expected origin, and must not be a cross-origin ceremony; authenticator data must hash the RP ID.
- Assertion replay and cloning are refused: the sign count must rise whenever either side is non-zero
  (canonical `verifyAssertion`), and the asserted credential id must equal the stored device's
  `[server.ts:route]`.
- The canonical CBOR decoder accepts a fixed subset — integers, byte and text strings, arrays, maps,
  `false`, `true`, `null` — and refuses tags, floats, indefinite lengths, duplicate map keys, integers
  beyond `Number.MAX_SAFE_INTEGER` and nesting deeper than 16 levels.
- Operator-role credentials (#141 S3) live in the same ledger with `role: "operator"` (old rows
  default to `"device"`). Refresh and stop revoke phone devices only; operator passkeys survive them.
  With no phone controller, an operator passkey authorizes the first phone enrolment through the same
  digest-and-proof path (`pair/pending` + `pair/authorize` only); production phone enrolment is still
  refused without a wired P3 authority (R9).
- Device P2 decide (#141 S4, R1/R2): `decide/start` resolves the named card server-side to
  `device.lesson.decide` or `device.case.task.complete` only — every P3/settlement card refuses
  `wrong_op_class` before a pending record exists — and opens a pending-proof record over the digest
  of card, choice, preview, records and reason. The passkey challenge is derived from that digest
  plus the pending id, so two starts with equal digests never share a challenge. `decide/finish`
  re-resolves the session and ownership inside its serial queue (a replacement phone receives
  neither the recorded result nor a proof path), re-checks expiry at queue time, verifies canonical
  `verifyAssertion` (UP+UV required, sign count must rise) over the bound challenge, confirms once
  by compare-and-swap, and executes once through the application's shared decide executor running
  on the desk's panel queue, which consumes the confirmation before the effect; the recorded
  outcome replays to a retry with no second dispatch. A confirmed-but-undispatched request (sign-
  count write failure) and an applied-but-unrecorded outcome both resume/reconcile on retry of the
  same finish instead of stranding the pending id, and an outcome that cannot be recorded is
  answered 503, never as a durable result. Deciding audits are best-effort: a saved pending or
  outcome is never hidden behind 500 `[server.ts:decideStart]` `[server.ts:decideFinish]`.
- The `/workbench` proxy (#141 S5, R4) is mounted on this listener only, behind the ledger-role
  gate: an operator-role session is forwarded to the loopback workshop with the prefix stripped,
  Host rewritten, Origin and the Horizon cookie dropped, and Authorization overwritten with the
  workshop key read at request time; a device-role session is refused `forbidden_workbench` on
  every path before proxying and an absent session is 401. Websocket upgrades bridge only for
  `/terminal/stream` and `/browser/stream` (Bun server upgrade + client bridge) and are bound to
  the authorizing operator session — expiry timer, revocation poll and a per-message liveness
  check close both sides when it ends; other upgrades refuse closed
  `[server.ts:workbenchRequest]` `[workbench-proxy.ts:proxyWorkbenchRequest]`. The SSE tick's
  change marker includes a cheap local decide-cards signal (proposed lessons, active holds,
  decision-audit tail) so card changes reach an open phone without rereading every case
  `[server.ts:events]`.
- Requests carry a cap: JSON bodies must be `application/json` and at most 16 KiB
  `[server.ts:bodyOf]`; commands must carry a UUID `command_id` and are deduplicated per session, so a
  retry returns the recorded payload instead of repeating a write `[server.ts:command]`.
- A commit is refused when the phone's frame does not match the live frame (`stale_surface`) or when
  the action is no longer `offered` and `available` (`not_available`); `awaiting_authority` from the
  application is answered as `waiting`, not as failure `[server.ts:command]`.
- A rejected approval fails by design: only an error starting `INTENT: governed commit refused` is
  tolerated and audited; any other error is refused to the phone `[server.ts:command]`.
- Rate limits are fixed-window per key: 10 redemptions and 10 finishes per minute, 20 auth calls per
  minute, 60 commands per device per minute `[server.ts:Limiter]` `[server.ts:command]`.
- Passkey material never reaches the phone as an error string: `handle` catches everything and answers
  `500 internal` with a fixed message `[server.ts:handle]`, and only `WebAuthnError.message` is echoed
  for refusals `[server.ts:route]`.
- Pages are served under a nonce CSP (`script-src 'nonce-…'`, `default-src 'none'`) with
  `nosniff`, `no-referrer`, `no-store` and `frame-ancestors 'none'`
  `[server.ts:html]` `[server.ts:SECURITY_HEADERS]`; the phone script builds nodes with
  `textContent` and `createElement` only, never `innerHTML` `[phone.ts:PHONE_SCRIPT]`.
- The pairing secret leaves the address bar before anything else runs, via
  `history.replaceState(null, "", "/m/pair")` `[phone.ts:PAIR_SCRIPT]`.
- Session cookies are `HttpOnly; Secure; SameSite=Strict` under the `__Host-` prefix, and signing out
  clears them with `Max-Age=0` `[sessions.ts:sessionCookie]` `[sessions.ts:clearedCookie]`. Signing
  out on the phone does not stop remote control `[phone.ts:phonePage]`.
- The change signal for the event stream is the store position *plus* a digest of the cockpit state,
  because a record write does not move the event store; the same `Last-Event-ID` is not re-sent, a
  revoked session receives `revoked` and the stream closes, and a heartbeat every 5 s keeps a quiet
  stream under Bun's idle timeout `[server.ts:events]`.
- The state snapshot filters actions to `posture === "offered" && affordance === "available"` and
  caps moves at 20, so possibility is never presented as an affordance
  `[server.ts:snapshot]`.
- Settings come from the environment only, never from `config/horizon.toml`, so cockpit configuration
  semantics stay untouched `[settings.ts:RemoteSettings]`; the public URL must be an origin — https, or
  http only on `localhost`/`127.0.0.1` — with no path, query or credentials
  `[settings.ts:publicOriginOf]`.
- The device label is a coarse, bounded derivation from the user agent and never the full string
  `[server.ts:labelOf]`.
- Reachability is a self-check of `${publicUrl}/m/health`, cached for thirty seconds and bounded to
  three seconds, and reports `not_checked` when no public URL is configured
  `[server.ts:checkReachable]` `[server.ts:status]`.

## Side Effects

- Network: binds `Bun.serve({ hostname: "127.0.0.1", port })` and closes it with
  `this.server?.stop(true)` `[server.ts:start]` `[server.ts:stop]`; `checkReachable` performs an
  outbound `fetch` to the configured public URL with `AbortSignal.timeout(3000)`
  `[server.ts:checkReachable]`.
- Durable store writes through the capabilities layer: `addDevice`, `updateDevice` (sign count,
  `last_seen`, `revoked_at`) and `auditRemote` for `pair`, `open_case`, `commit`, `approve`, `reject`
  and `settle` `[server.ts:route]` `[server.ts:command]`.
- Delegated application writes: `deps.openCase`, `deps.commitAction`, `deps.resolveApproval` and
  `deps.settle` are invoked under the operator's identity, so a phone action is the cockpit action
  `[server.ts:RemoteDeps]`. `deps.openCase` reaches the case keeper only (#227): opening a case
  from the phone writes no local `horizon-cases` record, in success or in refusal.
- Timers: `Bun.serve` interval every second drives the SSE tick and heartbeat, cleared on stream cancel
  `[server.ts:events]`.
- Randomness and hashing: `randomBytes` for tokens, pairing secrets and CSP nonces; `randomUUID` for
  device ids and commit intent ids; `createHash("sha256")` for token and secret verifiers, the RP ID
  hash, client-data digests and the SSE state digest `[sessions.ts:Sessions]` `[pairing.ts:Pairing]`
  `[server.ts:route]` `[server.ts:events]`.
- Clock: the controller takes a `clock` parameter defaulting to `() => Date.now()`; there is no
  direct `Date.now()` read inside the routing logic beyond that default `[server.ts:RemoteController]`.
- Environment: `remoteSettings` reads `HORIZON_REMOTE_PORT`, `HORIZON_REMOTE_PUBLIC_URL` and
  `HORIZON_BOOTSTRAP_FILE` (the `godspeed pair --bootstrap` file to redeem; a `RemoteDeps` wiring may
  override it). Bootstrap redeem reads that file and deletes it on first successful verification.
  `[settings.ts:remoteSettings]`.
- Response headers: `set-cookie` on pairing, auth and signout; CSP, `nosniff`, `no-referrer`,
  `no-store` and `x-frame-options` on every response `[server.ts:SECURITY_HEADERS]`.

## Verification

- Run: `bun test`
