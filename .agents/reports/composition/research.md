# Cognate/Horizon Freeform and Flow: research notes

## Local baseline: `../cognate/packages/ui-astryx`

`@godspeedai/cognate-ui-astryx` v0.20.0 in the initial checkout, v0.27.0 in the feature baseline (Apache-2.0) is explicitly a renderer, not ontology; its current surfaces are chat, approvals, artifacts, and run/state inspection. It depends on Astryx and Cognate React hooks, with React 19.3 peers. Package guidance confines it to Astryx + Cognate React hooks. There are no listed graph, canvas, or rich-text editor dependencies in package.json. This suggests treating Freeform/Flow as an additive renderer surface over established Cognate UI contracts, keeping semantic identity/authority and operations in Cognate records/hooks; don't make canvas coordinates or editor node types canonical domain state.

## Library tradeoffs

| Library | Licensing | Best fit / tradeoff |
|---|---|---|
| React Flow (`@xyflow/react`) | MIT | Candidate for Freeform graph interactions: typed nodes/edges, handles, custom React nodes, graph-oriented interaction. It is not a general infinite whiteboard or document editor. [xyflow repo](https://github.com/xyflow/xyflow) |
| tldraw SDK | Source available; production requires license key (trial/commercial, or discretionary hobby for noncommercial use) | Strongest ready-made infinite canvas/whiteboard interaction and extensible React canvas. License and production-key dependency are material product constraints. [FAQ](https://tldraw.dev/faq), [license](https://github.com/tldraw/tldraw/blob/main/LICENSE.md) |
| Tiptap | MIT for open-source editor; paid Pro extensions/platform are separate | Headless ProseMirror toolkit, good when document editing, extension control, and custom product UI matter. Less turnkey than block editor. [Tiptap docs](https://tiptap.dev/docs/editor/getting-started/overview) |
| BlockNote | Core editor is MIT; XL packages (AI, columns, exporters) GPL-3.0 or commercial for closed-source | Faster block-editor experience, with a polished Notion-like authoring grammar. Audit individual package licenses before adopting paid/XL features. [Pricing/license](https://www.blocknotejs.org/pricing) |

These are complementary primitives rather than one winner: structured flow graph, spatial freeform canvas, and authored document each have distinct object/action grammars. Miro-style board interaction centers on pan/zoom, select/move/resize, connectors, grouping, sticky notes, and collaboration; Notion-style interaction centers on ordered blocks, slash insertion, inline editing, nesting, and keyboard-first transformation. Choose per task and allow references between projections instead of flattening all content into a single canvas.

## Interaction principles for the design

- Direct manipulation works when visible objects can be acted on with incremental, reversible actions and immediate visible feedback; preserve undo and preview/confirmation where actions have consequential effects. [NN/g direct manipulation](https://www.nngroup.com/articles/direct-manipulation/)
- Its limit matters for large/hidden domains: pointing-only interaction becomes repetitive and can't express high-level conditions or refer to unseen/future objects. Pair spatial manipulation with search, commands, keyboard operations, and semantic labels. [NN/g critique](https://www.nngroup.com/articles/anti-mac-interface/)
- ISO 9241-110:2020 supplies seven applicable review lenses: task suitability, self-descriptiveness, conformity with expectations, learnability, controllability, error robustness, and engagement. [ISO](https://www.iso.org/standard/75258.html)
- WCAG 2.2 is the current W3C recommendation. Canvas gestures must have keyboard/single-pointer alternatives, visible focus, adequate target sizes, and accessible names/state; a spatial canvas needs a semantic/list/tree alternative for screen readers and non-pointer users. [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
- Apple HIG's classic direct-manipulation guidance emphasizes keeping the object visible during an action and showing its impact immediately; use as interaction guidance, not a visual-style mandate. [Apple HIG archive](https://aresluna.org/ui-style-guides/Apple%20iPhone/iOS%20Human%20Interface%20Guidelines%20%282014%29.pdf)

See [the decision record](decision.md) for the implemented approach.
