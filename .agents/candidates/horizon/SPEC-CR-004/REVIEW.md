# Independent review of SPEC-CR-004

Reviewer: Codex CLI, read-only, not involved in the writing. Date: 2026-12-23. Builder: a Claude session.

| Object | Outcome |
|---|---|
| `horizon.agent.spec.yaml` 1.3.0, `f854e2c73e4f3e11e2525fb7fd805008f35e3c05aa0cef81c96df55226386c10` | "No approval-blocking defect found in the specification text." |
| `S1-CAPTURE-NOTE.prereg.yaml` (draft) | Last verdict: REVISE, three missing negative tests. They were added afterwards and have not been reviewed again. |

The reviewer gave one verdict for both files together, so there is no plain ACCEPT. The preregistration cannot be used as
it is: it needs a reviewed revision 2 before any run counts.

What the rounds changed:

1. The approval object became the complete assembled specification instead of a page describing it. The other increments
   of the design got their own requirements. Confirmation, freshness, receipts and rollback were defined.
2. Conditions of #76 and #78 lost in condensing them were put back: owner match on each read, a selection the server
   observed itself, retention, the two ways to ask a model, the deployment profile.
3. The retention rule no longer conflicts with the settlement deadlines of REQ-NAV-012. This was the last change to the
   specification text.
4. One round read a stale build of the files, after the generator had failed. Its one new finding was valid and is fixed.
5. The later rounds found only rules without a test. Each S1 rule now names its tests in the preregistration.
