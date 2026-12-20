# Current status

**Status revision:** 76

**Stage:** A service has an operator terminal, and the desk can mark a step done (#107)

**Summary:** The installed gateway desk could not be paired and could confirm nothing, because its service has no terminal for the codes. horizon-terminal now attaches one through a private socket. With that, the desk marks a person's own step done behind a one-time code typed on the Horizon terminal (owner ruling 2026-12-20).

**Verified:**

- bun run verify: 2060 tests pass, 0 fail, 16 skipped; desk builds
- Horizon under systemd with no terminal: pairing is refused with instructions, horizon-terminal shows a code, the code pairs once, and no code is in the log or any file

**Limits:**

- The installed gateway (Horizon ebf314b) cannot be paired until it is reinstalled from a package with this change.
- Case approvals and settlement acceptance stay refused at the desk; their cards now say so first.
- Any later gateway package must keep the ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177 and the live server.yaml key_id sea-forge-gateway-v1. STOP if the printed fingerprint differs.

**Next:** Package the gateway from this change and reinstall it; then pair a browser on the installed desk.

**Evidence:**

- src/desk/operator-terminal.ts
- src/terminal.ts
- test/operator-terminal.test.ts
- contracts/identity/v1/operations.yaml

**Spec:** HORIZON-001 and frozen host contracts, no normative revision

**Plan:** .agents/plans/horizon.plan.yaml
