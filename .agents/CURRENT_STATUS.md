# Current status

**Status revision:** 43

**Stage:** T1b (#137): @godspeedai/cognate-identity 0.11.0 from npm; vendored tarballs removed

**Summary:** @godspeed/identity is replaced by the published @godspeedai/cognate-identity at the exact version 0.11.0. All 29 vendored tarballs (identity and the 28 override tarballs, every one published at 0.11.0 on npm) are removed; overrides pin the exact registry version. scripts/check-cognate-pins.ts (CI static job and verify) fails on any non-exact @godspeedai/cognate-* spec or any bun.lock entry not resolved from the npm registry.

**Verified:**

- bun install: lockfile regenerated, identity integrity sha512-jxa48iya... matches npm
- bun run scripts/check-cognate-pins.ts: ok (29 lockfile entries); fails on a ^0.11.0 spec
- bun run scripts/check-single-cognate.ts: ok (29 packages, one copy each @ 0.11.0)
- bun x tsc --noEmit -p .: exit 0
- bun test: 1794 pass, 16 skip, 0 fail

**Limits:**

- Not run: the python research suite, ledger/wayfinder validators and CI itself.

**Next:** T5 (#141) consolidates remote WebAuthn ingress in Horizon and has the gateway client pass require_hardened on authority and settlement calls.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
