# SPEC-CR-004: a captured passage in a Desk note, and the case as the centre of Desk

Status: proposed. Not applied, not frozen. HORIZON-001 1.2.0 stays the frozen specification. Issue #77, design #76.

**What is approved:** the complete file `horizon.agent.spec.yaml` beside this one, version 1.3.0, SHA-256
`f854e2c73e4f3e11e2525fb7fd805008f35e3c05aa0cef81c96df55226386c10`. This page explains it.

## Intent

An operator keeps one paragraph of a page in Workbench and uses it in a note on a Desk case. Later, after the page has
changed and both products have restarted, the note opens exactly what the operator saw. The later requirements hold the
rest of the approved experience, so that no increment has to invent its own rules.

## What is added

### S1

- **REQ-SRC-001**: A capture used outside Workbench MUST be one complete paragraph of 1 to 200 Unicode code points, being the whole text of one paragraph element, selected by the operator in Inspect. The Workbench server MUST observe that selection itself, take the text from the element it observed, and bind it to the authenticated owner, tenant, browser session, navigation, element and time of observation. A text or selector supplied by the client MUST NOT replace the observed one, even if it names another valid paragraph. A selection is fresh until the page navigates or the paragraph changes, and for at most 5 minutes. A capture that is longer, cut, not fresh or without an owner MUST be refused for this use.
- **REQ-SRC-002**: Workbench MUST keep the capture as its own durable record and return the ids of the recording run, browser session and capture and a digest over the exact retained bytes. An exact read MUST come from that record, not from a list of recent captures.
- **REQ-SRC-003**: Desk MUST read a capture with a revocable credential bound to one operator, tenant and paired Desk connection that opens one exact capture per request. The owner and tenant of the capture MUST equal those of the credential, and the answer MUST hold only the observation and the display metadata allowed for it. Every other Workbench operation MUST refuse it. Its lifetime is 90 days by default and at most, or shorter by operator choice or policy; expiry is shown and renewal is an explicit act. It MUST NOT reach a note, browser, log, evidence file or model.
- **REQ-SRC-004**: A source-backed save MUST follow an explicit confirmation by the paired operator that shows source and destination together and binds the capture, its digest, the case, the note or its creation, the expected revision and the request identity. At the save the operator, tenant and access to the case MUST be checked again; a new note MUST be absent and is placed on the case by the save, and an edited note MUST be accessible and already placed on it. If any bound value changed, the save MUST be refused and confirmed anew.
- **REQ-SRC-005**: The new note revision, its pinned source, affected placements and tags, the successful activity entry and the request receipt MUST be committed together or not at all. Creation MUST expect that the note does not exist. The same request again MUST return the same receipt without a second effect; a stale revision, or the same identity with other content, MUST be refused. A refusal MAY be recorded as a refusal, without source content. It MUST NOT change a note, pin, placement or tag, nor leave a success entry or success receipt.
- **REQ-SRC-006**: A receipt MUST hold identities, revision and outcome, no source text, address or title, and MUST be readable only by the operator who made the request, in the same tenant, while that operator may access the destination. Every disclosure of a source, also on a repeated request, MUST be authorized at that moment. When access is gone the authored note stays readable and its source is shown as unavailable without its text, address or title.
- **REQ-SRC-007**: Opening the source of a saved revision MUST show the retained capture that revision was saved with, or say that it cannot. Opening the live page MUST be a separate action. A passage on a current page MUST NOT replace the pin. A writer that does not carry the pin MUST NOT remove it.
- **REQ-SRC-008**: With the feature off, new source-backed saves MUST be refused while authorized receipts, earlier revisions with their pins, and notes without a source stay readable.
- **REQ-SRC-009**: A capture is an untrusted reference for reading and citing. It MUST NOT grant authority, count as a verified finding or settle an intent. Where policy requires an observation as evidence, a positive settlement MUST NOT rest on it before the authorized evidence owner has verified its retention for the applicable review period. The deadlines and rejection rules of REQ-NAV-012 and the decision of SEA-Forge are unchanged. Capturing, saving and reopening MUST NOT call a model.

