# Proposal: the `agent/today` family

* **Status:** Accepted. Integrated into `SPEC.md` (§7.1, §3 profile `T-today`, §6 tool 8, §7.4, §7.5, §10, §12 AD8 and AD22 to AD25). This document stays as the design record. 2026-12-31: the former `agent/briefing` family folded into `agent/today` — one daily run, one daily app, the digest as the edition's window section; `SPEC.md` §7.4 restructured accordingly.
* **Purpose:** This document gives the rules for a daily agent-produced app. Read it before any implementation of the `agent/today` family.
* **Origin:** Design conversation, December 2026. The agent produces one app per day. The app is an ephemeral, self-contained Uxn ROM. The host delivers it before the user wakes. The host discards it when the day ends. The archive keeps the data.
* **Platform dependencies:** This document flags two platform-layer changes. It never amends platform documents from here. The changes are `sys/context/sky` (context.md §4), and the space-weather, satellite, and launch gateway slots (reader.md §3, comms.md §1). Until these exist, each dependent surface shows honest absence.

## Terms

This document introduces these terms. They have no meaning outside it.

* **edition**: the machine-composed dataset for one local day. One edition per day.
* **data include**: the plain-text file that carries the edition into the compiler. The harness emits it as hex byte literals.
* **baked**: placed into the ROM binary at compile time. Baked data changes only when the host compiles a new ROM.
* **ambient join**: a render-time computation that re-expresses a baked anchor against live ambient state (clock, position). A join adds no new claims.
* **view**: a file that the host materializes. Examples: `sys/context/*` files, a calendar index, a slot projection. Views are the only permitted source of fact lines.
* **visibility gate**: the host-side filter that keeps only sky events that the user can observe from the current position and conditions.
* **widget**: a reviewed renderer in the ROM template. Widgets draw infographics from edition records.
* **marks**: user-authored feedback lines in the journal or in annotations. A journal mark is a line that begins with `today:` in the journal window. Marks are the only user-signal channel.
* **Obsidian Tasks**: the inline checkbox task format (`- [ ] ...`) that pim.md §5.3 synchronizes into the tasks tree. The tasks projection (`tasks/<scope>/index.tsv`) carries the extracted fields: due, scheduled, priority, and recurrence.
* **user-authored**: written by the user. The agent reads user-authored files. It never writes them.
* **host-materialized**: written by the host, never by a ROM. `sys/context/` files are host-materialized.
* **self-contained**: free of runtime content reads. A self-contained ROM renders only from its baked data.
* **mute**: free of writes, spool routes, and telemetry. The today ROM is mute.
* **retrospection**: a content comparison between a past edition and later materialized truth. Retrospection uses no behavior data.
* **theme**: the user's yearly theme, in the Cortex-podcast sense. A theme states a direction for the year and its areas of focus. It is a lighthouse, not a target list. The user authors it at `notes/<year> yearly theme.md` (vault convention, lowercase).
* **project**: work the user declares current. The user authors the list at `notes/Start.md` under "Current projects" (vault convention: max 3); the declared project notes themselves are read-only deep-seek sources.
* **thread**: an interest the collect step infers from recent content. A thread binds the edition only. It never persists as state.
* **promotion**: the user's act of writing an inferred thread into a declared goal note. Promotion is always the user's act.
* **posture mode**: the motion state from `sys/context/posture` (underway, anchored, ashore, or absent). The mode weights the edition horizons.

## 1. The family (AD8 amendment)

`agent/today` joins the job families. It is a scheduled, pre-wake production run. It produces one edition of the day as an installable ROM.

* **Trigger:** the local scheduler enqueues one `schema: agent/today` job per local day. The DEFAULT hour precedes the user wake time. The request id is `today-<YYYYMMDD>`. A redelivered job therefore runs once (§6 deduplication).
* **Profile:** `T-today` (§1.1). It mounts P-class trees, so the local engine rule applies (§7.5).
* **Outputs, exactly:**
  1. one `edition_write`. This verb carries the structured edition data (§2).
  2. one `draft_write`. It stages the same content as a Markdown draft at `notes/briefings/today-<date>.md` — the today family's own write namespace. `notes/drafts/` stays the user's writing tree (blog drafts), read as window content only. This draft is the fallback surface. A failed compile or an absent today slot still leaves a readable edition.
