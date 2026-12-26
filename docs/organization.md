# Organization

The Organization view turns written procedures into a model you can approve, compare with what happened, change on paper and put to work. Open it from the desk's sidebar, or press Ctrl+6.

## What it needs

- DomainForge with the institution projection (0.24 or later). Set `HORIZON_DOMAINFORGE_BIN` if it is not on your path.
- Workbench, only for **At work**.

## The five places

**Documents.** Give it text or Markdown files. It lists every clause and what it could not read. It asks you where documents disagree, name nobody, or cannot be checked. Your answers become sources of their own; they are never shown as the document's words. **Have an agent read them** asks your Workbench agent for a second reading. Every quote is checked against your text, and anything it added is marked as proposed.

**Model.** Who does what, in what order, and the clause behind each step. Approving it is confirmed with a code typed in the terminal where Horizon runs. Nothing else on this page can happen before that.

**Records.** Load an export (CSV, or one JSON object on each line) with `record_id`, `case_id`, `operation`, `actor` and `at`; `role`, `outcome`, `evidence` and `fact.<name>` are optional. You see where practice differs from paper, and what the records cannot tell. A step without a record is "not recorded", never "not done". Records never change the model.

**Alternatives.** Change a step, or add one, and see what that opens up. **Run it** plays the same cases through each arrangement. The results are simulated; the numbers they rest on are listed above them, and each says whether it came from your records or is an assumption. Adopting an alternative needs the terminal again.

**At work.** Say who holds each role: a person, an AI expert, a fixed check, or nobody yet. Workbench refuses a holder that breaks a rule, such as one expert both doing and reviewing a step. You can change a holder later; the organization stays the same, and open cases keep who they started with.

## Three approvals, and none implies another

| You decide | Where |
| --- | --- |
| This is our organization | Model, confirmed at the terminal |
| These holders may start work | At work, confirmed at the terminal |
| SEA-Forge's records mean these steps | SEA-Forge, by someone its policy lets approve for this organization (its ADR-019) |

## Try it

`examples/organizations/` holds three:

- `plant/`: an invented quality department, with documents that disagree and seeded records. The records are synthetic.
- `research/`: an institute that does not exist yet, described from one capability. Tick **This organization does not exist yet**.
- `godspeed/`: `records-from-github.ts` exports how a repository really delivers, to set beside the FDE procedure in GodSpeed's public SOP.

## What it does not do

- The check for gaps in an arrangement searches every state it can reach within its limits. It is a search, not a proof.
- A simulation is only as good as its numbers. It never counts as evidence of what happened.
- It does not tell a person from an agent that uses the same account. Your records would have to.
