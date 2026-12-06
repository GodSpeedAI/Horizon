# Current status

**Status revision:** 44

**Stage:** Gateway runtime directory recreated at boot (tmpfiles.d)

**Summary:** The gateway unit failed at boot with status=226/NAMESPACE because /run/godspeed-sea-forge did not exist when the mount namespace was built. A tmpfiles.d entry now creates it at boot, the unit marks it `-` in ReadWritePaths, and ExecStartPre runs systemd-tmpfiles --create as a fallback. Owner must re-apply the install. Carried forward from revision 43 (T1b, #137): @godspeedai/cognate-identity 0.11.0 comes from npm at an exact version, the 29 vendored tarballs are removed, and scripts/check-cognate-pins.ts gates exact npm pins.

**Verified:**

- bun test --timeout 60000 test/gateway-setup.test.ts test/gateway-installer.test.ts: 102 pass, 0 fail
- #137 (revision 43): bun test 1794 pass, 16 skip, 0 fail; check-cognate-pins and check-single-cognate ok

**Limits:**

- Installer shell tests can exceed bun's default 5s per-test timeout on a loaded host (recorded in .agents/DEBT.md); they pass unchanged at --timeout 60000 and at the default on an idle host
- Hardened socket/UID assertions are made as the invoking uid; no second-UID host run was performed
- test/desktop-serve.test.ts names /desk/approvals as its gated read because /desk is the intentionally open shell
- Not applied to the live host: the owner re-runs the gateway install; no systemctl was run
- Published @godspeedai/cognate-runtime-bun 0.11.0 lacks the settlement finality-consistency check that the removed vendored build had; fixed by pinning Cognate 0.12.0 once it is released.
- check-cognate-pins.ts: nested lockfile keys are not checked and non-Cognate .tgz references fail the gate (CodeRabbit on #70); fixed with the 0.12.0 pin.

**Next:** Owner re-applies the gateway install and confirms godspeed-sea-forge is active after a reboot.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