* The run writes no annotations, no outbound, and no fetches. Calls beyond the caps fail closed. The ledger records each rejection (§7.6 pattern).

### 1.1 The `T-today` profile

| ID | Selected by | Read mounts (read-only) | Writes |
|---|---|---|---|
| `T-today` | `agent/today` | `sys/context/space`, `sys/context/sky` (when present), `sys/context/posture`, the slot views `sys/context/weather`, `sys/context/tide` (when the synthesizer emits it), `sys/context/space-weather`, `sys/context/hazard` (each replace-class, one snapshot per day, citing its own as-of), `cal/<scope>/index.tsv`, `tasks/<scope>/index.tsv`, `notes/<year> yearly theme.md`, `notes/Start.md` (declared current-projects list, plus those declared project notes read-only — the deeper-seek set), `notes/Routines.md` (rhythm context), `notes/journal/` (window), `sys/annotations/` (window), `sys/margin/` (window), `notes/drafts/` (staged drafts, window content), the today archive (§5) | one `edition_write`, one `draft_write` (to `notes/briefings/`) |

### 1.2 The goal ladder

The edition serves the user's goals at three horizons. The collect step assembles them into the work order as a goal ladder, each rung with its provenance:

1. **Today.** The route horizon from `sys/context/space` (destination, waypoints, DTG, passage phase), the calendar index, and the day's tasks. Task selection is mechanical harness work over `tasks/<scope>/index.tsv` (pim.md §5.2): open tasks whose due date is today or overdue within 7 days (DEFAULT carry-forward window), or whose scheduled date is today, capped at 8 by due date then priority. The projection already carries tasks extracted from notes by the Obsidian Tasks bridge (pim.md §5.3). The run never parses task emoji metadata itself. Where the projection or the bridge is absent, the rung shows honest absence. Underway, getting from A to B is the goal, and this rung leads.
2. **This season.** Declared projects from the current-projects list in `notes/Start.md` (vault convention: max 3), plus open research chains (§7.6 of `SPEC.md`) and open `question` records. `notes/Routines.md` supplies rhythm context for the day; its recurring items ride the tasks projection, never direct task invention.
3. **This year.** The theme from `notes/<year> yearly theme.md` (vault convention, lowercase). The harness resolves `<year>` from the edition date and never substitutes another year's file — near a year boundary the next year's theme, however early it exists, waits for its own editions. Absence is honest absence. The theme states a direction. It colors selection. It never adds tasks.

**Declared beats inferred (normative).** Rungs 2 and 3 carry only user-authored declarations. When a declaration file is absent, that rung shows honest absence. The collect step also derives threads from recent content: journal entries, recent user annotations, `sys/context/focus` subjects, recent drafts. Threads are candidate rung-2 material. The model may surface a thread in the edition as a suggestion, labeled as inferred. Every nudge is activity-relative: it carries what happened or is planned around its subject, or — when the collect step's last-mention scan over the window's views and file stamps shows a declared project gone quiet — how long it has been quiet. Quiet is computed, never guessed. For the window's major points the collect step seeks one level deeper into the declared notes and the entries that mention them; the edition surfaces at most two ideas per major point (DEFAULT), grounded in those reads. A project without activity gets the quiet scan, not the deep seek. The scan runs over a bounded lookback (DEFAULT 90 days). Promotion to a declared goal is the user's act, in `edit.rom`. The agent never writes a goal note.

**Posture weighting (normative).** The harness reads `sys/context/posture` and bakes the posture mode into the include header. The template orders sections by mode: underway leads with navigation and conditions. Anchored leads with conditions and sky. Ashore leads with projects and the theme. An absent mode orders sections evenly. The mode is baked (Tier 1). Live position joins stay live (Tier 2).

## 2. The edition verb and the data-include grammar

