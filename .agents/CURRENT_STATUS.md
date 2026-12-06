# Current status

**Status revision:** 47

**Stage:** SEA-Forge receipt relay installed for the Horizon runtime (SEA-Forge #117)

**Summary:** The runtime unit now sets COGNATE_SEA_FORGE_RECEIPT_RELAY (/usr/local/lib/godspeed-horizon/bin/sea-forge) and COGNATE_SEA_FORGE_SERVER_UID (the gateway account's uid from `id -u` at stage time; staging fails if the account is missing), which governanceFromEnv in Cognate 0.12.0 reads. The installer takes --relay PATH --relay-sha256 HEX (snapshotted and hash-checked like --binary/--bun), installs it root:root 0755 via a fixed-table place-relay row, and checks that every ancestor is root-owned and not group/other-writable on apply and in --check. Based on #73 (Cognate 0.12.0 pin). Prior facts carried forward: Every @godspeedai/cognate-* spec and override is exactly 0.12.0 (published 0.11.0 runtime-bun lacked the settlement finality-consistency check). check-cognate-pins now checks nested lockfile keys and rejects tarballs only for Cognate entries, each with a test written red first. test/settlement-finality.test.ts fails on 0.11.0 and passes on 0.12.0.

**Verified:**

- bun test --timeout 60000 test/gateway-setup.test.ts test/gateway-installer.test.ts: 108 pass, 0 fail
- bun x tsc --noEmit -p .: exit 0
- bun test: 1806 pass, 16 skip, 0 fail
- bun run scripts/check-cognate-pins.ts: ok (29 lockfile entries)
- bun run scripts/check-single-cognate.ts: ok (29 packages @ 0.12.0)
- test/settlement-finality.test.ts run against the 0.11.0 install: 1 fail (red), against 0.12.0: pass

**Limits:**

- Not run: python research suite, ledger/wayfinder validators, CI.
- Relay install not applied to the live host: the owner re-runs the installer with --relay/--relay-sha256; no sudo, systemctl or relay execution was done
- The relay ancestor check runs only on apply and --check, not in dry-run, because tests install under temporary roots

**Next:** Owner re-applies the install with --relay and --relay-sha256, restarts both units, and confirms Cognate starts with the relay.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
