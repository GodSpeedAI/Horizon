# Current status

**Status revision:** 50

**Stage:** Managed case opened from Horizon through the keeper (#224)

**Summary:** The desk and phone open cases only through the SEA-Forge keeper now: the form fetches case_entry_options and requires an explicit template choice (first offered preselected), the purpose line is passed as params.purpose only when the chosen template declares a purpose parameter (otherwise disabled with a visible hint), preflight blockers and commit refusals surface verbatim through the existing caseError channel, and commit pins policy.yaml (CELL_POLICY) explicitly. The attempt (request_id, template, params, preconditions) is persisted in horizon-ui-state before commit; a lost-reply retry resends the byte-identical body under the same id, and the id bumps only after a definite refusal. Keeper unavailable or an empty catalog is an explicit state with no local case. Both local writer call sites (desk, phone) are replaced; legacy horizon-cases rows stay readable and labelled, and the open case prefers a running keeper case. Ignite materializes the seed templates into fresh cells through the seed port's shared copy path.

**Verified:**

- bun test (full local suite): 1844 pass, 16 skip, 0 fail (197 files), including new test/desk-case-open.test.ts (11 tests against the fake keeper) and test/ignite-templates.test.ts
- bun run check: ok (tsc --noEmit clean, local_operator config ok); boundaries: ok
- just contract-checks with HORIZON_SEA_FORGE_ROOT set to the SEA-Forge checkout: design consistency ok (14 comparisons), 37 facts verified at 07af27e996c2
- params.horizon_case_open now names template_ref; design tables regenerated (scripts/gen-design-tables.ts)

**Limits:**

- Real keeper socket journey NOT_RUN: no sea-forge binaries in this lane; the fake keeper is the seam (the keeper verbs themselves are conformance-tested SEA-side).
- No template in tree currently declares a purpose parameter (seed templates use release_name/inbox_name), so on a fresh ignite cell the purpose line is disabled with its hint until a template declares purpose.
- Phone open-case has no template choice: it prefers the first offered template declaring purpose, else the first offered; device attribution lives in the remote audit, since the keeper records on_behalf_of.
- Not pushed: local commits on ticket/224-managed-case await coordinator review.

**Next:** Owner staged-install/live-cell session remains NOT_RUN (see Limits); coordinator review of ticket/224-managed-case next.

## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
