# Current status

**Status revision:** 46

**Stage:** #137: Cognate 0.12.0 pins, pin-gate fixes, settlement finality test

**Summary:** Every @godspeedai/cognate-* spec and override is exactly 0.12.0 (published 0.11.0 runtime-bun lacked the settlement finality-consistency check). check-cognate-pins now checks nested lockfile keys and rejects tarballs only for Cognate entries, each with a test written red first. test/settlement-finality.test.ts fails on 0.11.0 and passes on 0.12.0.

**Verified:**

- bun x tsc --noEmit -p .: exit 0
- bun test: 1806 pass, 16 skip, 0 fail
- bun run scripts/check-cognate-pins.ts: ok (29 lockfile entries)
- bun run scripts/check-single-cognate.ts: ok (29 packages @ 0.12.0)
- test/settlement-finality.test.ts run against the 0.11.0 install: 1 fail (red), against 0.12.0: pass

**Limits:**

- Not run: python research suite, ledger/wayfinder validators, CI.

**Next:** Owner re-applies the gateway install, reboots, and confirms godspeed-sea-forge is active.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
