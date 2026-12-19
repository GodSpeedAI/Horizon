# Current status

**Status revision:** 70

**Stage:** Composed workspace on published Cognate 0.28.1, in review (#104)

**Summary:** The desk's Freeform and Flow canvas, Files explorer and source excerpts use the published SDK; the staging script is no longer needed by builds or CI. Review fixes: a hand-off is recognised by everything it asked for, not by its displayed name, and a step that already landed starts only against the case as the person saw it; file changes happen one at a time, and deleting a file needs its confirmed revision.

**Verified:**

- Frozen clean install, typecheck, desk build and the pin check pass on Cognate 0.28.1
- Connected journey on a seeded stack (SEA-Forge, RealityTrace, Context Kernel, SWE_SEED and a free model) passed

**Limits:**

- Gateway: the owner has not applied a package from this branch. Stage eeeba1842d... of revision 66 is superseded: do not apply it. The next stage is built from the merged main with SEA-Forge 0.8.0.
- Gateway safeguards that still hold: expected ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177. STOP if the printed fingerprint differs (key rotated), and keep the live server.yaml key_id sea-forge-gateway-v1 authoritative. Take the server, relay and bun digests from the new stage, not from revision 66.
- The desk cannot mark a step done; a paired phone with a passkey can (#107).

**Next:** Merge #104, rebuild the gateway package from main, and give the owner one reinstall command.

**Evidence:**

- src/app.ts
- src/desk/workspace-files.ts
- test/handoff.test.ts
- test/desk-workspace-files.test.ts

**Spec:** HORIZON-001 and frozen host contracts, no normative revision

**Plan:** .agents/plans/horizon.plan.yaml
