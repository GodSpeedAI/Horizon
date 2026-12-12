# Current status

**Status revision:** 62

**Stage:** SEA-Forge#153 Horizon consumer: Cognate 0.24.0 pin bump + workshop adapter stream-cursor tracking and terminal invalid_cursor words (lane ticket/153-horizon-envelopes, local commits only)

**Summary:** #153 consumer half. (1) Pin bump in a separate build(deps) commit: all 29 @godspeedai/cognate-* names (dependencies+overrides, 45 specs) 0.23.0 -> 0.24.0, bun.lock regenerated; every name verified at 0.24.0 on the npm registry before bumping. cognate-domainforge@0.24.0 still depends on @godspeedai/domainforge@0.23.0 and its BINDING still pins @0.23.0, so the derived Cognate world ref stays a4b936deacc8ae90f2566317620a20ec9a4551831ef7e486c103b246cb6e1cbc and the closure pin stays 0a10c20d… unchanged (check-world-ref script unchanged). (2) Workshop adapter (src/adapters/workshop.ts) per R6 — no new subscription surface: connectWorkshop now runs the client over trackWorkshopService, the one seam where the 0.24.0 API surfaces both #153 tokens (RuntimeService.events requestId in, StoredEvent.position out as the sequence cursor; the wire envelope is stripped by the remote client). Each stream open without a caller token gets a deterministic workshop-events:<tenant>:<actor>:<afterPosition> token, the observed cursor is a monotonic high-water mark, and a terminal invalid_cursor is recorded in the snapshot words and rethrown (the client Engine stops on it). workshopFailure names invalid_cursor first — typed ServiceError, plain code, or the legacy FailedPrecondition + invalid_cursor: prefix — with explicit cursor words, never the slow/down/unreachable wording (before this change the typed form fell through to 'not answering' and the legacy form to generic refusal words). Unary deterministic request ids (assign:<case>:<step>, assigned-start idempotency keys) are unchanged; duplicate assign retry replay is asserted at the adapter seam. Gateway apply safeguards carried forward from rev61 unchanged: pending owner sudo apply of stage eeeba1842d6493a42ac21722cb6ce18460163c4c824861a87a9cd66e51da9418 (gateway-stage-task0), expected ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177, server sha256 5fbf40f1f70ec713182bcfc1c542741ff9ebdb1f13ea29a8f770edc1e8c175d1, relay sha256 d82fa5deb413097437f2ec89c5b244f118737ded1c86fbf22cd3cd6f0c1c010c, bun sha256 33d56b070be6a9e3da0ab013038b43d1645d0534ca811ecdba4472599117eb4b; STOP if the printed fingerprint differs (key rotated) and keep live server.yaml key_id sea-forge-gateway-v1 authoritative.

**Verified:**

- npm registry: all 29 @godspeedai/cognate-* names in dependencies+overrides resolve to exactly 0.24.0 (checked before bumping; none missing); @godspeedai/domainforge stays 0.23.0 under cognate-domainforge@0.24.0
- Local (bun 1.4.0): check-cognate-pins ok (29 lockfile entries, exact versions from registry.npmjs.org); check-single-cognate ok (29 packages, one copy each @ 0.24.0); check-world-ref ok (closure 0a10c20d22ee11a184165005a553390e7a45ce0b858773e2220e442eb0cf9d2b, cognate a4b936deacc8ae90f2566317620a20ec9a4551831ef7e486c103b246cb6e1cbc, @godspeedai/domainforge@0.23.0, BINDING @godspeedai/domainforge@0.23.0)
- Red first: before the adapter change, workshopFailure(typed invalid_cursor) returned unreachable/down 'not answering' and the legacy prefix form returned generic refused words without naming invalid_cursor; new tests failed (missing tracking export + both word classifications)
- Local targeted: bun test adversarial-workshop + workshop-assign + workshop-case-handoff + workshop-key-secrecy + assignment-delegation + handoff + trace-correlation -> 73 pass / 0 fail, 484 expect() calls; check-cognate-pins/check-single-cognate/check-world-ref/seed-workshop suites -> 27 pass / 0 fail; tsc --noEmit clean; bun run check ok
- Remote rb.sh job 20261212-182238-b82899 (worker bun 1.4.5, commit 012b923, domain symlink recreated in-job): bun install --frozen-lockfile @0.24.0, tsc, check-cognate-pins ok, check-world-ref ok, bun run check ok, the same seven suites 73 pass / 0 fail (484 expect() calls); exit 0; rb.sh status --check-current exit 0 fresh (snapshot 9ddba61126de2c1b6df1cb710c97aa52246b6e40e26b32ae11690fd022f4efb6)

**Limits:**

- Live WB round-trip NOT_RUN (#153): no real Horizon -> Workbench Connect stream was driven in this lane; the terminal-cursor and tracking proofs are at the adapter seam with fake handlers, per the #153 test plan
- Live joined leg NOT_RUN (carried from rev61): real Horizon desk -> WB Connect -> SEA keeper -> admit -> StartAssignedRun -> settlement -> sxr anchor/ingest with one trace_id observed at every hop needs the owner's sudo-installed restaged gateway (Task 0 apply) and an x86_64 server+relay pair; not attempted in this lane
- Staged install NOT_RUN (carried): no sudo, no /run/godspeed-sea-forge or /var/lib/godspeed-sea-forge writes, no systemd changes in this lane
- Remote single-cognate gate (carried from rev61): fails on the worker only because worker bun 1.4.5 nests duplicate identical-version copies of cognate-react/cognate-ui-astryx under cognate-cli/node_modules; CI pins BUN_VERSION 1.4.0 (same as local) where the gate is green (29 packages, one copy each @ 0.24.0); recorded as environment, not a pin defect — the remote job therefore ran check-cognate-pins + check-world-ref and left single-cognate to the local/CI bun 1.4.0 proof
- Worker disk tight at submit (doctor reported ~2.56 GiB free); the remote job used bun install --frozen-lockfile inside the job and no other heavy bundles — succeeded exit 0
- Worktree remote-build mode strips the tracked domain -> .sea/interaction symlink before sync (carried): the job recreated it (`ln -s .sea/interaction domain`) and the local worktree link was restored after each rb.sh run
- Existing untracked .sea/interaction/interaction (a self-referential symlink present since lane setup) is left untouched and not committed (carried)

**Next:** Coordinator: route the local lane commits (build(deps) 3de4801, feat(workshop) 012b923, this rev62 status) into the #153 merge train after the WB consumer lane; nothing pushed from this lane. Live WB round-trip (Horizon adapter stream against a real Workbench at 0.24.0, terminal invalid_cursor observed end to end) remains the joined-proof class once both consumer lanes land. Owner: pending sudo gateway apply per safeguards in the summary remains the #142 live-leg prerequisite.

**Evidence:**

- package.json
- bun.lock
- src/adapters/workshop.ts
- test/adversarial-workshop.test.ts
- scripts/check-cognate-pins.ts
- scripts/check-single-cognate.ts
- scripts/check-world-ref.ts
