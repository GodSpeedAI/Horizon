# Current status

**Status revision:** 64

**Stage:** SEA-Forge#141 Lane B (S4+S5+S8) Horizon ingress: device P2 UV decide via shared executor, operator-only /workbench proxy, catalog rows (lane ticket/141-horizon-proxy, local commits only)

**Summary:** #141 Lane B (S4+S5+S8) Horizon ingress, on Lane A (#99 merged, base 793bdea; lane ticket/141-horizon-proxy, local commits only). (S4/R1/R2) Shared decide executor extracted from deskDecideCore (executeDecideEffect in src/app.ts) for the two catalog P2 effects lesson.decide and case.task.complete: the desk keeps its terminal-code gate inside the executor, the phone consumes its UV-confirmed pending record there via applyConfirmed exactly once before the effect; desk behaviour otherwise unchanged (case.task.complete remains refused_today on the desk route). Device ceremony: POST /m/api/decide/start resolves the card server-side to device.lesson.decide / device.case.task.complete only (P3 escalation/case-task/settlement cards refuse wrong_op_class before any pending record; catalog class re-checked), opens a pending-proof record (openAwaitingProof, 10m) over the digest of card/choice/preview/records/reason and stores the durable request row; POST /m/api/decide/finish verifies canonical verifyAssertion (UP+UV required, sign count must rise) over that digest, confirmWithProof CAS once, then executes once through the shared executor and records the outcome durably (horizon-remote-decide-outcomes) so a replayed finish answers the recorded outcome with no second dispatch. UV-clear / other-challenge -> 401 passkey_refused, stale -> 410 decide_expired, wrong-operation pending -> 403 wrong_op_class, all with nothing dispatched (fake keeper/executor verb logs in tests). Phone snapshot gains decide_cards and the phone page offers the UV prompt (start -> credentials.get userVerification required -> finish). (S5/R4) New src/remote/workbench-proxy.ts mounted on the Horizon remote listener only at /workbench/*: operator-role ledger session only (device-role 403 forbidden_workbench on every path before proxying, audited; unauthenticated 401; operator with no workshop configured 503), prefix stripped, Host rewritten to the loopback workshop target, Origin and Horizon cookie dropped, Authorization overwritten server-side with the workshop key read at request time (workshopKeyToken over WorkshopConfig.key_path, same 0600 rule; no new config keys). Method/body/streamed responses pass through; websocket upgrade bridges /terminal/stream and /browser/stream via Bun server upgrade + client bridge with the injected bearer (spike-proven on Bun 1.4.0, queued sends until upstream open), other upgrade paths refuse closed 426. A missing/unsafe key or non-loopback target refuses closed (502) with nothing sent upstream. (S8/R8) Catalog same-commit rows with census/design regeneration: device.lesson.decide + device.case.task.complete (P2, refused_today false, missing [durable_principal_binding] only), workbench.proxy (P1, enforced_today true), operator.passkey.enroll and bootstrap.redeem proper rows replacing Lane A's four non-operation census entries (GET /m/pair-bootstrap stays a non-operation page), and device.pair.authorize/device.pair.request notes recording the operator authorizer (no enforcement flip: authority_sea_forge remains missing). Params schemas + param-binding entries for every new row; route census script learns prefix mounts. Gateway apply safeguards carried forward from rev61 unchanged: pending owner sudo apply of stage eeeba1842d6493a42ac21722cb6ce18460163c4c824861a87a9cd66e51da9418 (gateway-stage-task0), expected ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177, server sha256 5fbf40f1f70ec713182bcfc1c542741ff9ebdb1f13ea29a8f770edc1e8c175d1, relay sha256 d82fa5deb413097437f2ec89c5b244f118737ded1c86fbf22cd3cd6f0c1c010c, bun sha256 33d56b070be6a9e3da0ab013038b43d1645d0534ca811ecdba4472599117eb4b; STOP if the printed fingerprint differs (key rotated) and keep live server.yaml key_id sea-forge-gateway-v1 authoritative.

**Verified:**

