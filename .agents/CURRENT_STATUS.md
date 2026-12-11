# Current status

**Status revision:** 55

**Stage:** SEA-Forge #227 Horizon local governed-case writer retirement (Horizon)

**Summary:** Local governed-case writer retired (#227, OR1-OR6): `openCase()` hard-deleted from workspace-records (no production caller existed at c53904a; desk POST /desk/case and phone device.case.open already keeper-only with refusal, never a local fallback). `horizon-cases` is read-only forever: no code path writes it again; `OpenCase`, `CASE_COLLECTION`, `checkPurpose`, `latestCase` kept as the legacy reader surface, rows listed/opened under original keys, `latestCase` fallback semantics unchanged (keeper-open wins, legacy only otherwise, OR5). Legacy labelling is additive (OR3): `source:"horizon"` unchanged, `DeskCase.legacy` added and set by `deskCases`, rendered with legacy words + `data-legacy` in Nav/Explore/Inspector; keeper cases render unlabelled. Notebook placements on legacy refs remain allowed and untouched (OR2, notes.ts unchanged). Committed fixture `test/fixtures/convergence-legacy-case.json` + test-only seeder `test/support/legacy-case.ts` (sole `horizon-cases` writer in tests) seeded and replayed green before deletion (OR6); replay asserts no keeper authorisation verb or payload for the legacy ref and byte-identical store rows. AC5 coverage test inventories 24 local kinds: every kind but `horizon-cases` has a live writer+reader; `horizon-cases` asserted reader-only/labelled/no production writer. No migration of stored rows. Explicit non-goal (OR4): the `handoff.send` frozen catalog gate is excluded from #227 (separate owner ruling after #227); operations.yaml/frozenGate untouched, evaluated branch stays behind the gate as at revision 54. Route A delegated hand-off posture as at revision 54 otherwise unchanged (record-only admit, joined binding read with delegator presentation, typed stage refusals, zero invokes on refusal).

**Verified:**

- TDD red first: new test/desk-legacy-case.test.tsx + test/record-kind-coverage.test.ts 7 fail pre-labelling/pre-deletion (legacy flag/labels absent, local writer still present); fixture+seeder+labelling then green BEFORE deletion (desk-legacy-case 5 pass; migrated desk-case-open + desk-settlement-surface + desk-legacy-case 36 pass) per OR6. One seeder defect found and fixed in the red phase (singular seed wrote both fixture rows -> desk-case-open localCaseCount 2; fixed to seed the first row only)
- Targeted local suites --timeout 120000 post-deletion: desk-legacy-case + record-kind-coverage + desk-case-open + desk-settlement-surface 42 pass; remote-sessions + notes + workspace-onboarding + desk-get-no-writes 39 pass
- Grep proof post-deletion: no `function openCase` in src (only the coverage test's absence regex), no workspace-records `openCase` import in src/test, no `collection: CASE_COLLECTION` write in src (sole hit is test/support/legacy-case.ts); remaining src `openCase` names are the remote keeper delegation (`deps.openCase`, keeper-only) and the desk status field, not the retired local writer
- bun test (full local suite, --timeout 120000): 1901 pass, 16 skip, 0 fail (201 files); bun run check ok; tsc --noEmit clean (local ./node_modules/.bin/tsc)
- Remote rb.sh job 20261211-145220-c553da at 3fe79b9 (bash -lc, bun install --frozen-lockfile inside; domain symlink recreated on the worker inside the job): succeeded, exit_code 0 — bunx tsc --noEmit clean and bun test across desk-legacy-case/record-kind-coverage/desk-case-open/desk-settlement-surface/remote-sessions/notes/workspace-onboarding/desk-get-no-writes all pass (the remote summary parser reports 0 cargo-style tests; exit_code over the && chain is the evidence). Domain symlink restored in the lane after the run (skip-worktree cleared)

**Limits:**

- Live keeper journey NOT_RUN and live Workbench journey NOT_RUN: fake seams only (managed/stateful fake keepers, recording keeper asserting no authorisation verb for legacy refs). Staged install with real legacy data NOT_RUN (owner session); no migration runs and stored rows are untouched by construction.
- App-boot worker symlink class: the worker strips the tracked domain/ symlink (rb.sh skip-worktree); recreated on the worker inside this job so the app-boot suites ran remotely with exit 0, and restored in the lane locally afterwards. Pre-existing env class unchanged.
- The `handoff.send` frozen catalog gate is NOT lifted and NOT_RUN as a journey: explicit non-goal (OR4, separate owner ruling after #227); operations.yaml and frozenGate untouched, so the evaluated branch remains unreachable via desk send until the catalog row flips, as at revision 54.
- Committed locally on ticket/227-writer-retirement (two code commits plus this status); not pushed/PR'd/merged by the author — coordinator merges.

**Next:** Coordinator merges ticket/227-writer-retirement; the handoff.send gate lift is a separate owner ruling after #227; staged-install legacy-data check remains an owner session.


## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
