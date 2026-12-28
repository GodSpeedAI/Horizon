# The organization experience: what is measured, and the limits

This extends the journeys in `.sea/interaction/canonical-journey-catalog.md`. `scripts/organization-walk.ts` walks them in a real
Horizon with a real Workbench and a real browser, and writes what each one cost. No outside AI model is called: where an answer
from an AI worker is needed, a stand-in on this computer gives a fixed one, and the result says so.

## Limits, written before anything was measured (2026-12-26)

| What | Limit |
| --- | --- |
| Actions for a frequent, ordinary intention | 3 |
| Fields a person must fill in for one | 1, in their own words |
| Page changes for one | 1 |
| Things to remember from one screen to the next | 0 |
| Waiting with nothing said | never longer than 1 second |
| Typing and switching, 95th of 100 | 100 ms |
| The organization overview, 3 teams and 3,000 | 1 second |
| Finding one team among 3,000, after the last key | 100 ms |
| Page memory at 3,000 teams | 150 MB |
| Requests from an idle page | no more than before |
| Anything else | no worse than before by more than 10 in 100 or 20 ms, whichever is more |

A code typed in Horizon's own terminal is counted apart as consent. It is what keeps an agent from approving its own work, so it
is never removed to make a number smaller.

An action is a click, a choice in a list, a key that does something, or filling in one field. A page change is another view, tab
or pane that takes the place of what the person was reading.

## Before (2026-12-26)

Numbers are in `before/walk.json`, pictures beside it. Actions, fields and page changes are counted; codes are apart.

| Journey | Actions | Fields | Pages | Left to remember or impossible |
| --- | --- | --- | --- | --- |
| R1 answer something that needs me | 3 | 0 | 1 | |
| R2 set up a standing responsibility | 12 | 3 | 3 | which team, and which approved rule it serves |
| R3 see whether a responsibility is well | 4 | 0 | 3 | |
| R4 pause it and let it go on | 6 | 0 | 3 | it folds itself shut after each press, so the way back is out of sight |
| R5 change it | 4 | 0 | 3 | not possible |
| R7 get a stopped case going again | 3 | 0 | 1 | |
| R9 from a decision to its team and work | 0 | 0 | 0 | not possible, the card leads nowhere |
| A say what I want, a team takes it | 4 | 1 | 1 | 3.3 seconds for the draft |
| C two teams would do the same | 3 | 0 | 3 | what the other one says |
| D let another machine give us work | 7 | 2 | 1 | this machine's address |
| F look for a simpler way | 4 | 0 | 3 | |
| G see what the whole organization does | 1 | 0 | 1 | what each team does, opened one at a time |
| E Workbench stops and comes back | 3 | 0 | 0 | |

What was wrong, seen in the pictures:

1. The start of Organization says only "Approved" beside each team. Nothing says what is happening, what matters or what is next.
2. The box for what a person wants sits below the teams, so it moves further away with every team.
3. A decision reads as eight bullets of the same weight. The kinds look alike, nothing says who asks, what is at stake or what
   happens if it is left, and one sentence about holding is repeated under every card.
4. The view is called Decide, its count is called Needs you. Two names for one place.
5. The preview says the same thing three times in nested frames, and pushes its button below the fold.
6. A responsibility is a form of 16 fields that asks for tokens, priority numbers and a rule from the model. It reads as settings.
7. A running responsibility says "0 of 200000 allowed tokens" and lists its history in heavy left stripes, but not in one line
   whether it is well, when it last did something and when it will act next. It cannot be changed.
8. At work leads with two forms. What the team is doing comes third.
9. Every case of one responsibility carries the same cut title, so they cannot be told apart.
10. A decision about a case can be answered in two places, on the team page and in Needs you.
11. Leaving Organization and coming back loses the team, the tab and the place on the page.
12. On a narrow screen the first card is under the writing box and the choices are out of sight.

## After (2026-12-28, post-preregistration)

