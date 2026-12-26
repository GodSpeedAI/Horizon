# Organization

The Organization view turns written procedures into a model you can approve, compare with what happened, change on paper and put to work. Open it from the desk's sidebar, or press Ctrl+6.

## What it needs

- DomainForge with the institution projection (0.24 or later). Set `HORIZON_DOMAINFORGE_BIN` if it is not on your path.
- Workbench, for **Have an agent read them** and for **At work**. Everything else works without it.

## The five places

**Documents.** Give it text or Markdown files. It lists every clause and what it could not read. It asks you where documents disagree, name nobody, or cannot be checked. Your answers become sources of their own; they are never shown as the document's words. **Have an agent read them** asks your Workbench agent for a second reading. Every quote is checked against your text, and anything it added is marked as proposed.

**Model.** Who does what, in what order, and the clause behind each step. Approving it is confirmed with a code typed in the terminal where Horizon runs. Nothing else on this page can happen before that.

**Records.** Load an export (CSV, or one JSON object on each line) with `record_id`, `case_id`, `operation`, `actor` and `at`; `role`, `outcome`, `evidence` and `fact.<name>` are optional. You see where practice differs from paper, and what the records cannot tell. A step without a record is "not recorded", never "not done". Records never change the model. Under **At work** you can add what another system recorded about the same cases; its `case_id` is the case's name in Workbench. Where two systems disagree about a fact, neither is believed.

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

## See one organization's whole life

The Millbrook plant in `examples/organizations/plant` is the reference organization. One command takes it from its procedures to what its people did, with a real Horizon, Workbench, DomainForge and browser, and throwaway data:

```sh
bun run build:desk
HORIZON_DOMAINFORGE_BIN=<domainforge 0.24 or later> bun run organization:lifecycle <Workbench checkout> --out <folder>
```

1. Three procedures are read. Where they disagree, approval is refused.
2. A person settles the questions and approves the model with a code from the terminal.
3. Alternatives are simulated on the same cases.
4. People take the roles. One person in two roles that must stay apart is refused. Five cases are worked.
5. What was done, in Workbench and in the plant's own log, is set beside the model. Thirteen departures are planted; the run fails if one is missed or one is made up.
6. The organization answers with version 2. Version 1 and its cases stay as they were.
7. With `--sea-forge <checkout>`, SEA-Forge's own code reports the same organization's work under an approved binding.

The folder then holds `REPORT.md`, `result.json`, the approved model and a picture of each stage. The plant and its people are invented, a script plays them, and no AI model is called.

## What it does not do

- The check for gaps in an arrangement searches every state it can reach within its limits. It is a search, not a proof.
- A simulation is only as good as its numbers. It never counts as evidence of what happened.
- It does not tell a person from an agent that uses the same account. Your records would have to.
