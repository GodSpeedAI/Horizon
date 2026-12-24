# Current status

**Status revision:** 79

**Stage:** The Desk steps T24 to T28 and T30 work and are evidenced (#78 to #82, #84)

**Summary:** A paragraph kept in Workbench can be saved into a Desk note with its exact source and opened again after restarts. A case has a board that keeps its arrangement; the conversation opens over the work; notes show their sources in place and where they came from; two items can be connected and reviewed again when their words change; and a waiting step can be finished from such a condition, through the same preview and terminal code as before. Asking a model about a connection (T29, #83) stays unavailable.

**Verified:**

- T24: four joined runs with Workbench, by the builder and again by an independent agent, all pass at a13cdd9
- T25, T26, T27, T28, T30: pointer and keyboard journeys, by the builder and again by an independent agent, all pass
- Pinned digests equal the text Workbench holds, read from both stores by the independent agent
- CI for pull request #126 passed on Linux, macOS and Windows; on main one test of the Workbench proxy failed once because its test server counted a request it did not expect, and it now counts by path

**Limits:**

- T29 (#83) is not implemented: nothing yet sends exact words to a named model and keeps them out of conversation history. The Desk says so.
- The T25 to T28 journeys ran without SEA-Forge, agent work or the reference library connected.
- T30 used a stand-in case service; no step of a real SEA-Forge case was completed from a connection.
- Touch on the case board, and Presenting while a connection's review is open, were not tried in a browser.
- The identity contracts of Stage 0A keep naming specification 1.2.0, under which they were frozen.
- Pairing a browser on the installed desk has not been shown since that upgrade.
- Case approvals and settlement acceptance stay refused at the desk; their cards say so first.
- Any later gateway package must keep the ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177 and the live server.yaml key_id sea-forge-gateway-v1. STOP if the printed fingerprint differs.

**Next:** T29 (#83): first a governed single model call in Workbench that stays out of history and names its recipient. Separately: pair a browser on the installed desk.

**Evidence:**

- .agents/evidence/horizon/T24/README.md
- .agents/evidence/horizon/T25/README.md
- .agents/evidence/horizon/T26/README.md
- .agents/evidence/horizon/T27/README.md
- .agents/evidence/horizon/T28/README.md
- .agents/evidence/horizon/T30/README.md

**Spec:** HORIZON-001 1.3.0, sha256 f854e2c73e4f3e11e2525fb7fd805008f35e3c05aa0cef81c96df55226386c10

**Plan:** HORIZON-PLAN-001, tasks T24 to T30 added
