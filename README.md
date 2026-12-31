# volvelle-agent

This repository holds the Volvelle background agent. The agent is host-side companion software. It runs beside the Volvelle platform (`../volvelle`) on companion hosts. It never runs on constrained devices. `SPEC.md` gives the normative contract. This README tells you what the code does and how to run it.

## What the agent does

The agent turns spool jobs into reviewable artifacts. A job is one plain-text message in the agent spool route. One job starts one run. A run collects material, composes records and drafts, and writes them through tools. Every tool executes in the platform VM as a ROM. The harness composes and stages. It never touches a bundle tree directly.

The agent serves three families. Each family has its own doctrine and output surface:

- `agent/review` performs batch synthesis over accumulated material. It writes margin records, synthesis drafts, and fetch requests.
- `agent/ask` answers one bounded question about one work. It writes margin records and one reply draft that waits for your approval.
- `agent/today` produces one edition (the machine-composed dataset for one day) before you wake. The local scheduler enqueues one `agent/today` job per local day under the deterministic request id `today-<YYYYMMDD>`, so a redelivered job runs once. A run stages the edition's data include into the agent archive (`apps/agent/archive/today/`) and stages one Markdown fallback draft at `notes/briefings/`. The integration graph compiles the include into the ephemeral today ROM and installs it once the reviewed template ships; until then the draft is the edition's readable surface. The former `agent/briefing` family folded into this one (AD22) — a stale `agent/briefing` job tombstones as an unknown family. See `SPEC.md` §7.4 for the contract and `proposals/today-app.md` for the design record.

## How a run stays safe

The contract enforces containment structurally. It never trusts prompt discipline alone:

- The agent holds no network capability. Fetch egress rides spool jobs. Outbound mail is a draft you send.
- Every bundle-tree byte passes through a tool ROM in the VM. The toolbin supplies read, list, search, write, verify, and check mechanics.
- The model proposes. The harness validates, composes, and stages. The VM disposes.
- Every artifact carries a `run_id`. Rollback purges by exactly that id. Human edits quarantine instead of deleting.

## Repository layout

- `SPEC.md` holds the normative agent contract. It embeds the schemas.
- `proposals/` holds design proposals and their acceptance status.
- `bin/` holds the drain-cycle runner (`agent.js`) and the NoFlo integration graph (`agent-graph.js`).
- `graphs/` holds the integration graph source (`agent-runs.fbp`).
- `components/` holds the graph components: the run line, the fulfillment line, notify materialization, and the fetch relay.
- `lib/` holds the harness: the run lifecycle, collection, profile selection, engines, the toolbelt, composers, the ledger, rollback, schemas, and the sandboxed Uxn VM runner.
- `prompts/` holds the doctrine assets, one per spool family.
- `schemas/` holds the tool field schemas.
- `toolbin/` holds the tool ROM sources and their committed binaries.
- `test/` holds the conformance suite.

## Running

You need Node.js 22 or later.

1. Install dependencies with `npm install`.
2. Run the test suite with `npm test`.
3. Rebuild the toolbin ROMs after a toolbin source change with `npm run build:roms`. The committed binaries are the test surface, so the suite fails on drift.
4. Run one drain cycle against a working root with `npm run agent -- --once --root apps/agent`.
5. Run the integration graph with `npm run graph`.

The drain cycle reads jobs from `spool/in/agent/` under the working root. Durable state lives under the state directory (default `/var/lib/volvelle/agent/`). This state never syncs. The working-root map is configuration (`--map` or `--map-file`), never discovery.

Check a boot before you start it: `npm run agent -- --doctor`. Structural failures fail the boot with exit 1; a missing tree warns and degrades to honest absence (§3).

### The daily edition

The today family enqueues by cron: `node bin/schedule.js --root apps/agent` at the configured pre-wake hour. The enqueue is idempotent — a completed run or a pending job skips the day, so a redelivered cron tick stays harmless. The deterministic request id (`today-<YYYYMMDD>`) dedups once more at the run (§7.1).

### Engines

The default `stub` engine makes no tool calls. A run over it ledgers honest zeros — useful for wiring checks, not for output. Two real engines ship:

- `--engine pi` drives the pi CLI: one invocation per turn, the prompt asset as the system prompt.
- `--engine glm` drives Z.ai's OpenAI-compatible chat-completions API: model `glm-5.3-flash` by DEFAULT, the key from `ZAI_API_KEY`, the endpoint and model overridable through `ZAI_BASE_URL` and `GLM_MODEL`.

A hosted engine is an egress sink for prompt content. The DEFAULT refuses it for the private-tree profiles (`R-own`, `A-ask`, `T-today`) — those runs execute the stub, disclosed in the ledger's engine column. Two recorded paths unlock real synthesis: a local model under the pi CLI takes `--hosted=false`; a deliberate hosted deployment records the deviation with `--hosted-private` (§7.5, INV-5) — the doctor discloses it, and every ledger row names the engine that ran. Without one of the two, only `R-chain` runs see real output.

### The working-root map

The map is one JSON object: tree key → host path. The harness reads exactly these keys and no others. A key absent from the map removes its surfaces honestly: reads fail as missing paths, and a today section whose backing view is absent is skipped, never stubbed.

- `notes` — the vault: `notes/`, `notes/journal/` (the today marks window), `notes/drafts/` (the user's writing tree), the goal-ladder notes (`notes/<year> yearly theme.md`, `notes/Start.md`, `notes/Routines.md`), and the today family's write at `notes/briefings/`.
- `annotations` — user annotation sidecars (`sys/annotations/`).
- `margin` — agent marginalia (`sys/margin/`).
- `feed`, `read-later`, `books`, `zim`, `shared` — inbound and library trees (untrusted input).
- `mail`, `chat`, `contacts` — comms trees; `mail` and `chat` are read-only to the agent (AD5).
- `cal`, `tasks` — the projections (`cal/<scope>/index.tsv`, `tasks/<scope>/index.tsv`). The today run's agenda and task selection read only these.
- `context` — the `sys/context/` views: position, posture, weather, tide, sky. The today run's conditions and posture mode come from here.

## Editing schemas

`schemas/` is the edit entry point. After you edit or add a schema:

1. Put the file name in the pinned order in `scripts/sync-schemas.mjs`, `lib/schemas.js`, and `test/schemas.test.js`.
2. Run `npm run sync-schemas`. The script embeds the schemas into `SPEC.md`.
3. Run `npm test`. The suite asserts that `SPEC.md` matches the schema files byte for byte.

## Documents

- `SPEC.md` is the normative contract. Read it before you change behavior.
- `proposals/today-app.md` records the accepted today-app amendment and its platform dependencies.
- `../volvelle/docs/` owns every shared surface: storage, the reader, comms, pim, context, formats, notifications, and the HIG.

## License

The specification (`SPEC.md`) is CC0-1.0. The implementation in this repository is EUPL-1.2.
