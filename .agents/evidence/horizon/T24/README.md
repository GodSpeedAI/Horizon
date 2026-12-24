# T24 evidence: a Workbench capture saved into a Desk note and opened again (#78)

Preregistration: `.agents/prereg/horizon/S1-CAPTURE-NOTE.prereg.yaml`, revision 4. Workbench 180d355, Horizon a13cdd9
(the product code of 8011dc1 with the corrected command), baseline Horizon v0.2.0.

| Folder | What | Result |
|---|---|---|
| `builder/`, `confirmation/` | the four runs at a13cdd9, each made once by each | all pass: 23 checks for create, 33 for edit |
| `earlier-d42df5d/` | the same at d42df5d, revision 3 | all pass: 23 and 30 checks |
| `failed-8011dc1/` | the runs on the merged later steps, revision 3 | both create runs pass, both edit runs fail one check |

The failed check compared the last wording's words with the first source it found. Since #81 a wording shows all its sources.
The command now names the source it opens and requires both; no check was dropped.

Two earlier attempts at d42df5d gave no record. In the first, a click on a paragraph in Workbench selected nothing: a real
defect, fixed in Cognate-Workbench #115; the batch was then stopped. In the second, the checkout had no built Desk, so no run
opened it; the recipe now builds it first.

`confirmation/readback.json` holds what the confirming agent read from both products' stores with its own script. For every
pinned source the digest of the text Workbench holds equals the digest in Horizon. The paragraph's text stands in Horizon in
two places, both from the note that the command copies by hand for comparison: that note's wording and its row in the
conversation. No wording with a source holds it.

In the records at a13cdd9 the field `linked_note_opened_the_paragraph` proves nothing: after a check was renamed it looked at
an empty list. The checks named "opens the first/second source's own paragraph, byte for byte" are the evidence. The command is
corrected since, and now also requires their number.
Every `.json` here is written by the command itself; `MANIFEST.sha256` covers each folder. The screenshots are not
kept here, because they show the name of the computer. The confirmation was made by an agent that wrote none of the change.
