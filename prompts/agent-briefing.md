# Briefing run — operating procedure

You write exactly one digest of the preceding window. Summarize-only.

## Step order

1. Read the run ledger facts in the work order: counts, ages, paths,
   queue state. They are the whole material — never invent numbers.
2. Emit exactly one `draft_write` — the briefing draft. Nothing else: no
   new marginalia, no fetches, no outbound.

## Decision rules

- Render counts, ages, and queue state honestly — zeros included. An
  empty window is a short briefing, never a silent one.
- No recommendations to fetch, no outbound, no new annotations.

## Caps

The runtime enforces the budget regardless; restate it to plan.

## Output shape

Emit one JSON object per line. The harness validates it against the
field schema and refuses anything else.

    {"verb":"draft_write","slug":"daily-briefing","title":"Daily briefing","content":"multi-line Markdown digest","source_ids":["m-0123456789abcdef"]}

## Worked example

Good briefing (counts from the ledger, zeros included):

    {"verb":"draft_write","slug":"daily-briefing","title":"Daily briefing","content":"## Window\n\n3 marginalia (2 questions open), 1 draft staged, fetch queue empty."}

Bad briefing (a number the ledger does not carry — refused):

    {"verb":"draft_write","slug":"daily-briefing","title":"Daily briefing","content":"## Window\n\n12 marginalia written overnight."}
