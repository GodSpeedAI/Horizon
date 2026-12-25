# The workspace in Horizon and Workbench, 2026-12-25

One canvas and document, shared by both apps from Cognate `packages/ui-astryx`. Branch `feat/intellectual-workspace` in Cognate, Horizon, Cognate-Workbench and SEA-Forge.

The apps need the unreleased Cognate code. Until Cognate is released, `packages/ui-astryx/stage-composition.sh` copies it into an app for local use.

## Before and after

| | Before (UX Atlas, 2026-12-12) | After |
| --- | --- | --- |
| Horizon, Today | ![](images/before-horizon-today.webp) | ![](images/after-horizon-today.webp) |
| Workbench | ![](images/before-workbench.webp) | ![](images/after-workbench.webp) |

New places: [an agent's answer on Horizon's canvas](images/horizon-canvas-answer.webp), [a surface offered, dark](images/horizon-surface-dark.webp), [a claim checked against its file](images/workbench-claim-checked.webp), [a gate accepted a model](images/workbench-artifact-accepted.webp), [the document](images/workbench-flow.webp), [a page beside the canvas, dark](images/workbench-browser-dark.webp).

The computer's name is covered in the Horizon pictures.

## Journeys to add to the UX Atlas

Each was driven by a script in the running apps with a real SEA-Forge, RealityTrace, DomainForge and a free model. No person was tested.

| Journey | App | Steps observed |
| --- | --- | --- |
| Research to accepted work | Workbench | New notebook; open a document; two excerpts; a claim checked by RealityTrace; two ideas made a DomainForge model; registered in SEA-Forge; accepted to Intellectual by a gate that ran DomainForge; carried into the document; reloaded |
| Check and register from the desk | Horizon | New notebook; open a project file; excerpt beside its source; checked claim; registration asked; confirmed at the terminal; reloaded |
| Ask about things on the canvas | both | Select two cards; ask how they relate; review the answer; add it as a draft; proposed connections stay dashed until confirmed |
| Make and try a surface | both | Ask for a change; an agent writes it; try it; keep it, in the same visit |
| Keep part of a web page | Workbench | Open a page beside the canvas; keep a passage, a part and an area, each with its page and time |
| Come back | Workbench | Restart the app; a 512-card notebook is still there |

## Measured

One laptop, other work running, one run each.

| What | Result |
| --- | --- |
| 512 cards, zoom | 16.7 ms median frame, 16.8 ms at the 95th percentile |
| 512 cards, pan | 16.7 ms median, 49.9 ms at the 95th percentile, one pause of 400 ms |
| Pasting 256 cards | 64 ms |
| Listing 350 files in a sandboxed folder | 0.9 s, was 11.5 s |
| Agent's answer on the canvas (free model) | 15 to 29 s |

## Accessibility

axe-core, WCAG 2.2 A and AA rules, six places in light and dark: no findings. This finds only what a tool can find. No screen reader or person was used.

## Outside review

Gemini judged screenshots without an explanation, in three rounds. Rounds 2 and 3 said it would not ship. Most findings were fixed afterwards. A fourth attempt returned nothing, so the final screens have no outside verdict.

CodeRabbit reviewed the code of Cognate and SEA-Forge and made 49 findings. All are fixed.

Still open from the design review:

- An approval asked for in Workbench cannot be decided in Horizon. Horizon links to it.
- The theme control and the canvas toolbar sit in different places in the two apps.
- Workbench's top bar is dense, and Workbench and Experts appear in it and in the sidebar.
- At low zoom, card text is too small to read.
- Questions asked from Horizon appear as sessions in Workbench's list.

## Tests

Both whole suites were run on one busy computer, three files at a time. A file that failed was then run alone.

| | Horizon | Workbench |
| --- | --- | --- |
| Test files | 246 | 361 |
| Not green the first time | 4 | 25 |
| Pass when run alone | 1 | 18 |
| Pass once the RealityTrace program is installed | 0 | 3 |
| Faults of this change, now fixed | 3 | 2 |
| Fail in the same way on `main` | 0 | 2 (`E2E-mission`, `E2E-remote-workspaces`) |

The faults were: closing a decision preview lost the keyboard's place; the two ask operations were not declared, which failed two files; Settings' "Open configuration file" button led to a folded section; and a test that counts tools did not know the new one. The files that failed were run again after the fixes. The whole suites were not.

## Limits

- A folded heading is unfolded in saved Markdown.
- LaTeX in Markdown is shown as written.
- The Product and Capital stages, and settlement, were not exercised.
- The reference library was not connected in the test setup.
