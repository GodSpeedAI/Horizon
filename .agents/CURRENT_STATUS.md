# Current status

**Status revision:** 48

**Stage:** Runtime unit runs from its state directory and stages contracts

**Summary:** The hardened runtime unit failed at startup because WorkingDirectory was the read-only code tree (EROFS on .cognate) and contracts/ was not staged. The unit now sets WorkingDirectory to the runtime state dir, runs the absolute src/main.ts under the runtime tree, and sets HORIZON_CONFIG into the tree; RUNTIME_ENTRIES now includes contracts; loadWorld and the RealityTrace rulebook entry read domain/ through resourcePath instead of the working directory.

**Verified:**

- bun test test/gateway-setup.test.ts test/gateway-installer.test.ts test/gateway-identity.test.ts test/operational-objects.test.ts: 129 pass, 0 fail
- bun x tsc --noEmit -p .: exit 0

**Limits:**

- Full suite and CI not run.
- Not applied to the live host: the owner re-stages and re-installs, then restarts the runtime unit; no sudo or systemctl was used.

**Next:** Owner re-stages and re-installs the gateway, restarts the runtime unit, and confirms it starts.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