**`edition_write` (new verb, T-today only).** The model emits structured edition records. It emits no prose-as-data and no drawing directives. The harness validates the records against `schemas/edition_write.json` (S1 to S5 rules: `^…$` anchors, fixed-point numeric patterns). The harness composes the plain-text data include, gates it through `check.rom`, and emits it as hex byte literals. No model bytes reach the assembler (AD10 condition 1).

Each record type pairs with one template widget (§3):

| Record | Fields (bounded) | Widget |
|---|---|---|
| `line` | text ≤ 160, optional plumb path | text row |
| `event` | time, label ≤ 64, optional fixed-point `lat` and `lon`, optional plumb path | day-strip row and ambient-join anchor (§3) |
| `series` | unit, ≤ 24 fixed-point samples, delta flag | trend strip |
| `rose` | ≤ 24 direction and speed pairs | wind rose |
| `phase` | moon phase degrees, illumination fraction | moon glyph |
| `track` | ≤ 16 azimuth and altitude points, start and end times | pass arc |
| `skyline` | phase token, twilight times | sky header line |
| `tide` | station ≤ 32, optional datum ≤ 16, 2 to 8 extreme events: time, kind high/low, height in cm | tide curve |
| `count` | labeled integer counters (queue, unread, fetches) | status pills |

The include header carries the date, the as-of time, and the posture mode (§1.2). Caps: the data include targets 8 KiB and caps at 16 KiB. One edition carries at most 4 series. Labels are single-line and control-free (S2). The compile gate refuses a template and include pair above the 60 KiB ROM cap (§3, condition 5 arithmetic).

**Sourcing discipline (normative).** Each factual line cites its view: `sys/context/space` for conditions and route horizon, `sys/context/weather` for conditions series, `sys/context/tide` for the tide curve, `sys/context/sky` for sky events, the calendar index for events, and slots for hazards and space weather. The model selects and words. It never invents a number, an event time, or a sky fact. A fact line with no view line behind it fails validation. Model memory supplies explanatory prose only. It never supplies a fact line. In the fallback draft, grounding renders as in-text standard Markdown links: the label is the human phrase for the source, the target is the percent-encoded draft-relative path (vault convention: `%20` for spaces, the `.md` extension kept); validation runs over link targets. Marginalia and annotation links point at the document and place they annotate — the span named in prose — never at the record file.

## 3. The today ROM

This ROM generalizes the former briefing ROM (§7.4). Its window section carries the briefing digest. The slug is `today` and matches `^[a-z0-9-]{1,10}$`. The metadata follows hig.md §8.1. The launcher icon (0x83) comes from the shared atlas.

### 3.1 The self-containment contract (AD23)

A compiled today ROM renders only from its baked data include. It reads zero content trees at runtime. It reads no `sys/context/`, no `cal/`, no `notes/`, and no forecast file again. The sanctioned runtime surface is exactly this list:

* Screen and System. The theme load through `lib/theme.tal` is the sole File-device read (`app.md` §2, the user-theme rule).
* Datetime. It compares the host clock against the edition day (the `[ DAY STALE ]` badge, utility.md §7.9) and feeds the ambient joins. The ROM degrades silently when the device is absent.
* `sys/plumb`. Jump dispatch uses baked literal paths. The target app reads at tap time. Plumb is egress, not a read.

### 3.2 The two tiers of fact

* **Tier 1 (baked content).** The run composes everything, including the join anchors: event times, venue coordinates, and track points. Tier 1 is archiveable and deterministic.
* **Tier 2 (ambient joins).** The template re-expresses a baked anchor against the ambient context channel: `sys/context/space` and `sys/context/posture` through `lib/context.tal`. These files are host-materialized with a single writer (context.md §4). A join can re-express a baked anchor. It can never introduce a claim. Examples: "in 1h" from the clock, "5km away" from position and venue coordinates.
* A join degrades to the baked static form when the context file or the position is absent. The compile-time snapshot of the same computation, stamped with its as-of time, is an acceptable static form. Joins suspend while the stale badge shows.
* The join arithmetic is pinned: integer fixed-point numbers, equirectangular distance rounded to kilometers, and deltas in minutes. Satellite-pass visibility computes topocentric altitude from the observer-centered ENU transform — a geocentric-direction shortcut counts passes over the horizon's far side as visible, and is a conformance failure — and sidereal time derives from the full Julian date, whole day and day fraction together. Every implementation renders the same sentence from the same inputs. This follows the Uxn-safe RRULE date math discipline.

