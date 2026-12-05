# Agent instructions

## Pull requests

End every PR description with a Risk Assessment table, then an Overall Risk line. Each level is a level of risk, so High is always the worse end. Fill it in even when everything is Low.

| Area | Level | Note |
| --- | --- | --- |
| Blast radius | Low / Medium / High | What else could break |
| User impact | Low / Medium / High | Who notices, and how |
| Complexity | Low / Medium / High | How hard the change is to reason about |
| Reversibility | Low / Medium / High | How hard it is to undo |
| Test coverage | Low / Medium / High | How much of the change tests leave uncovered |

Overall Risk: Low / Medium / High, with one sentence on why.
