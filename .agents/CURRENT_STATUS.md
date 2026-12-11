# Current status

**Status revision:** 54

**Stage:** SEA-Forge #226 Route A L3 + PR #93 CodeRabbit review fixes (Horizon)

**Summary:** Route A delegated hand-off as at revision 53 (Cognate 0.20.0 pins; record-only `assignment_delegate_admit`, joined `assignment_binding_get`, desk evaluated path admit -> verify checklist -> workshop admit -> assigned start with typed stage refusals and zero invokes on refusal; Episode / Case Assignment / link / Case-Step Correlation kept distinct; assignment pinned ref resolved through the binding read only; exploratory expert.converse shape byte-unchanged), plus the six PR #93 CodeRabbit review fixes at their owning seams: the binding read now presents the operator as `on_behalf_of` matching the admission that recorded them as delegator (SEA serves that read only to the link's delegate or delegator as effective actor, so a service-only read was hidden and stopped the hand-off after admission; the change is limited to that verb and the fake keeper now enforces the same entitlement with the effective delegator), a configured non-USD money unit (EUR) is preserved instead of being replaced by the USD default, settling a waiting preview row merges the verified assignment refs (sea_assignment_id, episode_ref, link_id) into that row beside its own refs, the desk preview card renders the assignment approval (delegate, domain meaning, budget ceilings) for evaluated agent hand-offs only (exploratory and review previews unchanged), and the desk agent offer is based on delegate access checked whichever way the classic operator access stands (a review keeps the classic offer and its expert/workspace checks). Delegation tests are self-contained under name filters. Route A posture is otherwise unchanged: frozen-catalog send gate caveat, typed stage refusals, zero invokes on refusal, exploratory path untouched.

**Verified:**

- TDD red first per thread: test/assignment-delegation.test.ts 4 fail (service-only binding read served ok, money unit USD not EUR, delegated offer true with missing delegate key, review preview words delegated), test/conversation.test.ts + test/desk-commitment.test.tsx 3 fail (update/settle refs lost, approval not rendered); thread 6 confirmed pre-fix by isolated runs (--test-name-pattern re-admission reused:false, keeper-backed reader refused)
- Targeted local suites --timeout 120000: assignment-delegation + workshop-case-handoff + handoff + desk-settlement-surface + desk-handoff-stages + sea-forge-wire + config/config-bindings/setup-config 93 pass; conversation + desk-commitment + desk-words + desk-start-scope + desk-review + desk-case-open + adversarial-case-keeper + workshop-assign 90 pass; desk-conversation + adversarial-workshop + workshop-key-secrecy + seed-workshop 41 pass
- Isolated name-filter runs pass: re-admission, keeper-backed reader, fake keeper records both verbs, binding read presents the delegator
- bun test (full local suite, --timeout 120000): 1890 pass, 16 skip, 0 fail (199 files); bun run check ok (tsc --noEmit clean)
- Remote rb.sh job 20261211-141814-e85e57 (bash -lc, bun install --frozen-lockfile inside): bunx tsc --noEmit ok (worker has no node for the tsc shim); 40 pass across workshop-case-handoff/sea-forge-wire/workshop-assign/config suites; 19 pass across the assignment-delegation keeper/evaluated/evidence/exploratory/config describes. The 4 app-boot tests (desk preview + desk offer describes) were excluded remotely and ran locally: the worker strips the tracked domain/ symlink (pre-existing env class)

**Limits:**

- Live SEA keeper journey NOT_RUN and live Workbench journey NOT_RUN: fake seams only (stateful fake keeper now enforcing delegate/delegator entitlement; recording workshop fake). Staged install (owner sudo), pg0 and live delegate-session issuance remain owner sessions.
- The desk send route stays behind the existing frozen catalog gate (handoff.send refused at this freeze, #227 territory): unchanged by this revision; the evaluated branch is wired after add+advance and proven directly, at preview, and at the conversation settle seam.
- Remote app-boot tests NOT_RUN on the worker (domain/ symlink stripped in snapshots; pre-existing env class, green locally). Domain symlink restored in the lane after remote runs.
- Episode/delegation counters are proposed as n/k = 1/1 (SEA validates fail-closed); review steps keep the exploratory path; no evaluated review delegation is claimed.
- Pushed on ticket/226-horizon-delegation for coordinator merge (Horizon merges via merge commits; not merged by the author).

**Next:** Coordinator merges PR #93; live joined SEA admission -> WB admit -> assigned-start journey at pinned refs remains an owner session.


## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
