# Current status

**Status revision:** 43

**Stage:** Gateway runtime directory recreated at boot (tmpfiles.d)

**Summary:** The gateway unit failed at boot with status=226/NAMESPACE because /run/godspeed-sea-forge did not exist when the mount namespace was built. A tmpfiles.d entry now creates it at boot, the unit marks it `-` in ReadWritePaths, and ExecStartPre runs systemd-tmpfiles --create as a fallback. Owner must re-apply the install.

**Verified:**

- bun test --timeout 60000 test/gateway-setup.test.ts test/gateway-installer.test.ts: 102 pass, 0 fail

**Limits:**

- Installer shell tests can exceed bun's default 5s per-test timeout on a loaded host (recorded in .agents/DEBT.md); they pass unchanged at --timeout 60000 and at the default on an idle host
- Hardened socket/UID assertions are made as the invoking uid; no second-UID host run was performed
- test/desktop-serve.test.ts names /desk/approvals as its gated read because /desk is the intentionally open shell
- Not applied to the live host: the owner re-runs the gateway install; no systemctl was run

**Next:** Owner re-applies the gateway install and confirms godspeed-sea-forge is active after a reboot.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
