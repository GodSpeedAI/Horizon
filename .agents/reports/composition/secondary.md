# UX Atlas extension — Files beside Freeform and Flow

Branch `feat/compositional-workspace`. Feature verification only. HORIZON-001 remains frozen. No approval, workflow execution, model authorization, normative amendment or whole-stack settlement follows from editing a representation.

| Product | Implementation reviewed | Baseline before secondary pane work |
|---|---|---|
| Cognate | 98a012414d95625a357f52ef321c9a7f3ab80d18 | 3d557aef |
| Horizon | 3be3f548a297d39ee692c20e0b78264a01c32320 | 1a0c716 |
| Workbench | 7c7c302a5b04dbf7b0fb4d086f6351e97cb40b80 | 01ca0c0 |

## Decision and verification scope

The implementations use Bun and React. Both consume the source exports of Cognate UI Astryx through the existing stage-composition script. No Astro island, second editor runtime or new dependency was needed. Workbench's CodeView, PaneHeader and ResizeHandle moved to the shared UI, followed by SourceReader and the common ExplorerPane. Retired the modal highlight viewer, Workbench split tree and its obsolete styles. A persistent portal preserves Workbench Files state. Horizon keeps its Inspector inside the new five-tab region. Context uses actual notes, sources and case state. Changes shows desk history and device saves. Config shows desk settings. These do not implement a Git client or a configuration writer.

Cognate owns presentation, browser directory access, command availability, draft and tab sessions, persisted navigation metadata, and typed references. Host providers own access. The VS Code algorithm reference and MIT notice are in Cognate packages/ui-astryx/THIRD_PARTY_VSCODE.md. Verified the notice and named compression, sorting and merge functions at the recorded upstream commit. No VS Code runtime or Codicons were bundled.

Explorer file drops and excerpts carry the original root, environment and relative path. Missing roots fail visibly. Excerpts keep the selected text, normalized UTF-16 range and SHA-256 text revision. The viewer checks range and revision before marking. Discuss passes explicit source metadata in the composer. An individually opened device file attaches a full snapshot with disclosure. A folder reference does not grant new access or silently attach the whole file. Browser folder handles are session-only. Device files need a fresh grant after reload. A stale excerpt stays unchanged and can be replaced by a new selection.

## Implemented and verified

| Journey | Horizon | Workbench |
|---|---|---|
| Before | [Modal](secondary/hz-before.png) | [Modal](secondary/wb-before.png) and [previous tree](secondary/wb-files-before.png) |
| Files → Explorer → src → nested | [Root](secondary/hz-root.png) and [expanded](secondary/hz-expanded.png) | [Root](secondary/wb-root.png) and [expanded](secondary/wb-expanded.png) |
| Select README, return to Explorer, open a different README | [Document](secondary/hz-document.png) and [disambiguation](secondary/hz-duplicates.png) | [Document](secondary/wb-document.png) and [disambiguation](secondary/wb-duplicates.png) |
| Inspect permissions and navigation | [Menu](secondary/hz-menu.png), [overflow](secondary/hz-overflow.png), [restore](secondary/hz-restored.png) | [Menu](secondary/wb-menu.png), [overflow](secondary/wb-overflow.png), [restore](secondary/wb-restored.png) |
| File drop and selection → Insert excerpt → Open in Viewer | [Reference](secondary/hz-file-reference.png) and [anchor](secondary/hz-anchored.png) | [Reference](secondary/wb-file-reference.png) and [anchor](secondary/wb-anchored.png) |
| Freeform → Flow → reopen | [Board](secondary/hz-board.png), [Flow](secondary/hz-restore.png), [dark](secondary/hz-dark.png) | [Board](secondary/wb-board.png), [Flow](secondary/wb-restore.png), [dark](secondary/wb-dark.png) |
| Real device editing | [Editor](secondary/hz-editor.png) and [workspace conflict](secondary/hz-conflict.png) | [Editor](secondary/editor.png) |

Playwright used disposable seeded services with real SQLite stores, actual disk files, synthetic text, Chromium and a fresh test pairing terminal. The nested directory journey took four clicks from open Files to the first document, including Explorer if a document was previously selected. Two more clicks switch to Config and return. Both retained the document. Closing all returned to Explorer. Both supported Shift+F10, Escape, overflow at a reduced pane width and restored tree scroll after visiting the 350th file. Selecting Cedar Lane and inserting it made an addressable item. Open in Viewer highlighted that passage without a dialog. Separate highlight runs covered resize, wheel isolation, frame and connector, Flow reorder, undo, redo and reopening. Reducing width from 300 to 230 and height from 105 to 65 increased scroll height from 529 to 659 px in Horizon and 637 px in Workbench. No cropped text was discarded.