### 3.3 Interaction without animation

The primary interface is e-ink (HIG §2.2). The ROM renders once as a static frame at open. Each later redraw has a user cause: section navigation (d-pad keys and softkeys), pointer selection, or tap-to-plumb. Each redraw updates only its dirty regions. The ROM runs no timers and no autonomous refresh cycles. Tier-2 values recompute at render time and at each interaction. The template follows the HIG §2.5 typography, the §3 two-tone legibility rule, the §4 type scale, and the design-rules.md §2 grid discipline. The §6 layout audit passes before a template version pins.

### 3.4 The widget repertoire (reviewed assets)

The initial set: day-strip timeline with a now-marker, trend strips, wind rose, moon glyph, pass arc, tide curve (when the synthesizer emits the tide view), status pills, and text rows. The template decides the rendering from data presence. A section with a series draws its graphic. A section without one draws its summary line. A section whose backing view is absent is skipped entirely — no absence prose, no placeholders; the layout collapses around the sections that render. The model chooses the data. The template draws the pixels. Widgets grow only as reviewed amendments (§6, the slow loop).

### 3.5 Build and install

The compile is a pure function: `template_version + include_bytes → ROM bytes`. The toolchain is stock (AD15 ladder). Identical inputs rebuild byte-identical ROMs. The conformance suite asserts this. The graph performs compilation and installation. The run never holds a `sys/app/` mount (§7.4 condition 3). The graph installs `sys/app/today/today.rom` with a delete-then-swap: the graph removes day N when day N+1 lands. A day without a successful run has no ROM. This is honest absence (AA4). The draft always exists.

### 3.6 Views, keys, and plumb verbs (sketch)

This sketch folds the former briefing ROM ideas into the today ROM. It is a design record only. The normative behavior specification is written at activation in `SPEC.md` §7.4, per the dormant-ROM rule.

The template renders these sections. The posture mode orders them (§1.2):

- **Agenda.** The day-strip carries the calendar events and the due tasks. Each row plumbs to its source record.
- **Conditions.** The trend strips carry pressure and wind. The wind rose carries the direction and speed pairs. The tide curve renders when the tide view exists. The route horizon renders when a route is active.
- **Sky.** The skyline header carries the moon glyph and the twilight times. Event rows render the pass arc when a track exists.
- **Nudges.** The goal-ordered suggestions (§1.2). Each nudge plumbs to its grounding material where the grammar carries a path.
- **Window.** The former briefing digest: the preceding window's marginalia by kind and work, staged drafts, pending approvals, open questions, and queue state. Ledger facts and counters feed it. It renders summarize-only with zeros included.
- **Counts.** The status pills carry the queue, unread, and fetch counters.

The keys follow the one-hand discipline of the HIG:

1. The up and down keys move the section focus.
2. The left and right keys page within a section when it overflows the 30 × 20 grid.
3. The select key plumbs the focused row to its baked target.
4. The softkeys open the section jump list and show the archive date. Back returns to the top.
5. Each press causes one dirty-region partial refresh. The ROM runs no key loops and no timers.

The plumb verbs use baked literal targets (`launcher.md` §2.8):

- Calendar rows plumb `to: cal` with the event record path.
- Task rows plumb `to: tasks` with the task path.
- Draft and margin rows plumb `to: read` or `to: edit` with the document path.
- Theme and project rows plumb `to: edit` with the goal note path.
- Annotation rows plumb `to: read` with the annotation record path.
- A section whose backing view is absent is skipped, never stubbed.

Each section renders within the include caps of §2. A section that overflows its cap pages instead of clipping.

## 4. Sky facts

The sky section uses three source tiers, in preference order:

