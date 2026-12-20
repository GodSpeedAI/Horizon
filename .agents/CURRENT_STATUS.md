# Current status

**Status revision:** 73

**Stage:** Composed workspace on published Cognate 0.28.5, in review (#104)

**Summary:** The desk's Freeform and Flow canvas, Files explorer and source excerpts use the published SDK; the staging script is no longer needed by builds or CI. Hand-offs of one draft now take turns, and a retry after a failed start goes ahead only if the case is still as it was when the step had been added, before that start; after a crash it asks the person to look again. A desk that has just been created waits up to 2 s for its short record migration, so the first command no longer finds it updating. With SEA-Forge down, the phone and the desk say so at once (Cognate 0.28.5) instead of standing still for 5 to 15 s. A late save never brings a sent draft back.

**Verified:**

- Frozen clean install, typecheck and desk build pass on Cognate 0.28.5
- Hand-off, evaluated delegation, remote session, migration, single-writer and sequential CLI tests pass
- On 0.28.4 the phone's escalation test failed 8 of 8 runs and a fresh MCP start printed a migration error 12 of 12 times; both are gone

**Limits:**

- Gateway: the owner has not applied a package from this branch. Stage eeeba1842d... of revision 66 is superseded: do not apply it. The next stage is built from the merged main with SEA-Forge 0.8.2.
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
