# Current status

**Status revision:** 61

**Stage:** SEA-Forge#142 S1 review fixes (PR #97): retry trace survives draft rotation; conditional legacy-draft upgrade; gateway apply safeguards restored to latest snapshot

**Summary:** PR #97 CodeRabbit fixes. (1) Retry trace after rotation: a successful send records the sent draft's traceparent in a sent-trace record (rememberSentTrace) before nextDraft rotates; a retry resending that draft_id resolves its OWN trace line from that record — never the replacement draft's — so the retry response carries the same trace_id as the first send (handoff.test.ts asserts retry trace_id equality at the desk-send boundary). (2) Legacy-draft trace upgrade is now conditional on the version from the original read (no re-read inside put): a racing save wins and the reread row (already traced) is returned instead of being overwritten. (3) Test-evidence wording corrected: test/trace-correlation.test.ts calls handOffDelegatedStep twice with the same manually supplied traceparent (workshop-adapter boundary); desk-send retry behaviour is proven separately in test/handoff.test.ts. (4) Gateway apply safeguards restored to the latest snapshot (rev60 dropped them): pending owner sudo apply of stage eeeba1842d6493a42ac21722cb6ce18460163c4c824861a87a9cd66e51da9418 (gateway-stage-task0), expected ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177, server sha256 5fbf40f1f70ec713182bcfc1c542741ff9ebdb1f13ea29a8f770edc1e8c175d1, relay sha256 d82fa5deb413097437f2ec89c5b244f118737ded1c86fbf22cd3cd6f0c1c010c, bun sha256 33d56b070be6a9e3da0ab013038b43d1645d0534ca811ecdba4472599117eb4b; STOP if the printed fingerprint differs (key rotated) and keep live server.yaml key_id sea-forge-gateway-v1 authoritative.

**Verified:**

- Local: bun test handoff + trace-correlation + assignment-delegation 45 pass / 0 fail (incl. retry trace_id equality at desk-send boundary); tsc --noEmit clean; check-world-ref ok

**Limits:**

- Live joined leg NOT_RUN: real Horizon desk -> WB Connect -> SEA keeper -> admit -> StartAssignedRun -> settlement -> sxr anchor/ingest with one trace_id observed at every hop needs the owner's sudo-installed restaged gateway (Task 0 apply) and an x86_64 server+relay pair; not attempted in this lane
- Staged install NOT_RUN: no sudo, no /run/godspeed-sea-forge or /var/lib/godspeed-sea-forge writes, no systemd changes in this lane
- Remote single-cognate gate fails on the worker only because worker bun 1.4.5 nests duplicate identical-version copies of cognate-react/cognate-ui-astryx under cognate-cli/node_modules; CI pins BUN_VERSION 1.4.0 (same as local) where the gate is green (29 packages, one copy each); recorded as environment, not a pin defect
- Worktree remote-build mode strips the tracked domain -> .sea/interaction symlink before sync, so desk/boot tests on the worker need `ln -s .sea/interaction domain` recreated inside the job; the local worktree link is restored after each submit
- Existing untracked .sea/interaction/interaction (a self-referential symlink present since lane setup) is left untouched and not committed

**Next:** Coordinator: merge PR #97 when CI clear. Owner: pending sudo gateway apply per safeguards above remains the live-leg prerequisite.

**Evidence:**

- src/capabilities/handoff.ts (conditional upgrade, rememberSentTrace/sentTraceparent)
- src/app.ts (sent-trace resolution + remember before rotation)
- test/handoff.test.ts (retry trace_id assertion)
