# Current status

**Status revision:** 65

**Stage:** SEA-Forge#141 Lane B CodeRabbit PR #100 fixes: resumable/owned device-decide finish, serialized completion, session-bound proxy streams, phone draft preservation (lane ticket/141-horizon-proxy)

**Summary:** #141 Lane B CodeRabbit PR #100 fixes (19 unresolved threads; lane ticket/141-horizon-proxy at pushed head 173c2d5, local commits, pushed after verification). Finish queue (src/remote/server.ts decideFinish): session and clock re-read inside the serial queue (sign-out while queued and post-queue expiry both refuse), request/outcome ownership enforced before replay or proof (replacement phone gets neither; same device still replays its recorded result without re-proving), null credential is a typed 401 with the pending untouched, challenge derived from operation digest + pending id so equal-digest starts never share a proof, sign-count write failure answering 503 leaves the confirmed request resumable on retry of the same finish (single-dispatch CAS preserved), executor throw likewise resumable, and audits in start/finish are best-effort so a saved pending/outcome is never hidden behind 500. Durable receipt (remote-decide-records + server): outcome insert now distinguishes a verified existing receipt (replayed) from a storage failure — no durable result is reported unless the receipt exists (503 decide_unavailable instead of a false 200); retry reconciles idempotently in the shared executor (already-decided lesson returns done; keeper completion resends the request id captured at start, whose replay the keeper guarantees). Serialization (src/app.ts): phone completion's final eligibility checks and effect run inside the desk panel queue (panelCommand), so a desk hold committed during the keeper wait can no longer be overtaken — the earlier lookup is preview evidence only, re-run inside the queue; begin validates case record pins by ref+digest before opening a proof (empty list stays valid for lessons), and the executor fresh-digest check now also compares ref. Proxy sessions (workbench-proxy + server): websocket bridges bind to the authorizing operator session — expiry timer, 5s revocation poll, and a per-message liveness check close both sides when the session ends. Events: the SSE marker includes a cheap local decide-cards signal (proposed lesson ids, active hold ids, decision-audit tail count/last entries) with no per-tick keeper reread. Phone: start fetch sits inside the cleanup boundary with a retry message on transport failure; passkey_refused (401) keeps the session/stream (only not_signed_in reconnects); a received finish result survives a refresh failure; a lost finish response retains the pending id as Outcome unknown with a Check-outcome retry; typed reasons, focus and busy state survive live refreshes while the preview is unchanged, and a changed preview announces itself and clears the draft. Catalog: bootstrap.redeem pending_expiry aligned to the ChallengeStore 2m lifetime with the token-file 5m bound documented; NE-35 test slices the execute body and requires both markers inside it. Gateway apply safeguards carried forward from rev61 unchanged: pending owner sudo apply of stage eeeba1842d6493a42ac21722cb6ce18460163c4c824861a87a9cd66e51da9418 (gateway-stage-task0), expected ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177, server sha256 5fbf40f1f70ec713182bcfc1c542741ff9ebdb1f13ea29a8f770edc1e8c175d1, relay sha256 d82fa5deb413097437f2ec89c5b244f118737ded1c86fbf22cd3cd6f0c1c010c, bun sha256 33d56b070be6a9e3da0ab013038b43d1645d0534ca811ecdba4472599117eb4b; STOP if the printed fingerprint differs (key rotated) and keep live server.yaml key_id sea-forge-gateway-v1 authoritative.

**Verified:**

- Red first per thread group: remote-decide-uv gained queue-expiry latch, equal-digest challenge-binding, null-credential, sign-count-failure (fault-injecting store), outcome-failure, ownership/replacement, and SSE-marker tests (all failed pre-fix for the named reason, 11 fails across the two new suites pre-fix); workbench-proxy gained a session-revocation stream-close test (failed pre-fix: echo still forwarded after revoke); app-level gained record-pin validation, hold-serialization race (keeper latch), and lesson outcome-reconcile tests (all red pre-fix)
- Local (bun 1.4.0): tsc clean; bun run check ok; route census 85 ok; param binding 77 ok; design consistency 14 ok; boundaries ok; targeted 23-file run (remote-decide-uv, workbench-proxy, remote-*, identity-*, pending-*, desk-decide/pairing) 404 pass / 0 fail
- Remote rb.sh job 20261212-202134-49d4a4 (worktree snapshot at 00ff694, skip-worktree domain procedure, ln -sfn .sea/interaction domain in-job, restored after): bun install --frozen-lockfile, bunx tsc clean, check ok, census 85, param binding 77, design 14, ten suites 218 pass / 0 fail; exit 0
- Phone script parses clean (new Function compile check on the rendered /m module); browser interaction itself NOT_RUN

**Limits:**

- Live legs NOT_RUN (carried from rev64): no real tailnet/phone passkey ceremony, no real Workbench browser/terminal via the proxy (fake upstream only), WB base-path remains the S6 lane; staged install NOT_RUN, no sudo in this lane
- Events marker is deliberately local-only: keeper-side human-step changes with no local record write (no lesson/hold/decision) signal on the next position/chrome change rather than instantly; the tick still never rereads the keeper
- Reconcile after an applied-but-unrecorded keeper completion replays the request id captured at start; a definite keeper refusal outcome that failed to record replays that same attempt id (keeper replay), never a fresh attempt under changed pins without the attempt-refusal bump the executor already applies
- Worktree remote-build strips the tracked domain symlink before sync (skip-worktree procedure used; recreated in-job, restored locally after); check-current for the final job is measured in the snapshot-equivalent stripped state, as at rev64
- Existing untracked .sea/interaction/interaction left untouched and not committed (carried)

**Next:** Coordinator: PR #100 threads replied + resolved thread-by-thread against commits acd9eb9/00ff694; final remote job at this HEAD cited in the PR replies. Live legs remain NOT_RUN (owner tailnet/install + WB S6 base-path). Nothing merged from this lane.

**Evidence:**

- src/app.ts
- src/remote/server.ts
- src/remote/phone.ts
- src/remote/workbench-proxy.ts
- src/remote/EGM.md
- src/capabilities/remote-decide-records.ts
- contracts/identity/v1/operations.yaml
- test/remote-decide-uv.test.ts
- test/workbench-proxy.test.ts
- test/identity-remediation-3.test.ts
- test/support/fake-case-keeper.ts
- test/support/remote-controller-rig.ts