Measured **after** `PREREGISTRATION.json` (Commit #1 `4dd694261f8a06936f3f7869cb0906ddbd4a16b9`, `2026-12-28T22:38:14+00:00`, pinned `LIMITS.json` and `before/walk.json` digests unchanged) on Horizon `cf5448c` with real merged `GodSpeedAI/Cognate-Workbench` `28fe8bf2bf838b6144a1380170435beee8ae5486` (`#148`) and DomainForge `0.24+`. Raw outputs are in `after/walk.json` and `after/scale.json`. Journey `A` uses a stand-in on this computer for the AI worker (no outside AI model called).

### All 10 M2 section 30 items (before vs after)

| # | Item | Preregistered limit (`LIMITS.json`) | Before (`before/walk.json`) | After (`after/walk.json`, `after/scale.json`) | Outcome |
| --- | --- | --- | --- | --- | --- |
| 1 | Actions for a frequent, ordinary intention (`R1`, `G`) | `3` | `R1`: `3`, `G`: `1` | `R1`: `3`, `G`: `1` | **Passed** |
| 2 | Fields for a frequent, ordinary intention (`R1`, `G`, `R2`) | `1` | `R1`: `0`, `G`: `0`, `R2`: `3` | `R1`: `0`, `G`: `0`, `R2`: `1` | **Passed** |
| 3 | Page changes for a frequent, ordinary intention (`R1`, `G`) | `1` | `R1`: `1`, `G`: `1` | `R1`: `1`, `G`: `1` | **Passed** |
| 4 | Things to remember between screens (`R1`–`R9`, `C`, `G`) | `0` | `R2`: `2`, `R9`: `2`, `C`: `1`, `G`: `1` | `0` on `R1`–`R9`, `C`, `G` (`D`: `1` — machine address) | **Partial** (`D` exceeds `0`; standalone `D` also refused without SEA-Forge + RealityTrace) |
| 5 | First visual sign / waiting with nothing said | `<= 1,000 ms` | `maxFirst` up to `573 ms` (`E`) | `maxFirst` `5–164 ms` (`R1`: `13 ms`, `R2`: `12 ms`, `R7`: `10 ms`, `E`: `39 ms`) | **Passed** |
| 6 | Typing and switching, 95th percentile (3,000 teams) | `<= 100 ms` | Not captured in `before/walk.json` | Search typing p95: **`26.5 ms`**; ask typing p95: **`19.4 ms`**; view switching p95: **`44.9 ms`** | **Passed** (no multiplier) |
| 7 | Organization overview, 3 and 3,000 teams | `<= 1,000 ms` | Switch to Organization: `120, 96 ms` | First time (3,000 teams): **`410.0 ms`**; again (3,000 teams): **`16.5 ms`**; walk switch: `92 ms` | **Passed** |
| 8 | Finding one team among 3,000, after last key | `<= 100 ms` | Not captured in `before/walk.json` | **`14.8 ms`** (and **`21.3 ms`** with live 2,500 ms delayed `/desk/explore`) | **Passed** |
| 9 | Page memory at 3,000 teams | `< 150 MB` | Not captured in `before/walk.json` | **`12.24 MB`** (3,000 teams, 3,750 duties, 40 waiting) | **Passed** |
| 10 | Requests from an idle page (8 s at rest) | Org `<= 1`; total desk `<= 8` | Not captured in `before/walk.json` | Organization: **`0`**; total desk: **`6`** (`/desk/state.json`: 4, `/desk/conversation`: 1, `/desk/disclosure/recipients`: 1) | **Passed** |

### View-switch baseline tolerance (`max(before_mean * 1.10, before_mean + 20 ms)`)

| Measurement | Before (2 runs) | Mean | Allowed max | After (`after/walk.json`) | Outcome |
| --- | --- | --- | --- | --- | --- |
| `switch to Needs you` | `147 ms`, `69 ms` | `108 ms` | `128 ms` | `83 ms` | **Passed** |
| `switch to Organization` | `120 ms`, `96 ms` | `108 ms` | `128 ms` | `92 ms` | **Passed** |
| `open a team, at its work` | `152, 183 ms` (`open a team`) | `167.5 ms` | `187.5 ms` | `138 ms` | **Passed** |

### Delayed-dependency independence (3,000 teams, live `2,500 ms` delay on `/desk/explore`)

- `delayed route: intercepted count`: **`1`**
- `delayed route: search among 3,000`: **`21.3 ms`** (`<= 100 ms`)
- `delayed route: switch view`: **`17.2 ms`** (`<= 100 ms`)

### Walk journeys (real Horizon + real `Cognate-Workbench` `28fe8bf`)

| Journey | Before (`ok`, act/fld/pg, rem) | After (`ok`, act/fld/pg, rem) | Notes |
| --- | --- | --- | --- |
| `R1` answer something needing me | `ok`, 3/0/1, 0 | `ok`, 3/0/1, 0 | `396 ms`, first sign `13 ms` |
| `R2` set up a standing responsibility | `ok`, 12/3/3, 2 | `ok`, 5/1/2, 0 | Actions `12 → 5`, fields `3 → 1`, remembered `2 → 0` |
| `R3` see what a responsibility promises | `ok`, 4/0/3, 0 | `ok`, 2/0/2, 0 | Actions `4 → 2`, `1,526 ms → 454 ms` |
| `R4` pause and resume | `fail`, 6/0/3, 0 | `ok`, 4/0/2, 0 | Fixed (no longer folds shut) |
| `R5` change a responsibility | `fail`, 4/0/3, 0 | `ok`, 6/1/2, 0 | Now possible in place |
| `R6` what if it were paused | — | `ok`, 4/0/2, 0 | `954 ms` |
| `R7` understand what went wrong & retry | `ok`, 3/0/1, 0 | `ok`, 3/0/1, 0 | `483 ms`, first sign `10 ms` |
| `R8` end and set up again | — | **`fail`**, 2/0/2, 0 | Timed out (`20,000 ms`) waiting in walk after `C` added an overlapping draft duty |
| `R9` jump from decision to team/work & back | `fail`, 0/0/0, 2 | `ok`, 2/0/2, 0 | Now navigates directly and returns highlighted |
| `A` say what I want (stand-in AI worker) | `ok`, 4/1/1, 0 | `ok`, 4/1/1, 0 | Stand-in AI worker (no external model) |
| `B` ask what needs me in my own words | — | `ok`, 3/1/1, 0 | `254 ms`, longest wait `17 ms` |
| `C` notice duplicate work | `ok`, 3/0/3, 1 | `ok`, 2/0/2, 0 | Actions `3 → 2`, remembered `1 → 0`, `1,746 ms → 692 ms` |
| `D` let another machine give us work | `ok`, 7/2/1, 1 | **`fail`**, 6/2/1, 1 | Standalone walk does not enable `COGNATE_GOVERNANCE=sea-forge` + `COGNATE_REALITYTRACE_*`; `#326` fails closed with explicit guidance (covered by `organization:federation`) |
| `F` look for a simpler way | `ok`, 4/0/3, 0 | `ok`, 3/0/2, 0 | Actions `4 → 3` |
| `G` see what the whole organization does | `ok`, 1/0/1, 1 | `ok`, 1/0/1, 0 | Remembered `1 → 0` |
| `E` Workbench stops and comes back | `ok`, 3/0/0, 0 | `ok`, 2/0/0, 0 | `13,913 ms → 5,125 ms` |
