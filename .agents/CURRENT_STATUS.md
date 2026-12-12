# Current status

**Status revision:** 60

**Stage:** SEA-Forge#142 S1 (Horizon half): one W3C traceparent per desk draft, carried to the workshop; desk row records WB runId + trace_id

**Summary:** Horizon mints a W3C traceparent (`00-<32 hex>-<16 hex>-01`, crypto randomness) when the desk draft is created, keeps it in the draft row, reuses it on a retry of the same draft, and mints a fresh one for a new draft (R2). The draft's traceparent rides Cognate 0.23.0's optional `traceparent` request field through the transport wrapper on `expert.converse`, `session.caseAssignment.admit` and the assigned start; the Connect transport turns it into the W3C `traceparent` header. Absent or malformed values are never fabricated: no field is sent and no `trace_id` is recorded, and the exploratory payload is otherwise byte-unchanged. The desk row now records the Workbench run id (evaluated starts, previously dropped) and the trace-id part beside the existing assignment refs (R7); correlationId grammars are untouched (R8). Cognate pins/overrides bumped 0.22.1 → 0.23.0 in lockstep (all 29 `@godspeedai/cognate-*` names verified at 0.23.0 on the npm registry; `bun.lock` regenerated), in a separate `build(deps)` commit. Task 0 (PR #96) is merged at this branch's base; closure pin stays `0a10c20d…` and the derived Cognate world ref stays `a4b936de…1cbc` under DomainForge 0.23.0.

**Verified:**

- npm registry: all 29 `@godspeedai/cognate-*` names used by dependencies+overrides resolve to 0.23.0 (checked before bumping; none missing)
- `check-cognate-pins` ok (29 lockfile entries, exact versions from registry.npmjs.org); `check-single-cognate` ok (29 packages, one copy each @ 0.23.0); `check-world-ref` ok (closure `0a10c20d22ee11a184165005a553390e7a45ce0b858773e2220e442eb0cf9d2b`, cognate `world:horizon@sha256:a4b936deacc8ae90f2566317620a20ec9a4551831ef7e486c103b246cb6e1cbc`, `@godspeedai/domainforge@0.23.0`)
- `bun x tsc --noEmit` clean; `bun run scripts/check.ts` ok; `bun run scripts/check-boundaries.ts` ok
- local targeted suites under Bun 1.4.0: `assignment-delegation`, `workshop-case-handoff`, `handoff`, `desk-handoff-stages`, `trace-correlation` → 59 pass, 0 fail, 404 expect() calls (`--timeout 120000`)
- `test/trace-correlation.test.ts` fake seam is Cognate's real `serveRuntime` over a real Connect transport: the serving layer records the same traceparent as the header on `expert.converse`, `session.caseAssignment.admit` and `startAssignedRun`; a retry of the same draft reuses it; a new draft is fresh; an absent value sends no field
- remote `rb.sh` job `20261212-171115-66ede9` (worker Bun 1.4.5, commit `34719a7`; the tracked `domain` symlink is recreated inside the job because worktree mode strips it): `bun install --frozen-lockfile`, tsc, the five suites (59 pass, 0 fail), `check-cognate-pins` ok, `check-world-ref` ok; exit 0; `rb.sh status … --check-current` fresh (snapshot `84b36c06…` == current, exit 0)
- desk row coverage: evaluated HTTP send asserts `body.trace_id` (32 hex), `body.run_id` (`wb-run-1`), identical traceparent on admit and assigned start, and row refs `{trace_id, run_id, sea_assignment_id}`; exploratory send asserts `body.trace_id` + `refs.trace_id` and no `run_id`
- absent/malformed coverage: `assign()` and `handOffDelegatedStep` add no traceparent option/field for undefined, malformed or empty values

**Limits:**

- Live joined leg NOT_RUN: real Horizon desk → WB Connect → SEA keeper → admit → StartAssignedRun → settlement → sxr ingest with one trace_id observed at every hop needs the owner's sudo-installed restaged gateway (Task 0 apply) and an x86_64 server+relay pair; not attempted in this lane
- Staged install NOT_RUN: no sudo, no `/run/godspeed-sea-forge` or `/var/lib/godspeed-sea-forge` writes, no systemd changes in this lane
- Remote `check-single-cognate` fails on the worker only because worker Bun 1.4.5 nests duplicate identical-version copies of `cognate-react`/`cognate-ui-astryx` under `cognate-cli/node_modules`; CI pins `BUN_VERSION` 1.4.0 (same as local) where the gate is green (29 packages, one copy each) — environment, not a pin defect
- Worktree remote-build mode strips the tracked `domain → .sea/interaction` symlink before sync, so desk/boot tests on the worker need `ln -s .sea/interaction domain` recreated inside the job; the local worktree link is restored after each submit
- Existing untracked `.sea/interaction/interaction` (a self-referential symlink present since lane setup) is left untouched and not committed

**Next:** Coordinator routes S1 into the #142 merge train with S2/S3 (Cognate 0.23.0, already published), S4 (sxr `trace_id`), S5/S7 (WB) and S6 (SEA spans/logs). After the owner's sudo gateway apply, run the live joined leg asserting one trace_id at the desk row, WB `run.started`, SEA decision and sxr observation (gated like `J-CGE-221`).
