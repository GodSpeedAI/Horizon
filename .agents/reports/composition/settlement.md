# Composition verification and continuation

**Release blocked.** These branches deliver an editable shared UI and a local composition format. They do not establish whole-stack conformance, production durability, human usability or the full requested experience. No merge, push or package release. No changes to the frozen Horizon spec. The feature baseline hash matched the plan (7b06f6b813462e08432b6e020e9266bdec625b2fee7140d4f2f52a774f9fa435).

## Revisions and startup

All three worktrees are on feat/compositional-workspace. The initial checkouts had older commits. The original untracked Atlas and unrelated lockfile changes were left in place. These are the code and test revisions before the report commits.

| Repository | Fetched base | Dependency commit | Tested implementation |
|---|---|---|---|
| Horizon | 41d4c8ac97f61e272050df9ee9d83ee25c414cc5 | 14bef1bf7c85a466f03794697549f675e5611dea | f48cd689ad0db827f62911de628ebe35e4818180 |
| Cognate | 7a836cb728a77613f4f3ab918da5fa4c5bf32e7d | cf2cf4ca502aced597c93dd69903f9a44f2655de | 9f8ba0515927d71e31d1a64e649a93753ed58067 |
| Cognate Workbench | 8607cab25a47dd6aacb8258efa595bc57fea2bf4 | da3218bec2b371126ac05dc4b827010b1c0b6289 | edc51dd4171b1f11aa6c84756381e90b40a28b15 |

See [decision record](decision.md), [research](research.md), Cognate packages/ui-astryx/README.md and Workbench scripts/composition.md. The latter contains startup, test environment and optional live proposal instructions. From a common parent of the feature checkouts, run the following in a Linux shell.

```bash
set -e
(cd cognate && bun install --frozen-lockfile --ignore-scripts)
(cd Horizon && bun install --frozen-lockfile)
(cd cognate-workbench && bun install --frozen-lockfile)
bash cognate/packages/ui-astryx/stage-composition.sh Horizon cognate-workbench
(cd Horizon && bun run build:desk)
# Run bun run dev in separate terminals in Horizon and cognate-workbench.
```

Use a private disposable browser profile. Pair the desk or choose a Workbench workspace. Click **Freeform & Flow**, then **Restore copy**, and choose [native-atlas.json](native-atlas.json). Click **Fit all** and **Next stop**. Open an image for its source resolution. In Flow, activate the frame to return to Freeform. The file contains actual historical screenshots. Keep it local. The browser test can rebuild it from H-04, H-05, H-06 and H-08 in the historical Horizon UX Atlas.

Both apps resolve @astryxdesign/core and @astryxdesign/theme-neutral 0.7.26 with exact consumer overrides. Horizon's Cognate packages were aligned to 0.27.0. The published UI package lacks the new exports. A fresh installation requires re-staging and is unsuitable for release. No general dependency on an editor engine or model server was added. Cognate's install skipped scripts because Buf postinstall was unavailable. Protobuf regeneration was not qualified.

## Baseline and Atlas extension

The baseline was captured from isolated loopback homes, with sparse desk data and a sample project. The historical capture scripts, journey graph, language inventory and readiness records are a separate record. Existing panels, workflow graph, source inspectors and conversation did not provide a directly authored, persistent canvas and ordered document together. The baseline was insufficient to compare every populated journey, operational approval or service integration. The new composition entry coexists with the original application navigation. Horizon still has its desk shell and Workbench retains its workspace/session model. Both use shared Cobalt tokens, a contextual selection toolbar, distinct grips for spatial motion, and keyboard-accessible object and relationship lists.

| Journey | Horizon | Workbench |
|---|---|---|
| Original shell | [before](hz-before.png) | [before](wb-before.png) |
| Author and connect | [light](hz-after.png) · [dark](hz-dark.png) | [light](wb-after.png) · [dark](wb-dark.png) |
| Ordered blocks | [light](hz-flow.png) · [dark](hz-flow-dark.png) | [light](wb-flow.png) · [dark](wb-flow-dark.png) |
| Shared identity | [split](hz-split.png) | [split](wb-split.png) |
| Independent notebooks | [two documents](hz-documents.png) | [two documents](wb-documents.png) |
| Contextual work | [review](hz-review.png) · [accepted](hz-proposal-accepted.png) | [source](wb-files.png) |

### Implemented and verified in the running applications

