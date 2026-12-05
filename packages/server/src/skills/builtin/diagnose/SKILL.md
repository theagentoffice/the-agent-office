---
name: diagnose
description: Reproduce a bug before fixing it. Use when the task is a bug, a regression, a failing test, or "X doesn't work". Get a failing command first, test theories one at a time, prove the fix with a regression test, and name the cause.
---

# Diagnose

A fix you never saw fail is a guess. Reproduce the bug before you change code.

## 1. Reproduce first

Before any theory, get one command that fails because of this bug: a test, a
script, a curl. It must:

- check the exact symptom the ticket describes, not a nearby one;
- give the same result every run;
- run in seconds.

Show the command and its failing output before you change code.

## 2. Shrink it

Cut the reproduction down to the smallest input, file or test that still fails.
Each thing you remove that keeps it failing is one less place to look.

## 3. Several theories, each with a prediction

List about three possible causes, most likely first. For each, say what you
would change and what the reproduction should then do. Test one variable at a
time, and drop a theory as soon as its prediction fails.

## 4. Tag debug output

Prefix every temporary log or print with `[diagnose]`, so one search finds them
all. Remove them before you finish.

## 5. Fix, then prove it

Turn the reproduction into a regression test. Watch it fail, apply the fix,
watch it pass. If no test is possible (timing, hardware, a third-party
service), say why in the summary and keep the manual command.

## 6. If you cannot reproduce it

Stop. Do not guess a fix. Say what you tried and what happened, then ask the
user for logs, exact steps or the environment (with `request_user_input` if you
have it).

## 7. Name the cause

The final summary says what caused the bug, in one or two sentences, and which
command now shows it fixed.
