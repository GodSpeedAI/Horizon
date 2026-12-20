# Current status

**Status revision:** 74

**Stage:** The gateway package carries the built desk

**Summary:** The composed workspace is merged (#104). The gateway package never contained dist/desk, so an installed gateway answered /desk/app.js with "not built yet". Staging now builds the desk and puts it in the hashed runtime tree, so a package can have neither a missing nor an old one.

**Verified:**

- The stage test checks that both desk files are in the manifest, are the bytes just built and contain the workspace
- Gateway setup and installer tests pass

**Limits:**

- Gateway: the owner has not applied a package from this branch. Stage eeeba1842d... of revision 66 is superseded: do not apply it. The next stage is built from the merged main with SEA-Forge 0.8.3.
- Gateway safeguards that still hold: expected ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177. STOP if the printed fingerprint differs (key rotated), and keep the live server.yaml key_id sea-forge-gateway-v1 authoritative. Take the server, relay and bun digests from the new stage, not from revision 66.
- The desk cannot mark a step done; a paired phone with a passkey can (#107).

**Next:** Stage the gateway from main with the released SEA-Forge 0.8.3 and give the owner one reinstall command.

**Evidence:**

- scripts/gateway-setup.ts
- test/gateway-setup.test.ts

**Spec:** HORIZON-001 and frozen host contracts, no normative revision

**Plan:** .agents/plans/horizon.plan.yaml
