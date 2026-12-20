# Current status

**Status revision:** 75

**Stage:** Cognate 0.28.6, and the gateway is reinstalled

**Summary:** Every Cognate pin moves from 0.28.5 to 0.28.6, whose one fix concerns the containment provider that Horizon does not use. The owner reinstalled the gateway on 2026-12-20 from Horizon ebf314b with SEA-Forge 0.8.3 and RealityTrace 0.6.2. The installed gateway stays on Cognate 0.28.5 until its next package.

**Verified:**

- bun run verify on 0.28.6: 2052 tests pass, 0 fail, 16 skipped; desk builds
- The reinstall script passed every check, and both services run without restarts or errors in their logs

**Limits:**

- The installed gateway runs Cognate 0.28.5, not 0.28.6. No reinstall is needed for this change.
- Any later gateway package must keep the ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177 and the live server.yaml key_id sea-forge-gateway-v1. STOP if the printed fingerprint differs.
- The desk cannot mark a step done; a paired phone with a passkey can (#107).

**Next:** Owner decision on #107: whether the desk may mark a step done.

**Evidence:**

- package.json
- bun.lock

**Spec:** HORIZON-001 and frozen host contracts, no normative revision

**Plan:** .agents/plans/horizon.plan.yaml