- Playwright Chromium drove real local services, including native pointer drag, resize, Branch, labeled and dashed connections, undo/redo, Fit, projection into Flow, slash insertion by keyboard, moving a heading with its drag handle, and reload. Both apps preserved ordering and placement. Split edits updated the same material in both panes. Pinning a separate Flow kept its content independent through switching. The source viewer check used the sample project's actual README.md and AGENTS.md in Workbench.
- **F**. [Native Atlas](native-atlas.png) reconstructs a representative branch from four screenshots, with three labeled links, a frame, a five-stop route and a Flow frame reference. The driver chooses files, drags them, connects by handle, sets labels, frames the selection, follows stops, inspects an image, reloads, reopens from Flow and round-trips a downloaded notebook as a new copy. Synthetic fixture content elsewhere consists of two notes, the sample files and generated performance notes.
- **G, shared implementation**. Both hosts use the same Cognate component and format. No automatic cross-application access or synchronization. Explicit self-contained snapshot restoration creates a copy. Live host references are excluded.
- **H, sampled**. Explicit Light and Dark, reload in Dark, and System reacting to emulated light and dark passed. In one run a fixed 450 ms wait read the prior color. The test now awaits Workbench's pressed appearance control and the resolved scheme.

### Partially implemented

- **A**. Workbench file drops, opening the source and reloading references passed. The note/relationship path passed in both. The image and frame path was exercised in Horizon. The full combined journey in one composition in each host remains open. The Horizon material list offers notes and panels with different affordances from the Workbench file tree.
- **B**. OpenCode with openrouter/openrouter/free returned a real short revision for two synthetic notes. No private project content was sent. A test driver relayed the text through Horizon show_surface. Anonymous access returned 401, authenticated access 200. Review, reject, accept with source, undo, redo, reload and panel insertion passed. A wrong-target risk discovered during this test led to requiring a single selected item for replacement. The response was bridged from CLI output. This does not prove automatic composer routing, an agent modifying a graph or a consequential operation.
- **C**. Direct authoring, keyboard insertion, reordering, shared references and opening a diagram frame work. Rich nesting, continuous cross-block selection, robust clipboard and IME behavior, inline references and full document editing parity remain open. Sections and indentation are basic.
- **D**. Stable local IDs and independent presentations are present. Discuss prepares text with item identifiers. Host adapters currently consume the text. No proof of reliable semantic anchor resolution by the agent, independent observer isolation, or viewer parity across hosts.
- **E**. Existing trusted host renderers can be inserted by reference. Authenticated Horizon panel insertion passed. Capability activation tests are separate from this UI path. No complete invoke-to-embed-to-evidence journey or authorization proof for every contextual operation.
- **G and H**. Shared mechanics and a common palette are working. Complete visual convergence, first-paint behavior, narrow viewport polish and exhaustive light/dark coverage of terminals, decision states, graphs, charts and secondary views remain unverified.

### Implemented with limited verification

Direct creation, marquee selection, alignment, grouping, reconnecting, route ordering by addition, nested indentation, code, simple comma-delimited tables and charts, checklists, sections and basic clipboard commands need broader keyboard, touch and adversarial testing. Model and DOM tests cover invalid kinds, active image data, cycles, dangling links, deletion, attribution, history, scoped drafts, stale saves and snapshot rejection. Browser storage is per origin and host scope. It is neither encrypted nor a substitute for per-observer access control. External changes pause saving. Failed saves retain a page-local draft across internal navigation. Browser closure can still lose unsaved changes. Restore rejects host references and attributed proposals. History is transient. Image-heavy notebooks can exceed quota and full-book serialization is synchronous.

### Not implemented or blocked

No agent diagram/route generation, formal DomainForge proposal and validation path, durable service-backed composition store, arbitrary nested cross-notebook references, complete Explorer and Viewer interchangeability, elastic composer states or complete agent collaboration protocol. Existing governance and approval paths remain in the hosts. A local visual change is never proof of authorization or settlement. No new P3 or plan task is claimed. No full J01–J06 conformance, hardware qualification, screen-reader review, real human study or comprehensive populated application audit. Stitch CLI readiness was checked, with no generated design or remote upload. A compatible published UI package, complete service integration and experiential gates block release. Production publishing, main merges, general terminology changes and ungoverned synchronization were explicitly left out.

## Experiential findings

Independent agent critique found weak keyboard access to slash insertion, insufficient help and hard-to-discover entry and reference paths. Subsequent changes added keyboard menu traversal, Keys help, a Workbench command and From Freeform discovery. Native file drag cancellation previously restored a stale board. The rollback now requires an active gesture. Re-spacing the Atlas fixed a clipped horizontal connector label in the recorded journey. Dense graphs can still occlude labels. Adjacent panes can compress contextual controls and require Fit. Approval visibility, composer draft retention, modality, gesture/scroller conflicts and non-pointer resizing need further review.

