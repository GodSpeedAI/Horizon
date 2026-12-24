# Current status

**Status revision:** 78

**Stage:** HORIZON-001 1.3.0 is approved and frozen (#77)

**Summary:** The owner approved specification 1.3.0 by its hash. It adds 16 requirements: 9 for keeping a passage from Workbench and using it in a Desk note, 7 for the later Desk steps. The plan has a task for each step, T24 to T30, and the ledger is frozen with them. No product code changed.

**Verified:**

- Freeze check: 121 requirements, 121 acceptance contracts, 0 errors; the active specification has the approved hash
- Nothing in 1.2.0 was edited or removed; its 105 acceptance contracts are unchanged
- The gateway was upgraded on 2026-12-23 to SEA-Forge server 0.9.0 and Horizon 0.2.0; the installer printed the ledger-trust fingerprint named below, its check says ok and both services run

**Limits:**

- None of the 16 new requirements is implemented or settled.
- The preregistration of the first journey is a draft: no run counts before a reviewed revision 2.
- The identity contracts of Stage 0A keep naming specification 1.2.0, under which they were frozen.
- Pairing a browser on the installed desk has not been shown since that upgrade.
- Case approvals and settlement acceptance stay refused at the desk; their cards say so first.
- Any later gateway package must keep the ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177 and the live server.yaml key_id sea-forge-gateway-v1. STOP if the printed fingerprint differs.

**Next:** T24 (#78): model the capture reference and the pinned source, then the capture in Workbench. Separately: pair a browser on the installed desk.

**Evidence:**

- .agents/candidates/horizon/SPEC-CR-004/CANDIDATE.yaml
- .agents/candidates/horizon/SPEC-CR-004/REVIEW.md
- .agents/prereg/horizon/S1-CAPTURE-NOTE.prereg.yaml

**Spec:** HORIZON-001 1.3.0, sha256 f854e2c73e4f3e11e2525fb7fd805008f35e3c05aa0cef81c96df55226386c10

**Plan:** HORIZON-PLAN-001, tasks T24 to T30 added
