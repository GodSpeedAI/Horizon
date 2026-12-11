# Current status

**Status revision:** 53

**Stage:** SEA-Forge #226 Route A L3: delegated hand-off under the managed case assignment (Horizon)

**Summary:** Cognate pins move 0.19.0 -> 0.20.0 (all 29 packages verified published at 0.20.0, `bun.lock` regenerated; pins/single gates green locally). The keeper client gains record-only delegate admission (`assignment_delegate_admit`) and the joined binding read (`assignment_binding_get`). The desk evaluated path composes the configured AssignmentApproval (operator-visible in the handoff preview), admits with the configured `delegate_principal`, verifies the binding read before any workshop call (case/assignment/episode/kind/delegate/instruction joins, expiry beyond now+300s), then establishes the assignment in the workshop as the configured agent-kind delegate (`session.caseAssignment.admit`) and starts assigned carrying only the assignmentRef. Refusals are typed by stage with zero workshop invokes recorded. Evidence keeps Episode / Case Assignment / link / Case-Step Correlation distinct on desk rows and the settlement surface; the assignment pinned ref (owner `sea-forge`, kind `case_assignment`, revision = binding digest) resolves through the binding read only, never `run_get`. Unexplored steps keep today's exploratory `expert.converse` shape byte-unchanged.

**Verified:**

- TDD red first, then `test/assignment-delegation.test.ts` (18 tests): keeper admit/read/reuse/mismatch over the stateful fake socket; happy path admit->verify->WB-admit->start against a recording workshop fake; expired/tampered/out-of-scope refusals each prove zero invokes and zero starts; admit refusal at the admission stage; assignment pinned ref resolves via the binding reader; exploratory invoke byte-identical; config delegate/approval validation; preview shows the approval and admits nothing
- bun test (full local suite, `--timeout 120000`): 1882 pass, 16 skip, 0 fail (199 files)
- `bun run check` ok (tsc clean); boundaries ok; cognate pins/single-cognate ok locally (29 packages @ 0.20.0, incl. a fresh-install copy check); `bun run build:desk` ok
- Remote rb.sh job `20261211-135340-db0786`: frozen install + pins + typecheck ok, 31 tests pass; only the app-boot preview describe fails remotely on the worker's stripped `domain/` symlink (pre-existing env class, passes locally). Worker bun 1.4.5 nests `cognate-cli` copies of cognate-react/cognate-ui-astryx on fresh install, so single-cognate ran locally only — reported, not hidden

**Limits:**

- Live SEA keeper journey NOT_RUN and live Workbench journey NOT_RUN: fake seams only (both fake keeper verbs with reuse/mismatch semantics; recording workshop fake). Staged install (owner sudo) and pg0 remain owner sessions.
- The desk send route stays behind the existing frozen catalog gate (`handoff.send` refused at this freeze, #227 territory): the evaluated branch is wired after add+advance and proven directly and at preview; an HTTP send cannot reach it until the gate lifts.
- Episode/delegation counters are proposed as n/k = 1/1 (SEA validates fail-closed); review steps keep the exploratory path; no evaluated review delegation is claimed.
- Not pushed: local commits on `ticket/226-horizon-delegation` await coordinator review.

**Next:** Coordinator review and merge decision for SEA-Forge#226; live joined SEA admission -> WB admit -> assigned-start journey at pinned refs remains an owner session.


## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