The final automated 1400 × 900 run recorded 24 pointer downs and 13 key downs in Workbench and 23 and 14 in Horizon for the core path through the two-document check. These counts include setup and omit programmatic fills. The complete driver including the Atlas, appearance and performance paths took 52.667 s. The separate 1440 × 960 Workbench sample created 50 notes and 40 links. Median and p95 automation click-plus-fill were 151.2 and 264.8 ms. Sampled animation-frame intervals during one pan were 16.7 and 16.8 ms. Chromium reported about 31.2 MB JS heap. Under different concurrent loads the preceding runs ranged from 68 to 279 ms median. These measurements include browser automation and competing tests. They do not establish input latency or scalability. Axe 4.10.3 reported no violations within the two dark composition regions only. Keyboard and screenshot review supplement that limited scan. No human completion times, controlled baseline comparison or claim of accessibility conformance.

The primary next UX work is to preserve writing position and drafts through host navigation, make connection creation and labeling easier on dense boards, reduce wrapping in narrow panes and verify that source, proposed wording and consequential actions are visually distinct. Test with people who know Miro and Notion, including keyboard and assistive technology users. Evaluate discovery and resumption separately from scripted completion.

## Regression evidence and continuation

These are local checks. Counts from segmented runs use the latest completed execution for each test file, exclude interrupted files until rerun and omit duplicated failure/skip summaries. A retry passing does not clear a timing or environment risk. No required integration was treated as passing because it skipped.

- Frozen installs, Horizon desk bundle, three type checks, shared dependency alignment, world reference and boundary checks ran. The new Astryx suite passed 26 tests on the last UI revision. Root typecheck covers the final shared code. No standalone lint qualification.
- Horizon just verify-static passed, including 150 Python tests. For the CLI gate use the official DomainForge v0.23.0 Linux release, verify its archive against SHA256SUMS, export DOMAINFORGE_BIN pointing to the unpacked executable and run just check-toolchain first. The active CLI here was 0.22.2 and the default sibling release path was absent. Bun yielded 2,029 passes and 16 skips across 214 files after combining the partial run with gateway-setup and 23 interrupted or outstanding files. Initial failures included long temp paths, insufficient tmpfs space and default 5 s timeouts. The installer retry passed 76 tests. The last 23 files passed 169. Reruns used bun test --timeout 30000 without changing assertions. The final uninterrupted just verify on f48cd689 passed with 2,029 Bun passes, 16 skips, zero failures and the static checks green.
- Workbench receipt orchestration rejects helpers under a world-writable ancestor. Moving all branches to a private workspace allowed all 10 receipt checks to pass with the original protection intact. The initial aggregate had 144 failures including database connection exhaustion. The dedicated loopback PostgreSQL 18 instance was restarted with sufficient connection capacity. Only use COGNATE_CAPABILITY_SINGLE_WRITER=1 when the external test store is genuinely dedicated to that instance. Existing denial tests still exercised an undeclared deployment. Capability reruns covered all 25 J-CAP files in segments. The WSL picker timed out under load, then E2E-remote-workspaces passed unchanged in isolation. The driver used Chromium, existing Bun integration infrastructure and a local RealityTrace binary. Live containment, hardware and joined external authority suites remain unqualified.
- Workbench's final type check passed. Across all 297 test files, the latest completed executions yielded 2,601 passes, 40 skips and no outstanding failures after retries. This combines parts of the full run, capability retries, 153 remaining files in serial batches of up to 16 and the standalone WSL rerun. It is not a single clean just verify. Earlier failed runs were interrupted and some tests ran before the last UI edits. Regenerated historical screenshots were kept out of the changes.
- Final Cognate just verify passed 81/81 on 9f8ba051.

## Next verification steps

1. Replace development staging with a compatible reviewed SDK distribution when release authority is available. Exercise a clean frozen consumer installation.
2. Exercise the actual host reference resolver and model from a populated, isolated environment. Preserve source revisions across removal, reattachment and stale proposals. Trace a trusted capability result from invocation through evidence with both allowed and denied actors.
3. Establish a durable, access-controlled composition persistence path through Cognate. Verify recovery on host switches, quota exhaustion and simultaneous edits. Keep spatial and ordered edits independent of authoritative domain revisions.
4. Re-run the complete acceptance matrix in both themes and both products, including viewer and decision surfaces, keyboard-only operation, touch, real assistive technology and representative human usability sessions. Retain timing traces on a quiet machine and compare with the loaded run.
