---
name: self-review
description: Review your own changes before finishing. Check the diff and its callers, remove debug code, verify tests, save lessons, and write a summary.
---

# Self-Review

Before you finish any task, run through this checklist.

## 1. Re-read your diff

Read every changed line (`git diff` against the base branch). Remove what you
added only to debug: logs (including anything tagged `[diagnose]`), `debugger`
statements, commented-out code, hard-coded test values or credentials, and
`TODO`s you added.

## 2. Check the callers

When you changed a signature, a return value or a behavior, search for every
caller and confirm each one still works. Code outside the diff breaks too.

## 3. Verify tests

Changed behavior has a test added or updated; deleted code has its tests
removed or updated. Run the tests for the packages you touched and confirm they
pass.

## 4. Concrete case or drop it

For each concern you still have, name the input or situation that gives a
wrong result. If you can't name one, drop the concern. If you can, fix it or
put it in the summary.

## 5. Save lessons

Look back at the run. Was anything slow to find, and where is it? Would a test,
lint rule or script have caught one of your mistakes? Did a command or approach
waste time, and what was cheaper? Did you need information or access you
couldn't get?

Save at most 3 lessons with `remember`, each 1–2 sentences specific to this
repo. None is fine. `recall` first, and pass `update_id` to improve an existing
lesson instead of saving a duplicate. An idea that needs a code change (a lint
rule, a script) goes in the summary, not in memory.

## 6. Write your summary

Put this in your final message:

```
## What changed
<One or two sentences>

## What was tested
<How you verified the change works>

## Anything I'm unsure about
<Questions for review, or "None">

Not checked: <what mattered but you did not verify, or "Nothing">
```
