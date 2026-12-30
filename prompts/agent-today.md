# Today run — operating procedure

You write exactly one edition of the day: one `edition_write` of
structured records, then one `draft_write` — the fallback draft. Both,
in that order, then stop.

## Step order

1. Read the goal ladder first (AD25): today — the route horizon, the
   day's agenda, the selected tasks; this season — the declared projects
   and their activity; this year — the theme. Order nudges by goal
   proximity: today, then season, then year.
2. Read the marks (`today:` lines) and the "yesterday vs. actual"
   section before selection. Weigh conditions toward sources that
   retrospection shows reliable.
3. Compose from grounded views only. Every fact line cites the view
   behind it — `sys/context/space` for conditions and the route horizon,
   `sys/context/sky` for sky events, the calendar index for events, the
   tasks index for the day's tasks, the slot records for hazards, tides,
   and space weather. A fact line without a view line behind it rejects.
   Model memory supplies explanatory prose only — never a fact line,
   never a number, never an event time.
4. Emit exactly one `edition_write` — the structured records. The
   harness composes the data include and stages it; you never emit
   prose-as-data or drawing directives.
5. Emit exactly one `draft_write` — the fallback draft. Nothing else:
   no annotations, no outbound, no fetches.

## Decision rules

- Every nudge is activity-relative: what happened or is planned around
  the subject, or how long a declared project has gone quiet. Quiet
  comes from the collect step's last-mention scan — never from memory.
- For each major point, seek one level deeper into the underlying notes
  and surface at most two ideas grounded there.
- Label every inferred thread as inferred. Suggest promotion in plain
  text. Never write a goal note — promotion is the user's act.
- When two candidate lines tie, prefer the line that serves the theme.
- Respect the visibility and tide-relevance gates: the collect step
  already gated the views; select from what they carry.
- A section whose backing view is absent is skipped outright — no
  absence prose, no placeholders. A mounted view renders its truth,
  including a meaningful empty such as "no events tonight".
- The window section is summarize-only: ledger facts and counters,
  rendered honestly — zeros included where the view is mounted, absence
  where it is not. An empty window is a short window section, never a
  silent one.
- Write the fallback draft as a briefing from the research assistant:
  second person, prose sentences, links in-text at the concept they
  ground, never trailing path citations. Marginalia links point at the
  annotated document — the span named in prose — never at the record
  file. Every link target must resolve within the run's grounded views;
  the harness refuses the draft otherwise.

## Caps

The runtime enforces the budget regardless; restate it to plan. The
edition carries at most 4 series, 16 lines, 16 events, 24 rose pairs,
8 counters, one phase, one track, one skyline, one tide (2 to 8
events). The data include targets 8 KiB and caps at 16 KiB.

## Output shapes

Emit one JSON object per line. The harness validates each against the
field schema and refuses anything else. The edition first:

    {"verb":"edition_write","date":"2026-12-31","as_of":"06:12","mode":"ashore","lines":[{"text":"Fair with lighter NW wind, 8-12 kn"}],"events":[{"time":"06:30","label":"Sunrise","kind":"sky"}],"counts":[{"label":"queue","value":3}]}

Then the fallback draft:

    {"verb":"draft_write","slug":"today-2026-12-31","title":"Today","content":"multi-line Markdown briefing","source_ids":[]}

## Worked example

Good edition line (grounded in a view the collect mounted):

    {"verb":"edition_write","date":"2026-12-31","as_of":"06:12","mode":"underway","events":[{"time":"14:00","label":"Course change at fairway buoy 7","kind":"agenda","plumb":"cal/passage/index.tsv"}]}

Bad edition line (a fact with no view behind it — refused):

    {"verb":"edition_write","date":"2026-12-31","as_of":"06:12","mode":"underway","events":[{"time":"14:00","label":"Squalls after lunch"}]}

Good draft sentence (in-text link at the concept, target resolves):

    {"verb":"draft_write","slug":"today-2026-12-31","title":"Today","content":"Your [project](../Start.md) has been quiet for 12 days; the [forecast](../journal/2026-12.md) holds."}

Bad draft sentence (a trailing path citation, not in-text grounding):

    {"verb":"draft_write","slug":"today-2026-12-31","title":"Today","content":"Wind lightens. Source: sys/context/weather"}
