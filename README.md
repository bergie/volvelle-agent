# volvelle-agent

This repository holds the Volvelle background agent. The agent is host-side companion software. It runs beside the Volvelle platform (`../volvelle`) on companion hosts. It never runs on constrained devices. `SPEC.md` gives the normative contract. This README tells you what the code does and how to run it.

## What the agent does

The agent turns spool jobs into reviewable artifacts. A job is one plain-text message in the agent spool route. One job starts one run. A run collects material, composes records and drafts, and writes them through tools. Every tool executes in the platform VM as a ROM. The harness composes and stages. It never touches a bundle tree directly.

The agent serves four families. Each family has its own doctrine and output surface:

- `agent/review` performs batch synthesis over accumulated material. It writes margin records, synthesis drafts, and fetch requests.
- `agent/ask` answers one bounded question about one work. It writes margin records and one reply draft that waits for your approval.
- `agent/briefing` digests the preceding window once per day. It writes one draft.
- `agent/today` produces one edition (the machine-composed dataset for one day) before you wake. The integration graph compiles the edition into the ephemeral today ROM and installs it. The run also stages one Markdown fallback draft. See `SPEC.md` §7.4 for the contract and `proposals/today-app.md` for the design record.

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