Horizon test routes denied missing pairing, traversal, protected paths, symlink escape, read-only mutation, missing or stale versions and rename collisions. A live writable test root supported create, save, independent disk verification, draft retention across pane switches, blocked dirty close, concurrent external edit rejection, revert, reload, rename and confirmed deletion. Separate Chrome runs under Xvfb on disposable files used the real native picker and browser permission prompt. Cancel retained the draft. Granted writes changed disk bytes. External modification prevented a subsequent stale save. Repeated from Workbench's local tree after integration, verifying the reread and changed-source warning. The standalone device test in Horizon preceded the final Explorer integration.

The earlier live OpenCode free-router Workbench test resolved Harbour Walk.txt, offsets 427–437 and revision prefix 7ea90e85 from synthetic source metadata. A lost composer draft initially required re-entry. After repair the browser regression independently verified the original draft across conversation transitions. This is not a live end-to-end multi-excerpt comparison in both hosts.

## Quality and regressions

- Three final type checks passed. Cognate UI 37 tests passed with a 30-second timeout. An earlier parallel run timed out in two surface tests at five seconds. Horizon desk glob 343 tests passed. Workbench inspector and workspace browsing 12 passed, including a final rerun of the six inspector tests. Both browser drivers passed. This pass did not repeat the complete repository release gates.
- In the final scanned run, expanding 350 files to first visible file took 71 ms in Horizon and 82 ms in Workbench, including automation. Only 44 and 46 tree items respectively were rendered. Prior runs varied under load. These observations do not establish frame latency or scalability. Workbench served JS grew from 4,749,545 to 4,876,135 bytes across preview builds. Horizon served 1,756,386 JS and 439,668 CSS bytes. Both Horizon instances already read the rebuilt assets, so no isolated pre-change delta is available.
- An independent screenshot review found poor active-tab visibility, cramped duplicate names, clipped spatial work and weak dark contrast. The tab strip now observes resizing and brings the active item into view. Directory suffixes separate duplicate names. Fit all remains available beside Fit selection without resetting the user's viewport on navigation. The Explorer toolbar now uses icons and device access occupies a tab instead of an extra navigation row. Removed contradictory save feedback after conflicts. Axe initially flagged tab children and label contrast. After correction the Files subtree had zero reported violations in the light tree, document and dark tree on both hosts. This is automated and expert evidence only. No screen-reader or human usability study was performed.

## Partial, blocked and deferred

- Partially implemented: keyboard coverage, source attention, recovery, host Changes integration, comprehensive visual convergence and timing measurements. Very narrow panes wrap controls. Canvas content can extend outside the viewport. Automatic watchers, Git decorations, pagination beyond the provider cap, persistent device permissions and durable unsaved draft recovery remain unimplemented. Save before changing workspace or reloading. No assertion of complete original A–H or CognitiveOS acceptance.
- Implemented but not fully verified: additional roots, browser directory mutation paths, drag move, copy and paste, remote environment routing and external refresh under disconnection. A browser permission grant is scoped to the chosen file. Matching name and text cannot prove identical absolute paths. Workbench's host provider remains read-only. Browser folder moves are disabled because copy followed by recursive deletion risks losing changes. Provider limitations and opt-in environment variables are documented in both READMEs and Workbench scripts/composition.md.
- Blocked for release: no shared package publication, no complete authority and evidence integration proof, and no safe server writes to untrusted shared roots. Horizon opt-in roots assume trusted local directories. Realpath checks and process serialization do not eliminate filesystem races with hostile concurrent writers. Confirmed server deletion is permanent. Do not expose secrets or sensitive roots. No cross-app synchronization was introduced.
- Deferred: wider language changes, remote operator write capabilities, generalized agent editing and production promotion. Next validate workspace transitions with unsaved work, independent hostile-writer isolation, real remote providers, keyboard and screen reader journeys, and multi-source attention before release.

Reproduce from the three sibling feature branches with the staging, build, seed and test instructions in Workbench scripts/composition.md. Use the disposable test ports for mutation tests. Previous records remain in [highlights](highlights.md) and [settlement](settlement.md).
