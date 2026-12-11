# Current status

**Status revision:** 49

**Stage:** Authority decision published and verified (#190 slice 3)

**Summary:** sea_forge.authority_decision flipped to published at pinned SEA-Forge 07af27e9 (all 37 facts bound to owner components or record fields; design tables regenerated). Cognate pinned at 0.19.0. The app passes ledgerTrust (published beside the socket, pin beside the store) to the gateway client on both direct and delegated paths, and refuses governed mode in a read-only open. Generated gateway config carries ledger_signing (horizon-gateway-1) with the key directory in the plan; the installer prints the published key fingerprint. CI checks the interface at its pin.

**Verified:**

- bun test: 1829 pass, 16 skip, 0 fail (195 files)
- bun x tsc --noEmit -p .: exit 0; check-cognate-pins and check-single-cognate: ok @ 0.19.0
- just contract-checks (with HORIZON_SEA_FORGE_ROOT set to the SEA-Forge checkout): design consistency ok, 37 facts verified at 07af27e9
- uv run --project research pytest research/tests/test_identity_fixtures.py -q: 146 passed
- Remote rb.sh (bun 1.4.0 in-job): tsc and pin gates pass; full remote suite cannot run because worker snapshots omit the symlinked domain/ directory (312 environment failures, 0 local)

**Limits:**

- Staged-install proof NOT_RUN: owner sudo session must install the generated server.yaml (with ledger_signing), start the gateway, compare the printed fingerprint with the runtime pin, and confirm a tampered response is refused.
- Not pushed: local commits on ticket/190-authority-decision-publication await coordinator review.

**Next:** Owner staged-install session (SEA-Forge#190 AC3), then PR.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