### S2a

- **REQ-DESK-001**: Desk MUST make the case the centre: material is found on the left, arranged and written in the centre and opened in Details on the right. A saved arrangement belongs to the authorized case and returns on another device; exact view position, pane settings and unsaved drafts stay on their device. Moving an item MUST NOT revise its content.
- **REQ-DESK-002**: Work selection, Details target, keyboard focus and pending operation MUST be distinct. An explicit selection outranks inferred focus, and a consequential action on an ambiguous or stale target MUST ask for correction. Every core gesture MUST have a keyboard equivalent that returns to the invoking item.

### S2b

- **REQ-DESK-003**: The conversation MUST be reachable from a composer that expands at the bottom of the work area and restores draft, selection and reading position when it closes. The former conversation placement MUST NOT be removed before every part of it is reachable and recoverable in the new one.

### S3a

- **REQ-DESK-004**: Changing authored blocks or their order MUST create an immutable revision and keep earlier revisions with their own sources. A derivation MUST be a separate item with recorded lineage. Refreshing a live view MUST NOT change a saved revision.

### S3b

- **REQ-DESK-005**: A connection MUST come from an explicit choice of two endpoints and a label, and keep its latest reviewed basis. A material change or contradiction MUST be stated only by a supported rule on exact authorized versions or an attributed human assessment; where scope cannot be matched the limit is shown. Removing a connection MUST NOT change notes or evidence.

### S4a

- **REQ-DESK-006**: Selected material MUST go to a model only by Ask or Check connection, which show the scope and name an allowed recipient, both checked again at dispatch; a changed recipient needs a new confirmation. The protected result MUST be shown only in the active interaction, with an activity entry that holds none of it, and protected text MUST stay out of ordinary history and later prompts. Where this cannot be enforced the action MUST be unavailable.

### S4b

- **REQ-DESK-007**: A suggested case action MUST go through the existing human confirmation, showing target, action, freshness and effect, with authority, affordability and target checked again at invocation. The owner of the effect decides whether it happened, and an uncertain outcome MUST be reconciled before any retry.

Nothing in 1.2.0 is edited or removed. Apart from the version and its amendment line, the parsed file is 1.2.0 plus this
one section.

## Order

S1 (#78) → S2a (#79) → S2b (#80) → S3a (#81) → S3b (#82) → S4a (#83) → S4b (#84). Each step needs the one before it, its own preregistration and its own model bindings before production code.
Approval of 1.3.0 allows the preparation of S1 only.

## What the products do today

Workbench `549c4856`, `src/capabilities/browser.ts` (`browser.annotate`) and `src/workbench/reducer.ts`:

- the element's text and the selection come from the client;
- a longer text is cut to 200 UTF-16 units without a word, so a cut paragraph looks complete;
- the event payload names no owner, and the answer is `{ annotated: true }`, without an id or digest;
- the view keeps the latest 20 annotations; there is no exact read of an older one.

Horizon `a54852f2`, `src/capabilities/notes.ts` and `src/domain/note.ts`:

- a note, its revision, placements and tags are already one commit, and revisions are kept;
- the save takes no expected revision and no request identity: a save from an old screen becomes the newest revision, and
  a repeated save of a new note makes a second note;
- a link is a kind and a reference, with no digest and no pin.

## What does not change

Workbench owns the capture, Horizon the note and its placement, Cognate the runtime primitives, SEA-Forge authority and
RealityTrace evidence. There is no new store, issuer or policy engine. Notes without a source stay as they are.

## Relation to other candidates

SPEC-CR-003 is open and also waits for the next version. It touches no requirement here. If it is applied first, this file
is assembled again on top of it and needs approval of the new hash.

## What the owner decides

1. Version 1.3.0 with the hash above.
2. In it, three choices the design left open: a selection stays fresh for at most 5 minutes; the 200-character limit counts
   Unicode code points; a note keeps its own words when its source is no longer accessible, and says so.
