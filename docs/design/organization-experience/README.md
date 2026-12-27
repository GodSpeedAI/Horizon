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