1. **Local computation.** Moon phases, twilights, rise and set times, conjunctions, meteor-shower peaks (a static annual calendar), and eclipses. The host computes these deterministically, offline, and without a fetch. This tier supplies most useful sky facts.
2. **Gateway slots.** Space-weather Kp, comet magnitudes, CelesTrak TLEs (the host propagates bright passes), the launch schedule, and GDACS hazards. Hazards already have a platform path. The slots follow reader.md §3: replace-class, one snapshot per day. A slot fact cites the slot record's own as-of stamp. A record older than its replace-class period renders with its age stated or degrades to absence. A stale slot never masquerades as fresh.
3. **Nothing from model memory.** A fact line without a view line behind it fails (§2).

**The tide relevance gate (normative discipline).** Tides matter where the range does. The synthesizer emits the tide view only where the station's diurnal range reaches the DEFAULT 1 m floor: macro-tidal coasts (New Zealand, Scotland) render their curve; micro-tidal basins (the Mediterranean, the Caribbean) suppress; the Baltic and inland positions hold no tide station and render honest absence — the section skips.

**The visibility gate (normative discipline).** Raw astronomy is noise. The context synthesizer emits only events that the user can observe from here: nautical night, moon set or crescent for faint events, forecast cloud, and the altitude floor. The synthesizer already holds position (Signal K route horizon) and the cloud forecast. The agent selects from gated events. It does not gate again. An empty sky section renders "no events tonight". This is the sky's truth, not a breakage.

## 5. The archive

The edition is ephemeral. Its inputs are the memory.

* **Layout:** `apps/agent/archive/today/<YYYY-MM-DD>/data.txt` holds the pre-hex data include. One manifest row records: date, `run_id`, `template_version`, include hash, ROM size, engine, and token cost (ledger facts, §9).
* **Retention:** data includes and manifest rows persist indefinitely. A size budget may bound them later. The compiled ROMs expire after 30 days (DEFAULT). The template and include rebuild them byte-identically.
* **Sync:** the archive holds content artifacts. They sync as small append-class text. The archive stays machine-pure. User marks never land in it (§6).

## 6. The learning loop

The loop keeps memory of content and amnesia of behavior.

**Structural amnesia (normative).** The today ROM is mute. It writes no files, holds no spool route, and emits no telemetry. Usage never reaches the agent, because no channel exists. CE6 and INV-6 hold by construction. The today subsystem stores no learning counters, event rings, or weights.

Three legal channels exist:

1. **User marks.** The collect step reads recent marks from `notes/journal/` and `sys/annotations/`. These trees are P-class and read-only. A journal mark is a line that begins with `today:` in the journal window. Other journal lines are readable context, never marks. The doctrine turns marks into selection and weighting decisions. Each decision binds this run only. Marks stay binding as long as the user leaves them.
2. **Retrospection.** The harness compares yesterday's baked claims against today's materialized truth. Examples: claimed wind against the slot record, a cancelled appointment, a peak that cloud hid. Both sides are files. No behavior data appears. The harness computes the comparison into the work order. Lessons from it bind this edition only. The run re-derives them daily and never caches them as state. A source-reliability claim in the edition cites the archived editions it compared.
3. **The slow loop.** Marks and retrospection can accumulate into a pattern. The run then stages at most one retrospective proposal draft per period (DEFAULT weekly). The proposal names a widget, a grammar record, or a doctrine change, and cites the editions and marks behind it. Adoption is a reviewed repository amendment (INV-3 path). Template, grammar, and doctrine change together, one amendment per widget and record pair. The machine proposes. The human disposes.

The archive is therefore also the library. Past editions ground each future edition. The widget repertoire grows only on evidence from the archive and the marks.

## 7. The doctrine asset (`prompts/agent-today.md`)

The harness selects this asset mechanically by `schema: agent/today` (AD16). Its duties: compose one edition from grounded views only, and cite a view behind each fact line. Respect the visibility gate. Read the goal ladder first (§1.2), and order nudges by goal proximity: today before season before year. Make every nudge activity-relative: what happened or is planned around the subject, or how long a declared project has gone quiet — quiet comes from the collect step's last-mention scan, never from memory. For each major point, seek one level deeper into the underlying notes and surface at most two ideas grounded there. Link marginalia to the document and place they annotate, never to the record file. Write the fallback draft as a briefing from the research assistant: second person, prose sentences, links in-text at the concept they ground, never trailing path citations. When two candidate lines tie, prefer the line that serves the theme. Label every inferred thread as inferred. Suggest promotion in plain text. Never write a goal note. Read the marks and the "yesterday vs. actual" section before selection. Weigh conditions toward sources that retrospection shows reliable. The window section is summarize-only. It renders ledger facts and counters honestly — zeros included where the view is mounted, absence where it is not; a counter whose ledger view is not mounted renders as absence, never as zero. A section whose backing view is absent is skipped outright, never stubbed. Render an empty section as truth where emptiness is itself the truth. Write at most one `edition_write` and one `draft_write`. Write no annotations, no outbound, and no fetches. Render an empty section as truth.

