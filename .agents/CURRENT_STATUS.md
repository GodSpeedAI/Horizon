# Current status

**Status revision:** 51

**Stage:** PR #91 review fixes: pending-attempt resend, uncertain replies, phone delegation refusal (#224)

**Summary:** CodeRabbit review of the managed-case slice fixed at the owning seams. A pending case-open attempt whose plan changed now resends the saved attempt (slot params/preconditions/request_id) instead of erroring forever, and a commit reply without case_id stays pending/uncertain under the same id instead of advancing it. Phone open-case is refused as no_device_delegation: the keeper has no path recording the device as caller with its operator as attribution (contract device.case.open, R5-03), so the shared keeper is not used under a borrowed identity; the no-choice template fallback also now refuses rather than dropping a phone purpose. params.horizon_case_open purpose is optional on the wire (template-dependent emptiness still enforced); design table regenerated.

**Verified:**

- bun test (full local suite): 1846 pass, 16 skip, 0 fail (197 files), including 2 new desk-case-open tests (plan-change resend, missing case_id stays pending)
- bun run check ok (tsc clean); boundaries ok; just contract-checks with HORIZON_SEA_FORGE_ROOT: design consistency ok, 37 facts verified at 07af27e996c2
- Remote rb.sh subset: see PR thread replies (worker snapshots omit the symlinked domain/ directory)

**Limits:**

- Real keeper socket journey still NOT_RUN (no SEA-Forge binaries in lane; fake keeper is the seam).
- Phone case-open is refused until the keeper supports device-caller identity; desk opening unaffected. This intentionally narrows the original #224 phone path per the identity contract.

**Next:** Coordinator review; live-cell proof remains an owner session. PR #91 CodeRabbit threads resolved with evidence.


## Active work carried forward

T1b (#137) 0.11.0 package alignment is on this branch. T2 and T4 are merged; the ticket worktrees `t2-horizon` (feat/t2-gateway-cell-profiles) and `t4-horizon` (feat/t4-desk-default-cell) hold the same commits.
