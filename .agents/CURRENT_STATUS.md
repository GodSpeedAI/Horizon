# Current status

**Status revision:** 57

**Stage:** handoff.send gate lift + retryable failed-start recovery (Horizon, PR #95 follow-up)

**Summary:** Carry-forward from rev56 (gate lift stands: `handoff.send` runs at the P3 maximum `enforced_today:false, refused_today:false`, `missing:[evidence_A3_UV, pending_record]`, siblings untouched, no A3-T confirmationGate) plus the CodeRabbit Major on PR #95 fixed: a hand off whose keeper add succeeds but whose `case_advance` fails no longer directs the person to Start it under Work (`/desk/start`/`run.start` still always 403, R4) with the draft rotated and the row's Confirm lost. `deskHandoffCore` now returns a typed retryable 502 `not_started` refusal before any assignment (no workshop invoke), keeps the draft unrotated, and settles the conversation row `partial` with Sent done / Started refused stages and step refs. Pressing Confirm again (the composer preview is retained on a non-ok send; conversation Try again on a hand-off row re-previews the same draft) resends byte-identically: the add replays under the persisted request id (deterministic step id per draft, keeper request-id replay — one step applied), then advance and assign run as normal on both exploratory and evaluated paths. Guidance in the send message, the Started stage, and `retryStart` no longer points at `/desk/start` for this leg. `run.start` gate and sibling catalog rows unchanged; #227 writer retirement (rev55) and Route A posture otherwise unchanged.

**Verified:**

- TDD red first: new retry tests in test/handoff.test.ts (exploratory) and test/assignment-delegation.test.ts (evaluated, HTTP) failed pre-fix for the expected reason — both received 200 with the old Start-it-under-Work partial instead of the retryable 502; 35 pass in the same files
- Targeted local suites --timeout 120000: handoff + assignment-delegation + desk-handoff-stages + conversation + desk-review + desk-start-scope + workshop-case-handoff + desk-gap-words + desk-conversation 104 pass; desk-words + desk-commitment + desk-window + identity-remediation + identity-remediation-4 56 pass; local tsc --noEmit clean
- Retry evidence in the new tests: advance fails once -> 502 outcome not_started, same draft_id kept (GET /desk/draft unchanged), plan has the one added step, zero assign/workshop invokes and (evaluated) zero delegate admits; row settled partial with Sent done / Started refused and step+draft refs; keeper recovered -> identical send returns 200, keeper received exactly 2 real adds under one shared request_id with byte-identical item (applied once), advance retried, assign executed once (exploratory words / evaluated admit->verify->WB-admit->start), draft rotates only then
- Remote rb.sh job 20261211-171017-f64f89 at 8b571c4 (snapshot afc4b39501a4b674e225b57a10fe932b8d5ce7ded97493ff8314a9ee45f716ad, bun install --frozen-lockfile inside, domain symlink recreated in-job): succeeded exit_code 0 — bunx tsc clean, bun run check ok, design-consistency (14) / dispatch-coverage (32) / route-census (71) / param-schema-binding (72) / ledger-freeze ok, targeted suites 104 pass 0 fail, full suite minus the 3 worker-env files (app/acceptance/fde-parity, see rev56 limits) 1853 pass 33 skip 0 fail across 198 files. Domain symlink restored in lane afterwards

**Limits:**

- Live keeper journey NOT_RUN and live Workbench journey NOT_RUN: replay/idempotency evidence is the documented keeper request-id contract (src/adapters/request-id.ts, src/adapters/sea-forge-case.ts) mirrored by the fake keepers (replies checked by request_id before precondition) plus deterministic per-draft step ids (src/capabilities/handoff.ts). Staged install NOT_RUN (owner session)
- Conversation Try again -> re-preview wiring (src/ui/desk/Conversation.tsx) is render-tested only (SSR suites); there is no DOM click harness in this repo, so that one click path is NOT_RUN as interaction — the server/composer retry it lands on is HTTP-tested end to end
- A retry whose case changed meanwhile still refuses honestly (preview_out_of_date on the also-starts/precondition checks before any replay), and a retry with assign:true while no agent is offered still refuses not_connected before the add is replayed — pre-existing send semantics, unchanged
- Worker env class unchanged: rb.sh strips the tracked domain/ symlink on every invocation (recreated in-job, restored locally after); full-suite remote evidence excludes app/acceptance/fde-parity for the worker uv/Chromium gaps recorded at rev56
- Committed locally on ticket/handoff-gate-lift (one fix commit plus this status); pushed to the same PR branch for review, not merged by the author — coordinator merges

**Next:** Coordinator merges ticket/handoff-gate-lift (PR #95) after resolving the CodeRabbit thread from this fix; final post-commit remote job + --check-current cited in the coordinator report. Slice B (confirmationGate wiring) remains a separate future owner decision; live keeper/Workbench journeys and staged install remain NOT_RUN (owner session).


## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
