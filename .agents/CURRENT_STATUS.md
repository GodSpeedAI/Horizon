# Current status

**Status revision:** 45

**Stage:** Gateway unit: remove the ineffective ExecStartPre (follow-up to #71)

**Summary:** Live journal on systemd 259 showed a `+` ExecStartPre is still started inside the unit's namespace, so it fails the same way and cannot be a fallback. The unit now has no ExecStartPre. The boot case is covered by the tmpfiles.d entry (systemd-tmpfiles-setup.service) with `-` on the /run ReadWritePaths entry; the install case by the plan's `dir` row (godspeed-sea-forge:godspeed-sock 0750). Owner must re-apply the install. Carried forward from revision 43 (T1b, #137): @godspeedai/cognate-identity 0.11.0 comes from npm at an exact version, the 29 vendored tarballs are removed, and scripts/check-cognate-pins.ts gates exact npm pins.

**Verified:**

- bun test --timeout 60000 test/gateway-setup.test.ts test/gateway-installer.test.ts: 103 pass, 0 fail
- #137 (revision 43): bun test 1794 pass, 16 skip, 0 fail; check-cognate-pins and check-single-cognate ok

**Limits:**

- Installer shell tests can exceed bun's default 5s per-test timeout on a loaded host (recorded in .agents/DEBT.md); they pass unchanged at --timeout 60000 and at the default on an idle host
- Hardened socket/UID assertions are made as the invoking uid; no second-UID host run was performed
- test/desktop-serve.test.ts names /desk/approvals as its gated read because /desk is the intentionally open shell
- Not applied to the live host: the owner re-runs the gateway install; no systemctl was run
- Published @godspeedai/cognate-runtime-bun 0.11.0 lacks the settlement finality-consistency check that the removed vendored build had; fixed by pinning Cognate 0.12.0 once it is released.
- check-cognate-pins.ts: nested lockfile keys are not checked and non-Cognate .tgz references fail the gate (CodeRabbit on #70); fixed with the 0.12.0 pin.

**Next:** Owner re-applies the gateway install, reboots, and confirms godspeed-sea-forge is active.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