## 8. Conformance additions (§10)

* **Determinism:** identical template and include pairs rebuild byte-identical ROMs. A fixture pair asserts this.
* **Grammar:** edition record accept and reject fixtures. Over-cap series, unanchored numerics, control characters, and fact lines without view citations reject. A window count without a ledger fact rejects. A tide record with fewer than two events or an out-of-range height rejects. Absent sources degrade to honest absence.
* **Self-containment:** the today ROM performs no File-device reads beyond `.theme`, and no writes of any kind. Plumb targets are baked literals.
* **Joins:** pinned arithmetic vectors for distance and time delta. Absent context renders the static form. The stale badge dominates past the edition day. Satellite-pass visibility renders topocentric altitude from the observer-centered ENU transform; a geocentric-direction implementation is a conformance failure.
* **The draft:** the fallback draft lands only in `notes/briefings/`, writes no absence prose for skipped sections, zero-fills only from mounted views, and every in-text link target resolves within the run's grounded views, with marginalia pointing at the annotated document — never the record file. The last-mention scan is deterministic over its bounded lookback, and the deeper seek surfaces no more than two ideas per major point.
* **Muteness:** the ROM has no telemetry channel. The suite asserts this structurally: no spool, no File writes, no notify.
* **Learning boundaries:** hostile fixture corpora produce no fact lines beyond view-cited facts. More than one proposal per period fails. No behavioral state enters any tree.
* **Goal boundaries:** goal notes stay read-only to the agent. Inferred threads bind the edition only. Hostile journal content produces no writes and no fetches. A missing goal note renders honest absence. Task selection reads the projection only; a hostile task line never causes a write or a fetch.
* **Lifecycle:** the graph installs with delete-then-swap. A failed compile leaves the draft only. The rollback purges the archive row by `run_id` (§9). ROM binaries expire per the retention rule.
* **Engine placement:** `T-today` runs on the local engine. A hosted engine for this profile is a recorded deviation, never a silent default.

## 9. Decisions and platform flags

**AD amendments:**

* **AD22:** `agent/today` is the fourth family. `edition_write` is its exclusive verb. `T-today` is its exclusive profile. One edition per local day rides a deterministic request id.
* **AD23:** the today ROM is self-contained. It reads zero content at runtime. Its sanctioned surface is Screen and System with the theme read, Datetime for staleness and ambient joins, and plumb egress. Content is baked. Joins re-express baked anchors against the single-writer ambient channel only.
* **AD24:** the today subsystem learns from user marks and retrospection only. It re-derives lessons daily and never persists behavioral state. The today ROM is mute by construction. Repertoire growth rides reviewed amendments only.
* **AD25:** declared goals are user-authored notes at conventional paths (`notes/<year> yearly theme.md` — vault convention, lowercase, the year resolved from the edition date and never substituted from another year's file — and the declared current-projects list in `notes/Start.md`). Spaces in vault filenames validate (S3). Absence is honest absence. Inferred threads bind the edition only, always labeled as inferred. Promotion to a declared goal is the user's act, never an agent write.

**Platform flags (flagged upstream; adopted when the platform layer amends):**

1. `sys/context/sky` as a §4 context file (context.md). The context synthesizer computes it with the visibility gate applied host-side.
2. The replace-class gateway slots `space-weather`, `satellites`, and `launches` (reader.md §3, comms.md §1), beside the existing weather, tide, and hazard slots.

Until both exist, the today family ships on locally computed ephemeris alone. Each slot-dependent surface shows honest absence.
