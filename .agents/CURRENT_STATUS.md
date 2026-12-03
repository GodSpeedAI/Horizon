# Current status

**Status revision:** 42

**Stage:** T2 (#138) + T4 (#140): Cell security profiles and the /desk route with environment switching

**Summary:** The gateway install now writes a Hardened Gateway Cell (gateway/runtime/socket-group accounts, 0o660 godspeed-sock, `authority_profile: hardened`) and refuses to place the Workbench account inside that group, while a Rootless Dev Cell is explicit opt-in and fails closed on a non-loopback public URL. The operator surface moved from `/workspace*` to `/desk*` (remote panel under `/desk/remote/*`), the retired routes answer 404, the operation catalog and the handler-binding checks follow the new routes, and a workstation keeps one local `default` Cell whose attached Projects and client environments are metadata-only files that the desk re-reads live.

**Verified:**

- `bun run check`: exit 0 (`local_operator, 127.0.0.1:4319, horizon`)
- `bun run scripts/check-route-census.ts`: `route census: ok — 71 answered routes are all named in the catalog`
- `bun run scripts/check-boundaries.ts`: `boundaries: ok (.)`
- `bun test` on the merged integration: **1794 pass, 0 fail, exit 0**
- Targeted: `cell-security-profiles` 3 pass; `gateway-setup` 61 pass (also green at the repo's default timeout on an idle host); `t4-desk-environments` + `projects` + `environments` 88 pass; `identity-remediation-2` (PE-29 handler binding) 19 pass; `desk-reads-paired` 26 pass; `desktop-serve` 9 pass

**Limits:**

- The installer shell tests can exceed bun's default 5 s per-test timeout on a loaded host; recorded in `.agents/DEBT.md` (they pass unchanged at `--timeout 60000` and at the default on an idle host).
- The hardened socket/UID assertions are made as the invoking uid; no second-UID host run was performed.
- `test/desktop-serve.test.ts` now names `/desk/approvals` as its gated read, because `/desk` is the intentionally open shell.

**Next:** T5 (#141) consolidates remote WebAuthn ingress in Horizon and has the gateway client pass `require_hardened` on authority and settlement calls.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