- Red first: test/remote-decide-uv.test.ts failed 8/8 pre-implementation (decide routes 404; rig gate absent) and test/workbench-proxy.test.ts failed on the missing proxy module; both green post-implementation (decide 8 pass, proxy 9 pass)
- Local (bun 1.4.0): tsc --noEmit clean; bun run check ok; route census ok (85 answered routes, prefix mount enumerated); param-schema binding ok (77 handlers); design/contract consistency ok (14 comparisons); boundaries ok
- Local targeted (23 files: remote-decide-uv, workbench-proxy, remote-*, identity-*, pending-*, desk-decide/pairing): 393 pass / 1 fail — the one failure was NE-35's whole-file source-order proxy in identity-remediation-3 (new decide handlers check closed vocabulary up front); fixed by scoping the assertion to the command path it protects (d10ec86), re-run 18/18 pass. No other expectation migrated; the identity-contract null-evidence governed set intentionally gains bootstrap.redeem (S8 commit).
- WS spike (Bun 1.4.0, before S5 implementation): server.upgrade + Bun client WebSocket with headers bridges text both ways with queued sends until upstream open and the injected authorization visible upstream; the bridge is implemented on that evidence and proven end-to-end in test/workbench-proxy.test.ts against a fake upstream websocket. Non-stream upgrades refuse 426 workbench_upgrade_unsupported; upgrade without a Bun server refuses 426 workbench_upgrade_unavailable.
- Remote rb.sh job 20261212-194309-17903f (worker, worktree snapshot at d10ec86, skip-worktree domain procedure with ln -sfn .sea/interaction domain recreated in-job and restored locally after): bun install --frozen-lockfile, bunx tsc clean, bun run check ok, census 85 ok, param binding 77 ok, design consistency 14 ok, ten suites (remote-decide-uv, workbench-proxy, identity-contract, remote-controller, remote-sessions, remote-bootstrap, remote-operator-enroll, remote-enrollment, desk-decide, identity-remediation-3) 208 pass / 0 fail; exit 0; check-current exit 0 fresh (snapshot 541b1ee2bcde11e1cc897c20417ab2d5c18be36fd9312387b8cdfc9c4238ebee) measured in the snapshot-equivalent stripped-domain state
- A first remote submission with --git-ref HEAD snapshotted the base commit 793bdea (census 76) instead of this lane's worktree; it exited 0 but verified the base, was discarded, and is not counted as evidence for this lane
- Phone script syntax: the rendered /m page module script parses clean (new Function compile check); the live-browser leg is NOT_RUN (below)

**Limits:**

- Live legs NOT_RUN: no real tailnet origin or real phone/desk passkey ceremony (software authenticator seam only); no real Workbench browser/terminal via the proxy (fake Bun.serve upstream only, HTTP + websocket bridge proven against it); WB base-path support under /workbench is the WB lane (S6), this lane only strips the prefix
- Staged install NOT_RUN (carried): no sudo, no /run/godspeed-sea-forge or /var/lib/godspeed-sea-forge writes, no systemd changes in this lane
- Desk case.task.complete remains refused_today:true on the desk route by design (desk behaviour unchanged); the P2 execution this lane adds rides the device.case.task.complete row, whose desk counterpart stays frozen
- Worktree remote-build strips the tracked domain -> .sea/interaction symlink before sync: jobs used the skip-worktree procedure and recreated the link in-job (`ln -sfn .sea/interaction domain`); the local worktree link was restored and skip-worktree cleared after each submit
- Existing untracked .sea/interaction/interaction (a self-referential symlink present since lane setup) is left untouched and not committed (carried)
- Replay durability is store-backed (request + outcome rows) with one fail-closed window: a crash between the effect and its outcome recording leaves the pending record applied with no recorded outcome, so a retry answers decide_not_pending and never re-dispatches
- Proxy token injection trusts the workshop reader's 0600 rule (workshopKeyToken): a missing, empty or world/group-readable key file refuses closed 502 with nothing proxied upstream

**Next:** Coordinator: route the local lane commits (3f55c60 S4, faeb813 S5, f9041d1 S8, df35dfa phone prompt, 96857fc EGM, d10ec86 NE-35 scope, this rev64 status) into the #141 merge sequence; nothing pushed from this lane. Live legs (real tailnet + phone UV passkey deciding a lesson/case step, real Workbench UI + terminal/browser streams through the proxy) remain NOT_RUN until the owner tailnet/install exists and the WB base-path lane (S6) lands. Owner: pending sudo gateway apply per safeguards in the summary remains the live-leg prerequisite.

**Evidence:**

- src/app.ts
- src/remote/server.ts
- src/remote/phone.ts
- src/remote/workbench-proxy.ts
- src/remote/EGM.md
- src/adapters/workshop.ts
- src/capabilities/remote-decide-records.ts
- contracts/identity/v1/operations.yaml
- contracts/identity/v1/params.yaml
- scripts/check-route-census.ts
- scripts/check-param-schema-binding.ts
- test/remote-decide-uv.test.ts
- test/workbench-proxy.test.ts
- test/identity-remediation-3.test.ts
