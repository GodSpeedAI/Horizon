# Freeform connections and panning

The shared Astryx workspace owns gestures, relationship labels, routing and undo. The optional source side extends the existing notebook edge. Old edges choose the side facing their target. Repeated drags select the existing ordered pair. The reconnect menus exclude duplicate pairs. Existing data is preserved, including any historical duplicates. A reverse connection is a different direction.

Drag from a circle to an item, or click the circle to choose a destination or create a connected note. Select the line and type, or use Links and Enter. Delete branch and keyboard Delete remove only the relationship. Use Discuss on a line to prepare its endpoints and named relationship in the composer. This is an exploratory representation. No agent is automatically invoked.

Pan using open space, the Pan toggle, Space-drag or the middle button. Escape leaves Pan. The viewport clips browser focus scrolling and maintains a separate transform. Item dimensions and movement stay in world coordinates.

## Evidence

Playwright Chromium exercised both disposable apps using new SQLite notebooks. See [Horizon](branches-hz.png) and [Workbench](branches-wb.png). Both passed the Workbench scripts/check-branches.mjs journey. It covers fan-out, duplicate protection, automatic detour and straightening, naming, Delete and toolbar removal, undo and redo, typing protection, five zoom steps, reload and composer content. The same script checks the removal of Browse files in Horizon. Use scripts/composition.md with fresh homes and a fresh pairing log. Set WB_PORT and HZ_PORT when using other ports.

All three TypeScript checks passed, Horizon desk rebuilt and the Cognate Astryx suite passed 39 tests. The agent check ends at the prepared composer. No live model or human study was used.

Routing leaves frame interiors open for their children. Search is bounded and falls back to a direct line for impossible or exhausted routes. Overlapping items, dense labels and very large graphs can still obscure paths. The routing check covers ordinary separated items.
