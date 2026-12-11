# Current status

**Status revision:** 52

**Stage:** SEA-Forge #225: keeper settlement disposition and pinned evidence in the Horizon inspector

**Summary:** The case inspector now shows the keeper's criterion-decision settlement for a case's runs through the shared cognate.surface/2 contract on published Cognate 0.19.0 (split-R10): `run_get`/`run_list` and a full case overview join the keeper readers (`run_ids` kept on horizon steps), a run-bound ReferenceReader resolves only exact revision/digest matches, and a pure builder mints workshop-#220-scheme pinned refs conservatively (material digest recomputed jcs-nfc; criterion/observation refs only when the record honestly carries their digests). The disposition shown is the SEA outcome labelled as the settlement disposition; workshop review acceptance is not reproduced and its ladder fields read explicit unknown. Historical payloads dispatch via the versioned reader (/2, migrated /1 and /0, unsupported/malformed visible with historic payload) or the existing horizon panel parser labelled read-only legacy; legacy cases render unchanged. Keeper-down reads fall back to last-known surfaces in-process, else explicit unavailable, with local history readable and zero start verbs from inspector paths. `cognate-ui-astryx` is now a direct exact dependency (it was transitive-only and a fresh worker install did not hoist it).

**Verified:**

- bun test (full local suite, `--timeout 120000`): 1864 pass, 16 skip, 0 fail (198 files), including new `test/desk-settlement-surface.test.tsx` (18 tests mapping AC1–AC5)
- `bun run check` ok (tsc clean); boundaries ok; cognate pins/single-cognate ok (29 packages @ 0.19.0)
- `HORIZON_SEA_FORGE_ROOT=/home/sprime01/projects/sea-rs just contract-checks`: design consistency ok, 37 facts verified at 07af27e996c2
- `bun run build:desk` ok (shared renderer bundles; Astryx stylesheets already concatenated by `scripts/build-desk.ts`)
- Remote rb.sh job `20261211-014228-3283e6` exit 0: 16/16 domain-free #225 tests pass on the worker

**Limits:**

- Live SEA keeper journey NOT_RUN: no SEA-Forge cell in this lane; the fake keeper socket is the seam (keeper verbs are conformance-tested SEA-side). Staged live-cell proof remains an owner session.
- Remote worker strips the `domain/` symlink, so the 2 app-level #225 describes (desk state wiring, keeper-down at the server) ran locally only; the other 16 passed remotely. Local full suite is the desk evidence.
- Split-R10 deferral: verified-assignment admission and assignment-bound evidence refs (#120/#226, `assignment_binding_get`) are out of scope; assignment-kind refs resolve explicit unavailable and are never shown as verified. On SEA main's decision view (no criterion/observation digest), those two refs are omitted honestly while their ids stay in keyValues.
- Panel-grammar cutover and local writer retirement are #227; `horizon.surface` payloads still decode through the existing parser, read-only.
- Not pushed: local commits on `ticket/225-horizon-surfaces` await coordinator review.

**Next:** Coordinator review and merge decision for SEA-Forge#225; live-cell proof (staged ignite cell, real socket) remains an owner session.


## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
