# src/ui/apps — sandboxed generated apps (#146)

## Overview

Descriptor validation, the null-origin sandbox contract, the postMessage bridge and the proposal queue for
generated apps. Pure and browser-safe. A generated app can read sanitized snapshots and ask for an action; it cannot run anything.

## Interface

- `validateAppBundle(raw, options?)` — descriptor (`static-html`, `workflow`, `skill`) within 5 MiB / 200 files, no unauthorized executables, `execSpawn` off `[descriptor.ts:validateAppBundle]`.
- `APP_SANDBOX` (`"allow-scripts"`, never `allow-same-origin`), `buildAppCsp`, `buildSrcdoc` `[sandbox.ts]`.
- `createBridge`, `sanitizeSnapshot`, `newNonce` — nonce, source, origin `"null"`, size and strict-schema checks; drops silently `[bridge.ts]`.
- `ProposalQueue` — the only place a proposal goes; Decide renders `app_proposal` cards from it `[proposals.ts]`.
- `SandboxedApp`, `GeneratedApps` — React mount; wired into Today, Explore and Work through `Desk`'s optional `apps` prop `[SandboxedApp.tsx]`.

## Invariants

- No `allow-same-origin`; default CSP `connect-src 'none'`; network only for domains both requested by the descriptor and granted at install.
- `app_proposal` cards are `blocked` (hold only) until an executor is deliberately bound; `deskCardKind` in `src/app.ts` resolves the kind to nothing, so the server refuses any decision on it.
- Open: the desk page CSP (`script-src 'self'`) is inherited by `srcdoc` frames, so inline app scripts need a dedicated app route with its own CSP header before live use.
