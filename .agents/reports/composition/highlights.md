# Highlights, preview migration and model selection

Follow-up to [settlement](settlement.md) on feat/compositional-workspace. Implementation revisions are Cognate e8ea5a2a, Workbench df088aa and Horizon d95c685. The original release blockers remain except for the single-host browser-only durability limitation addressed here.

## Implemented and verified

Each application uses its own existing Cognate DurableStore on Bun SQLite in these previews. Notebook writes compare versions and use authenticated scopes. The databases passed integrity checks after seeding. All six original Horizon and five Workbench record keys remained. Both have Notebook and UX Atlas. The Harbour Walk sample is illustrative. Six notes and corresponding conversation rows populate Horizon. Workbench has three session drafts and three tasks. No operational evidence or agent outcomes are fabricated.

Open Freeform & Flow in the original browser, origin and workspace to import legacy notebooks. The import retains browser backups and gives conflicting copies a browser suffix. Viewports remain local. Playwright created a legacy browser draft, verified its migration marker and retained original, then reloaded and selected it again in each host. An actual user's browser profile is outside this test.

Use + Insert → Highlight to choose a UTF-8 text file up to 2 MB, select a passage and attach the revision. Open in Viewer shows the full saved revision. In Workbench, Browse files → select text → Highlight selection uses a workspace path and saved excerpt. The current source may change independently. No filesystem access is granted by a portable snapshot. The generic picker stores the entire file in the notebook with explicit consent. Avoid attaching sensitive files.

Mouse selection, selecting all, Freeform resize with keyboard, vertical scroll, adding to Flow, reload and reopening the full file passed in Chromium in both hosts. The tested content narrowed from 300 to 200 CSS pixels without horizontal overflow. Its scroll height increased from 876 to 1244 in Horizon and to 1201 in Workbench. The Workbench Files selection path was exercised. Horizon's composer exposes four selectable modes.

Workbench's Choose model opens installed agents and configured providers. OpenCode exposed eight sorted groups. Search filters as you type. Arrow keys, Escape, Enter and selection were exercised. The first live attempt failed on legacy session/set_model. Workbench now uses the [ACP configuration method](https://agentclientprotocol.com/protocol/session-config-options) when advertised and checks the response before prompting. A synthetic prompt received a live free OpenRouter response through OpenCode. The original exact text test timed out despite a visible answer with different spacing. The assertion was relaxed for whitespace and the live call was not repeated. Other CLIs were not tested for generation. Discovery does not guarantee account access. Agents lacking a usable listing retain their default or manual ID where supported.

[Seeded workspace](highlights/wb-populated.png) · [Horizon viewer](highlights/hz-viewer.png) · [Workbench viewer](highlights/wb-viewer.png) · [Workspace selection](highlights/wb-files.png) · [Provider groups](highlights/picker-all.png) · [Filtered results](highlights/picker-filtered.png) · [Live result](highlights/openrouter-result.png)

## Reproduction and limits

Use the original settlement setup with the three sibling worktrees. Run the staging script after dependency installation. For an initialized, stopped, isolated cw-preview with home/sample and the host databases, set R to its absolute path and run from the common parent.

```sh
umask 077
B=$(command -v bun)
bash cognate/packages/ui-astryx/stage-composition.sh Horizon cognate-workbench
(cd Horizon && bun run build:desk)
(cd Horizon && HOME="$R/home" HORIZON_CONFIG="$R/horizon.toml" HORIZON_STORE="$R/state/app.sqlite" HORIZON_SECRET_FILE="$R/state/operator.secret" HORIZON_AGENT_KEY_FILE="$R/state/agent.key" "$B" scripts/seed-composition.ts "$R")
(cd cognate-workbench && COGNATE_WORKBENCH_HOME="$R/workbench" "$B" scripts/seed-composition.ts "$R")
```

Use the same Horizon environment with bun run dev in Horizon. In Workbench use COGNATE_NO_WINDOW=1 COGNATE_WORKBENCH_HOME="$R/workbench" PORT=3654 bun run dev. Keep the operator HOME for CLI discovery. The Workbench seed uses the local test bootstrap with real SQLite and should only run on an isolated preview. No package release was published.

Verification used bun test packages/ui-astryx/test (28 passes), bun test --timeout 30000 test/cli-picker.test.ts test/J-HARNESS-*.test.ts (30 passes), bun test test/desk-*.test.ts* (579 passes), both just typecheck targets and Horizon bun x tsc --noEmit plus the desk build. Type checks passed after removing a duplicate JSX attribute. The earlier full verification predates these changes.

Workbench scripts/check-highlights.mjs expects TEST_PREVIEW ending in /highlight-test/cw-preview, disposable hosts on 4654 and 3656, a fresh verify-cw-horizon tmux pairing terminal and EVIDENCE_DIR. scripts/check-picker.mjs uses 3656 and EVIDENCE_DIR. Only opt into a real turn with TEST_FREE_OPENROUTER=1. Both scripts require Playwright Chromium. No human usability or full accessibility claim. Short keyboard-only text selection in the read-only viewer remains unverified after a failed Chromium Shift+End attempt. Concurrent stale saves require preserving a copy and reopening. Cross-device migration, operational integrations and full release qualification remain open.
