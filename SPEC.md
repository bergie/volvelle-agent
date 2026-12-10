# Volvelle Background Agent Specification

* **Degree:** `128K` — in flux. Strictly warmer than the Volvelle platform layer (`100K`, `../volvelle/SPEC.md`) it builds on: the agent depends on the platform, so it cools only after — and never below — the layer that supports it. Until the stamp this document changes in place; interim mechanisms are marked and scheduled for removal before the stamp.
* **Status:** Working specification for the Volvelle background agent & research subsystem: an asynchronous, offline-first research archivist, cross-referencer, and reading companion running on companion-class hosts. The reference implementation lives in this repository (JavaScript, host-side process). Every shared surface it touches — annotation sidecars, the spool, notifications, Factotum, the context engine — is owned by the Volvelle layer's normative documents; this document adds only the agent's own contracts and MUST NOT contradict them. Where the two disagree on a shared surface, the Volvelle document is right and this one is wrong.
* **License:** CC0 1.0 Universal (this specification) / EUPL-1.2 (the reference implementation in this repository)
* **Audience:** Implementers of the Volvelle background agent, and reviewers of how the agent interacts with the Volvelle host layer.

---

## 0. Scope and conformance

The **background agent** is host-side companion software. It is never a ROM: it runs no VM, owns no viewport, and is invisible to the Varvara device contract. The stock-tooling invariant applies unchanged (`../volvelle/SPEC.md` §1.1, SD40): the agent never modifies Uxn, Varvara, any ROM binary, or any VM behavior, and its outputs are plain files and spool messages the host already serves.

The agent runs on **companion-class hosts** — the shore node, the boat Pi, a desktop host, any full-shell host whose platform provides a host-graph runtime (`../volvelle/SPEC.md` §4). Constrained devices (the T-Deck Max class) never run the agent: they enqueue jobs into `spool/out/`, consume the synced results, and degrade standalone forever (zero agent results is a supported steady state — placeholders and staleness notation, never breakage).

Conformance is behavioral, in three obligation classes:

* **Core duties.** A conforming agent MUST implement §4 (security invariants), §3 (mount policy), §5 (sidecar discipline), §6 (tool contract), §7 (run lifecycle), and §9 (audit & rollback) in full.
* **Conditional capabilities.** The interactive query channel (§7.1) and the briefing ROM (§7.4) require conditions named in §12 (AD9, AD10); outside their conditions the capability is absent, and the agent still conforms. Run-authored tools (§6) are core: they ride the same VM mechanism as the supplied toolbin.
* **Implementation freedom.** Which engines compute (models, rules, plain `awk`), which language the runtime is written in, how checkpoints are stored, and where host-internal state lives are implementation choices (§12, AA1) — the contract is the plain-text surfaces and the behavioral guarantees, nothing else.

### 0.1 Normative language

- **MUST / MUST NOT**: hard constraint. Never override.
- **MAY**: an allowed option; conformance does not depend on it.
- **DEFAULT**: do this unless there is a concrete reason not to; deviations are stated.
- **ASSUMPTION `(AA#)`**: a provisional assumption listed in §12; follow it and note it. **DECISION `(AD#)`**: a pinned decision listed in §12.

## 1. The agent model

1. **Structural containment over prompt trust.** Language models hallucinate, game specifications, and follow instructions hidden in untrusted text. Epistemic and security boundaries are enforced structurally — the platform's mount policy and File-device access modes, the untrusted-ROM DEFAULT, anchor gates inside the tools, spool-gated egress — never by prompt instructions alone. The model proposes; the harness and the VM dispose.
2. **Human authorship immutability.** User notes (`notes/`) and user annotations (`sys/annotations/`) are read-only to the agent, always (§3). Machine-authored content lives in its own namespaces and renders distinct from human content (agent marginalia: dotted underline, mono face, `reader.md` §11.7).
3. **Zero ambient authority & spool-gated egress.** The agent holds no live network sockets, no signing keys, no payment or OAuth credentials, no outbox write access. Every external interaction is a plain-text spool job fulfilled by the gateway or comms host graphs, and every outbound correspondence is a draft a human sends.
4. **Crash-resilient, idempotent execution.** Companion hosts sleep, lose power, and run on solar budgets. Runs checkpoint durable state; every tool is idempotent and replay-safe; a replayed run converges to the same artifacts instead of duplicating them (§6, §9).
5. **The sync boundary.** Inputs are user content only; outputs are content. The agent never computes over or emits derivations of behavior: context stores, event rings, and learning counters are never inputs, never outputs, never subjects (CE6, `context.md`; the boundary principle of `../volvelle/docs/proposals.md` P24).
6. **Engines are implementation freedom.** Which engine accepts a run and how it computes — local quantized models, frontier APIs while docked, deterministic scripts — is invisible to the contract and recorded as provenance, never as behavior (`../volvelle/docs/proposals.md` P24 ethos).

## 2. Architecture & topology

The agent harness is one host-side process (or service) beside the Volvelle platform on a companion host; its tools execute in the platform's VM. Its only integration surfaces are working-root trees, spool routes, and the host's notification path — the same surfaces any bundle's host graph uses:

```text
+------------------------------------------------------------------------------+
| Companion host (shore node / boat Pi / desktop)                              |
|                                                                              |
|   Volvelle platform: ROMs (reader.rom, edit.rom, chat.rom, mail.rom, ...)    |
|   + host-graph runtime + spool + notify ingress + Factotum                   |
|         |                                       |                            |
|         | bundle working roots                  | spool routes (mailbox/*)   |
|         | (reader, comms, pim)                  | + RRCP custody             |
|         v                                       v                            |
|   +----------------------------------------------------------+              |
|   | Agent harness (this repository)                          |              |
|   |   checkpointed runs · ledger · prompt assets (§7.5)      |              |
|   |   host-internal state — never ROM-visible (§3)           |              |
|   +------------------------------+----------------------------+              |
|   |                            | stages tool calls (§6)     |              |
|   +----------------------------v----------------------------+              |
|   | Host VM: prebuilt toolbin + run-authored tools           |              |
|   |   read.rom · list.rom · search.rom · write.rom ·    |              |
|   |   verify.rom · check.rom                             |              |
|   |   policy-gated mounts; scratch working directories       |              |
|   +----------------------------------------------------------+              |
|         | writes: sys/margin/<tree>/<path>.rec, notes/drafts/<slug>.md      |
|         | appends: agent spool routes (published onward by the graph)   |
|         | requests: notifications via the notify handoff (§7.3)             |
|         v                                                                   |
|   Content gateway (fulfills fetch jobs, reader.md §9)                       |
|   Comms host graphs (transmit only what a human sent)                       |
+------------------------------------------------------------------------------+
```

Constrained devices participate only through the spool and sync: a device enqueues an agent job from its own `spool/out/`, RRCP custody moves it to a custodian (any paired host advertising the agent's families), and the results sync back as ordinary files. The agent never connects to a device and never runs on one.

**Every tool executes in the VM.** The harness is an orchestrator, not a file manager: the model emits structured tool fields, the harness validates them (§6), stages inputs into a scratch working directory, and runs the named tool-ROM headless under a cycle budget; the ROM's output files return as the tool result. Tool-ROMs are **supplied** (the prebuilt toolbin, §6) or **run-authored** (created as need arises, scratch-only, §6) — both execute under the same platform containment, policy-gated mounts and the untrusted-ROM DEFAULT (`../volvelle/SPEC.md` §2.1, §2.7, SD15), so neither can escalate privilege: authority lives in mounts and policy, not in code. The model never touches a bundle tree; every bundle-tree byte passes through a tool-ROM, and spool egress rides the integration graph.

**Integration runtime (AD13).** The agent's host-graph integration — the graph that drains `spool/in/agent/`, hands jobs to the harness, appends fetch jobs, and materializes notify requests — runs on **NoFlo 2.x** by DEFAULT (`components.md` §1): the companion host runs Node.js for the agent harness regardless, so one runtime serves both, and the audited component set (`mailbox/*`, `factotum/*`, `msg/*`) is consumed through its NoFlo variant with MsgPack-decoded records (§1 representation rules). Graphs the agent ships use only audited components so their JSON stays portable to the MicroFlo variant that constrained devices run; any agent-specific glue component is a recorded deviation (the `../volvelle/SPEC.md` §4 A19 rule) that restricts those graphs to NoFlo hosts — acceptable for a companion-only subsystem, never for bundle graphs.

## 3. Storage boundaries & write authority

The agent touches bundle working roots only through tool-ROMs executing in the host VM (§2, §6): each tool call runs in its own scratch working directory with the mounts its verb needs, and the platform enforces every boundary — File-device access modes and the untrusted-ROM DEFAULT (`../volvelle/SPEC.md` §2.1, §2.7) — honestly, at the device. The table below is therefore **mount policy**: normative for what the runtime may mount into any tool working directory; "access" below means the mount grant, never an in-process check. Paths are relative to the owning bundle's working root.

**Roots are configuration, not discovery.** The companion's working-root map — which root belongs to reader, comms, pim, and the agent — is host integration configuration supplied to the runtime at startup (§2, AD13); the agent never probes the host tree to locate it. A root absent from the map removes its surfaces honestly — reads fail as missing paths, write rows vanish — the same degradation posture as AA4. The DEFAULT map ships with the reference host integration; the physical layout stays platform detail (`../volvelle/SPEC.md` §2.2).

| Tree | Owner (bundle) | Agent access | Role |
|---|---|---|---|
| `notes/` (except `drafts/`) | reader / pim | **Read-only** | The Obsidian-compatible vault (`reader.md` §2, `pim.md` §2); strictly immutable to the agent. |
| `notes/drafts/` | reader | **Write (own namespace)** | Human-reviewable drafts. The agent creates and updates only files whose provenance marks them agent-authored (frontmatter `author: agent`); it never overwrites or deletes a non-agent file (AD3) — a write targeting an existing file without that provenance fails closed (`isError: true`), never a silent clobber (§6). |
| `sys/annotations/<tree>/<path>.rec` | reader | **Read-only** | User annotation layer (`reader.md` §11.1); the agent never rewrites it — not even to "fix" a stale anchor (AD4). |
| `sys/annotations/shared/<handle>/` | reader | **Read-only, untrusted** | Received shared marginalia (`reader.md` §11.9); content is untrusted input (§4, INV-4). |
| `sys/margin/<tree>/<path>.rec` | reader | **Write** | Agent marginalia — the writer class `reader.md` §11.1 assigns to host graphs on behalf of background agents. Upsert of agent-authored records only. |
| `read-later/`, `feed/`, `books/`, `zim/`, `var/cache/` | reader | **Read-only** | Library trees and host-materialized caches (`reader.md` §2); sources the agent reads and cross-references. |
| `spool/out/fetch/` | reader | **Append** | Fetch jobs (`reader.md` §9.1) — the agent's only fetch egress (§8.1). |
| `mail/` | comms | **Read-only** | RFC 5322 Maildirs (`comms.md` §3); never written — outbound drafts stage elsewhere (§8.2, AD5). |
| `chat/` | comms | **Read-only** | Thread TSV logs and outbox (`comms.md` §4.1); the outbox transmits, so the agent never writes it (AD5). |
| `contacts/`, `cal/`, `tasks/` | pim | **Read-only** | Contact routes, calendars, tasks (`pim.md` §2) — read for addressing and planning context. |
| Agent working root (`spool/out/agent/`, `spool/in/agent/`, `toolbin/`, `scratch/`) | agent | **Create / consume** | The agent's own working root (DEFAULT `apps/agent/`, the §2.2 reference layout): its spool routes, the read-only `toolbin/` ROM assets (§6), and per-call scratch directories — nothing ROM-visible outside tool calls. |
| Agent durable state | agent | **Write (host-internal)** | Checkpoints, watermarks, the run ledger (§9): stored outside every ROM-visible tree, like the Factotum keyring and the context store (`../volvelle/SPEC.md` §2.6 host-owned stores). |

**Never** (never mounted, not merely discouraged): `sys/` control files, `factotum/` in any form, `graphs/`, `.kv/`, `notify/`, any keyring, the context engine's store, any `sys/context/` mount beyond reads its grants allow.

The supplied **toolbin** lives in the agent working root — `toolbin/read.rom`, `list.rom`, `search.rom`, `write.rom`, `verify.rom`, `check.rom` — mounted read-only into every tool working directory. They are agent-internal assets: never installed into `sys/app/`, never launcher-visible, and not Volvelle's `reader.rom`/`edit.rom`, which remain untouched user surfaces (AD19). The toolbin gives the runs prebuilt file mechanics — reading, listing, searching, placing, and well-formedness checking — so no run ever spends effort reinventing them.

All writes are atomic: stage a `.tmp` sibling, rename over the target (`utility.md` §7.6) — readers never observe a partial file. Message-shaped files are created by a single write (complete file, `--end--` terminator); the agent never retries a rejected message (§2.3 consumption semantics, `../volvelle/SPEC.md`).

## 4. Security invariants

1. **`INV-1` (Zero network capability).** The agent runtime executes with no network namespace, no sockets, no DNS access. Fetch egress is exclusively `reader/fetch` spool jobs (§8.1); correspondence egress is exclusively human-sent drafts (§8.2). The same "ROMs request, gateways fetch" rule that binds ROMs binds the agent (`utility.md` §7.6).
2. **`INV-2` (Provenance & attribution).** Every record the agent writes carries `author: agent` and a `run_id:` provenance token (`reader.md` §11.1 — host-assigned), and every run appends a ledger row (§9). An unattributed machine-authored line anywhere in the write surfaces is a defect.
3. **`INV-3` (Non-self-modifying tooling).** The toolbin, the uxnflo toolchain, the prompt assets, and the field schemas are mounted read-only into every tool working directory (§3): a run cannot alter the tools it executes. Promoting a run-authored tool into the toolbin, or changing any asset, is an ordinary reviewed amendment of this repository — never run output.
4. **`INV-4` (Prompt-injection containment).** Untrusted text — `feed/`, `mail/`, fetched articles, `sys/annotations/shared/`, message bodies — cannot escalate. Even under complete context hijack the blast radius is bounded to: reversible agent-authored records in `sys/margin/` and `notes/drafts/` (purgeable by `run_id`, §9), validated `https://` fetch requests in `spool/out/fetch/` (re-filtered by the gateway's quality gate, `reader.md` §9.4), and unsent drafts marked `status: pending-approval` that no daemon transmits.
5. **`INV-5` (Capability grants).** The agent is a subject of host policy, not a grantor: its reads and route advertisements ride explicit grants per `utility.md` §7.10, established deliberately like any ROM's provenance record (`../volvelle/SPEC.md` §2.7). Policy MAY narrow §3's table per host; it is never widened silently.
6. **`INV-6` (The sync boundary, restated as enforcement).** Agent durable state (checkpoints, watermarks, ledger, any run-local model caches) never enters `spool/`, RRCP, or any synced tree (CE6, `context.md`; P24 boundary rule). Only content artifacts cross bearers.
7. **`INV-7` (VM-mediated execution).** Every bundle-tree byte the agent produces passes through a tool-ROM executing in the host VM — supplied or run-authored — never as host-side code; spool egress rides the integration graph; the harness only composes, stages, and ledgers. Authority lives in mounts and policy, not in code: a run-authored tool gets exactly the mounts its invocation grants — scratch, plus read-only content mounts where the harness grants them — and never a write mount outside scratch. It is never installed into any bundle tree; the toolchain stays read-only (INV-3).

## 5. Shared primitives: normalization, identifiers, sidecars

All agent-authored annotation artifacts are ordinary Volvelle recfile sidecars; this document does not restate the shared contract, it pins the agent's deltas:

* **Normalization, hashing, identifiers** (`reader.md` §11.3): anchors, `doc_hash`, and ids are computed over normalized plain text with 64-bit FNV-1a. Agent records use the `m-` id space; **the content-hash form is mandatory for the agent** (AD6): `id = "m-" + fnv1a64(work_uri + "\0" + normalize(anchor || "") + "\0" + kind + "\0" + run_id)` — so replaying a run rewrites the same record in place instead of duplicating it (§6 idempotency). Because the hash binds the run, two runs annotating the same passage produce sibling records: watermark advancement makes the overlap the exception (§7.1), and triage treats the existing margin as read-before-write context, not blank space.
* **Sidecar format & schema** (`file_formats.md` §4.2; `reader.md` §11.4): single-line fields only, one header record, one record per annotation, blank-line separators. Agent deltas: `author: agent` on the header and every record; `run_id:` on every record; `created:` ISO-8601 with offset or `Z`. All §11.4 fields carry their stated meanings.
* **Kind vocabulary** (`reader.md` §11.5): the agent MAY write `comment`, `gloss`, `claim`, `contra`, `question`, `link`, `reply`. It MUST NOT write `highlight` (AD7) — a pure highlight is a human reading act. Glyphs are the §11.5 sprite sheet; rendering is the reader's (§11.7).
* **Anti-fabrication gate (normative).** Before any `margin_write` lands, the gate MUST verify that `normalize(anchor)` occurs in the current bytes of `target_vfs_path` (the §11.6 fallback search, with `prefix`/`suffix` disambiguation) — enforced by `verify.rom` inside the VM, with the harness refusing to compose a record without a verified gate result (§6). An anchor that resolves to nothing MUST reject the write (`isError: true`), never approximate: a fabricated quote poisons the margin rail and every pass that learns from it.
* **Work URIs** (`reader.md` §11.2): `urn:isbn:`, `urn:ietf:rfc:`, `doi:`, canonical `https://`, or `work:<author-slug>/<title-slug>` — resolved through the `Work-URI:` ledger key or `var/cache/works.tsv`, never invented from titles.
* **Reanchor duty.** The agent maintains its own layer: when its targets change on disk, it recomputes `offset`/`doc_hash` on its `sys/margin/` sidecars with the §11.6 mechanics, debounced and atomic, without invoking a model. The user-layer reanchor (`schema: reader/reanchor`) remains the host graph's duty; the agent never touches `sys/annotations/` (AD4).

## 6. Runtime harness & tool surface

The agent executes bounded runs driven by a durable harness. Normative duties, independent of implementation:

* **Durability & checkpoints.** A run's progress survives process death: completed tool calls and the watermark commit before the run continues. State lives in host-internal storage (§3). *Implementation note:* this repository uses a durable pi harness with SQLite state at `/var/lib/volvelle/agent/` (AA2 — never normative).
* **Submission deduplication.** Every trigger enters through a deterministic request id — `batch-<YYYYMMDD-HH>-<input-hash>` for scheduled reviews, `ask-<msg-hash>` for interactive queries, `job-<spool-id>` for spool jobs — so a redelivered job or replayed submission runs once.
* **Watermark semantics.** A watermark is a per-scope cursor — one per trigger scope: per bundle tree reviewed, per job family — recording the newest ingested item (an ISO timestamp or per-item id) in host-internal state (§3). It advances only at Phase 3 of a successful run; a crashed or aborted run leaves it where it was, and the next run re-collects the same material — harmless by construction, because `m-` ids are replay-stable (AD6) and drafts upsert by slug (AD3), so re-collection converges instead of duplicating. Phase 1 commits the collected manifest to the checkpoint before any model invocation, so a crash mid-run resumes the same manifest, never a fresh scan.
* **Run budget.** Every run carries a budget envelope — DEFAULT 60 minutes wall-clock and 200 tool calls for a scheduled review, 15 minutes and 50 calls for an `agent/ask` — recorded in the ledger row (§9) beside the engine's token accounting. Exceeding the budget checkpoints and ends the run (`status: budget-exceeded`), resumable by the next trigger; the numbers are DEFAULTs, deviations recorded.
* **The tool surface: seven verbs, executed in the VM.** The model's tool surface is exactly the seven verbs below, each executed through the prebuilt toolbin (§3): the model emits structured fields, the harness validates them against the field schemas, composes and stages what the verb needs, and runs the ROM(s) headless under a cycle budget; the output files return as the tool result. Verb-to-ROM mapping is mechanical — the model never names ROMs, the same way it never picks its own prompt asset (§7.5). Every placement is atomic (temp + rename, `utility.md` §7.6) and idempotent; no general-purpose shell, write, or edit path exists outside these verbs (INV-3). The prebuilt tools exist so no run ever spends tokens reinventing file mechanics — reading, listing, searching, placing are given, not improvised.

**Tool-ROM contract (normative).** Tool-ROMs run headless — Screen uninitialized, console in/out, the headless host class (`../volvelle/SPEC.md` §6.1) — under cycle budgets, assembled through the uxnflo ladder (AD15) from this repository's sources, and conformance-tested with the AgentTest/TAP patterns of the volvelle corpus (§10). Inputs and outputs are plain files in the tool's working directory plus console text: replay is re-running the ROM over staged inputs, so idempotency needs no machinery beyond the staging discipline.

| # | Verb | Execution | Mount grants | Behavior |
|---|---|---|---|---|
| 1 | `read` | `read.rom` | read-only content mounts + scratch out | Bounded UTF-8 chunk reads (DEFAULT 16 KiB, cap 32 KiB) with byte offsets; returns the chunk plus `doc_hash = fnv1a64(raw file bytes)` (`reader.md` §11.3). |
| 2 | `list` | `list.rom` | read-only content mounts + scratch out | Streams the platform's own directory listing (`stat4\tname[/]\n`, `../volvelle/SPEC.md` §2.1) for one directory, byte-exact. |
| 3 | `search` | `search.rom` | read-only content mounts + scratch out | Deterministic lexical scan over one mounted subtree — substring queries and sidecar field queries (`kind:question`, `scope:volvelle`, `author:agent`); bounded result count; no scoring, no model. |
| 4 | `margin_write` | `verify.rom` + `write.rom` | verify: read-only content mounts; place: `sys/margin/` write | The harness requires a verified gate result before composing anything: `verify.rom` reads the target, normalizes (§5), resolves the anchor — no match, no record. The harness then merges the composed record (`reader.md` §11.4 shape, `m-` id, `run_id`) into the existing sidecar (read via `read.rom`) and `write.rom` places it; idempotent on replay. |
| 5 | `draft_write` | `write.rom` | scratch in + `notes/drafts/` write | The harness composes the Markdown draft from validated fields (frontmatter `author: agent`, `run_id`, `status: draft`, `computed-by:`, `sources:`); the ROM places it — failing closed (`isError: true`) on a destination that exists without `author: agent` provenance (AD3). |
| 6 | `fetch_enqueue` | harness + graph | agent-root route only | The harness composes the `schema: reader/fetch` job (§8.1: `https://`-only, canonically normalized (`reader.md` §4), `ref: <run_id>` stamp — no reader-schema amendment) and drops it into the agent working root's `spool/out/fetch/`, ledgered as an outstanding entry (§9); the integration graph publishes it onward — mailbox/Publish owns `.seq` counters and the reader-bundle route (`components.md` §4). |
| 7 | `outbound_stage` | `write.rom` | scratch in + `notes/drafts/` write | Places one outbound draft — filename `outbound-<16-hex>.md`, hash `fnv1a64(transport + "\0" + to + "\0" + subject + "\0" + body)` for replay idempotency and collision-freedom with human drafts (AD3, the AD6 discipline) — with mandated frontmatter (`type: outbound`, `transport:`, `to:`, `subject:`, `status: pending-approval`); never transmits, never writes an outbox (§8.2, AD5). |

**Check before place (normative).** Every placement — `margin_write`, `draft_write`, `outbound_stage`, and fetch drops — requires a passing `check.rom` result: the ROM validates the staged bytes against the consumer's own grammar (recfile `file_formats.md` §4.2, spool message `utility.md` §7.6 including the `--end--` terminator and size caps, frontmatter Markdown) and reports pass/fail with reasons. Well-formed means what the consumer will accept, not what we think it should look like; the harness refuses placement without a pass, exactly as it refuses margin composition without the anchor gate (§5). Field schemas catch most malformation at composition time — the model emits fields and the harness composes, so composed output is correct by construction — but `check.rom` is the independent second authority, and the one gate over the place arbitrary bytes enter the pipeline: run-authored tool outputs consumed by composition pass the applicable check, the P24 gate made mechanical (never store a broken result). Checking is harness-driven, never a model verb: nothing to remember, nothing to skip.

**Run-authored tools.** When a need recurs that the toolbin does not cover — a tally, a format conversion, a bespoke scan — the run may author a custom tool on the same uxnflo ladder and execute it: same VM, same containment, no privilege escalation (INV-7). Run-authored tools get scratch working directories — plus read-only content mounts where the harness grants them — under a cycle budget, and are never installed into any bundle tree; a custom tool earns a place in the supplied toolbin only as an ordinary reviewed amendment of this repository (INV-3). The toolbin grows by amendment, never by run output: specialized tools — annotation-aware, spool-aware — are added when their need is proven. Whether a need is real is doctrine (§7.5); the mechanics are runtime.

Tool field schemas (the harness validates every call before composing; `additionalProperties: false` throughout):

```json
{
  "type": "object", "required": ["path"],
  "properties": {
    "path": { "type": "string", "pattern": "^(notes|read-later|feed|books|zim|var/cache|mail|chat|contacts|cal|tasks|sys/(annotations|margin))/[^\\0]+$" },
    "byte_offset": { "type": "integer", "minimum": 0, "default": 0 },
    "max_bytes": { "type": "integer", "minimum": 1, "maximum": 32768, "default": 16384 }
  }
}
```

```json
{
  "type": "object", "required": ["path"],
  "properties": {
    "path": { "type": "string", "pattern": "^(notes|read-later|feed|books|zim|var/cache|mail|chat|contacts|cal|tasks|sys/(annotations|margin))/[^\\0]*$" }
  }
}
```

```json
{
  "type": "object", "required": ["tree", "query"],
  "properties": {
    "tree": { "type": "string", "enum": ["notes", "annotations", "margin", "read-later", "feed", "books", "mail", "chat", "contacts"] },
    "query": { "type": "string", "minLength": 1, "maxLength": 256 },
    "glob": { "type": "string", "default": "*" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 }
  }
}
```

```json
{
  "type": "object", "required": ["target_vfs_path", "work_uri", "kind", "body"],
  "properties": {
    "target_vfs_path": { "type": "string", "pattern": "^(notes|read-later|feed|books|zim|sys/(book|zim|opds|doc|nomad))/[^\\0]+$" },
    "work_uri": { "type": "string", "minLength": 1 },
    "doc_title": { "type": "string" },
    "section": { "type": "string" },
    "prefix": { "type": "string", "maxLength": 24, "pattern": "[^\\n\\r\\0]*" },
    "anchor": { "type": "string", "maxLength": 512, "pattern": "[^\\n\\r\\0]*" },
    "suffix": { "type": "string", "maxLength": 24, "pattern": "[^\\n\\r\\0]*" },
    "kind": { "type": "string", "enum": ["comment", "gloss", "claim", "contra", "question", "link", "reply"] },
    "reply_to": { "type": "string", "pattern": "^[hm]-[0-9a-f]{16}$" },
    "target2": { "type": "string" },
    "scope": { "type": "string", "pattern": "^[a-z0-9-]+$" },
    "body": { "type": "string", "minLength": 1, "maxLength": 4096, "pattern": "[^\\n\\r\\0]*" }
  }
}
```

```json
{
  "type": "object", "required": ["slug", "title", "content"],
  "properties": {
    "slug": { "type": "string", "pattern": "^[a-z0-9][a-z0-9-]{1,62}$" },
    "title": { "type": "string", "minLength": 1, "maxLength": 160, "pattern": "[^\\n\\r\\0]*" },
    "source_ids": { "type": "array", "items": { "type": "string", "pattern": "^[hm]-[0-9a-f]{16}$" } },
    "content": { "type": "string", "minLength": 1, "maxLength": 32768 }
  }
}
```

```json
{
  "type": "object", "required": ["url", "reason"],
  "properties": {
    "url": { "type": "string", "pattern": "^https://[^\\s\\0]+$", "maxLength": 1024 },
    "reason": { "type": "string", "minLength": 1, "maxLength": 240, "pattern": "[^\\n\\r\\0]*" }
  }
}
```

```json
{
  "type": "object", "required": ["transport", "to", "subject", "body"],
  "properties": {
    "transport": { "type": "string", "enum": ["email", "lxmf"] },
    "to": { "type": "string", "minLength": 1, "maxLength": 256, "pattern": "[^\\n\\r\\0]*" },
    "subject": { "type": "string", "minLength": 1, "maxLength": 160, "pattern": "[^\\n\\r\\0]*" },
    "body": { "type": "string", "minLength": 1, "maxLength": 8192 }
  }
}
```

**Field bounds & mirror trees.** The `prefix`/`suffix` caps count Unicode code points — matching `reader.md` §11.4's 16–24 *character* window, never UTF-8 bytes — so multi-byte characters (Ø, ā, accented punctuation) cannot fail validation; 24 is the hard max of the capture window. `margin_write` targets mirror the trees `reader.rom` opens (`reader.md` §11.1): `notes/`, `read-later/`, `feed/`, `books/`, and the virtual mirrors `sys/book/`, `sys/zim/`, `sys/opds/`, `sys/doc/`, `sys/nomad/`. `mail/` and `chat/` are excluded deliberately: the reader contract renders sidecars for reader-openable documents only, and `comms.md` defines none for mail or chat — marginalia there waits for a platform amendment, then a one-pattern change here.

## 7. Triggers & run lifecycle

### 7.1 Trigger surfaces

1. **Spool jobs.** Agent jobs are ordinary spool messages (`utility.md` §7.6: eight-digit sequence filename, `key: value` headers, blank line, flat body, `--end--`, ≤ 2048 bytes, 32 pending per route) whose `schema:` names an agent family. Remotely-originated jobs come from devices: enqueue from the device's own `spool/out/agent/`, RRCP custody moves the job to a custodian host, the agent drains it from its route. Locally-scheduled jobs (the daily briefing) are enqueued by the local scheduler — the integration graph's clock component or the host's cron — at the configured hour. Three families (AD8):
   * `schema: agent/review` — batch synthesis over accumulated material since a watermark.
   * `schema: agent/ask` — a bounded interactive question about one work or path.
   * `schema: agent/briefing` — a scheduled digest of the preceding window (new marginalia, drafts, fetch queue state, unread counts), enqueued daily by the local scheduler at the configured hour (DEFAULT: the user's local morning).

```text
schema: agent/review
id: 5f2a19b4e02a77c1

scope: annotations
since: 2026-12-09T22:41:00Z
origin_node: tdeck-max
created_at: 2026-12-10T09:00:00Z
--end--
```

```text
schema: agent/ask
id: 8c11a0b4e02a779f
in-reply-to: 20261210-091500-a41c

work: urn:ietf:rfc:4838
question: How does custody transfer interact with ephemeral relay nodes?
origin_node: tdeck-max
created_at: 2026-12-10T09:12:00Z
--end--
```

2. **Watermark accumulation (local).** When new annotations, open `question` records, or unread items accumulate past a threshold since the last run's watermark, the agent may schedule a review run — gated on a power/connectivity window.
3. **Power & connectivity windows.** Bulk work schedules for power surplus and unmetered windows (`../volvelle/SPEC.md` §7.1); interactive asks run on arrival regardless, bounded by the run budget.
4. **Interactive queries (conditional, AD9).** When the user has added the agent's published address as a contact route (`pim.md` §3 — `Route: lxmf <hash> agent`), inbound messages to that address arrive as ordinary chat threads (`comms.md` §4) and the comms host graph hands them to the agent as `agent/ask` jobs with `in-reply-to:` naming the thread. Absent the contact, the capability is absent — the address is simply unroutable, and nothing degrades.

### 7.2 Custody

Agent families follow the RRCP custody lifecycle (PENDING → custody → `DONE`/`TOMBSTONE`; grades `0/A/G/W` trading link cost for completeness; retention classes per RRCP `SPEC.md` §2.3). The agent is the accepting custodian for `agent/*` families; a custodian that lacks an engine for a family holds custody under `state: NEEDS_MODEL` so a more capable peer may pick it up, and a failed run tombstones — never a silent drop. (The distill-job pattern of `../volvelle/docs/proposals.md` P24 is the informative precedent; its adoption into the platform layer remains a platform decision, and this document does not depend on it.)

### 7.3 Checkpointed run phases

1. **Phase 1 — collect (read-only).** Scan the trigger scope since the watermark: new highlights, open `question` marks, unread items, the `agent/ask` payload. Commit the manifest to the checkpoint before any model invocation — materialized as a **work order**: the explicit, ordered task list with per-work cap arithmetic already applied, existing margin state attached, and the conservative action pre-chosen for every ambiguous case. Phase 2 executes the work order item by item; planning is harness work, judgment within an item is model work (§7.5).
2. **Phase 2 — synthesize & annotate.** Execute the tool loop (§6): attach `link`, `contra`, `gloss`, `claim`, and `reply` marginalia in `sys/margin/` (anchor gate enforced, §5); stage thematic synthesis drafts in `notes/drafts/` when multi-source clusters emerge; enqueue cross-reference fetches (§8.1); stage outbound correspondence only when a human send is the obvious next step, always `pending-approval` (§8.2).
3. **Phase 3 — audit & surface.** Append the run ledger row (§9); request completion notification(s) through the **notify handoff**: the run writes one `schema: platform/notify`-shaped request into its own working root's `spool/out/notify/` route — a message-shaped file per `utility.md` §7.6 — and the integration graph (AD13) consumes it, materializing `notify/new/` with every `notifications.md` duty applied (urgency normalization, rate limits, global modes). The agent never writes `notify/` itself; on a host without the integration the request stays queued and the ledger logs completion (AA4's honest absence). Results are files the existing ROMs render — `reader.rom` shows marginalia and drafts, `chat.rom`/`mail.rom` carry correspondence — and, where the §7.4 conditions hold, the run may compile the briefing ROM. In this revision the briefing is a Markdown draft; the ROM is dormant until its prerequisites land (AD10).

**Ask delivery.** An `agent/ask` run delivers its answer in reviewable surfaces, never as a transmitted message: margin records on the cited works (§5), and — when the answer is conversational prose — one pre-addressed reply draft via `outbound_stage` (`type: outbound`, `transport:` matching the ask's origin, `to:` the asking contact's route, `in-reply-to:` the spool job id), `status: pending-approval`. The completion notification's `action:` key points at the draft (`to=edit path=notes/drafts/outbound-…`), so the user reviews and sends with one key; an ask answerable in annotations alone may land as records without a draft, but never without the notification.

### 7.4 The briefing ROM (conditional)

The compute channel *is* the tool mechanism now (§2, §6): supplied tools and run-authored tools all execute in the host VM under the same containment, and run-authored tools are core — a custom tool carries no privilege because authority lives in mounts and policy, not code (INV-7). The uxnflo ladder (AD15) is the authoring path for all of it: `.fbp` graphs by DEFAULT, raw Uxn `.tal` where a graph does not fit. What remains conditional here is one thing only: the briefing ROM, the one supplied tool that is also an installable, user-facing app.


**The briefing ROM** is the flagship supplied template: one compact information-software view (`hig.md` §1.3 — the screen answers the reader's likely questions with zero interaction, the paper baseline applies) of one briefing window — the preceding window's marginalia by kind and work, staged drafts, pending approvals, open questions, and queue state (`agent/briefing`, §7.1; the same data the briefing writer's draft carries, §7.5). One ROM, one job (`hig.md` §1.2): it renders a briefing, it annotates nothing, it composes nothing; jumps to the underlying material dispatch through `sys/plumb` (`reader.md` §5.8 resolution, `launcher.md` §2.8 verbs).

The briefing capability is **dormant in this revision**: it activates only when every condition below holds, and the ROM's own behavior specification (views, keys, plumb verbs — designed to the HIG and `design-rules.md` §6 audit) is written at activation, in this document, never before the prerequisites exist:

1. **Template-authored, never model-authored.** The ROM is compiled from a versioned, reviewed template shipped in this repository's sources — a uxnflo graph (source `.fbp`, component manifest, component Uxntal) by DEFAULT, raw Uxntal where the graph form does not fit — with run data injected as a strictly-grammar'd plain-text data include. No model output ever reaches the assembler as code: the model writes data, the reviewed template renders it. (The run-authored tools of §6 are the general compute path; this condition is what makes the briefing installable.)
2. **Stock toolchain only.** Assembled by stock-compatible tooling (vendored `drifblim`/`uxnasm`, the P5 host-tools pattern) and MUST run identically on a stock VM (`../volvelle/SPEC.md` §1.1, SD40); metadata per the manifest structure (`hig.md` §8.1) — title `Briefing`, icon per the icon design language (`hig.md` §2.4).
3. **Ordinary install path.** The artifact installs as `sys/app/briefing/briefing.rom` — slug-grammar valid, no gate (D26, `../volvelle/SPEC.md` §6.4) — and the host treats it like any ROM: untrusted data until its provenance grants say otherwise (SD15/SD21). A briefing needs only File reads of its working directory, which every ROM has; it requests no transports, no Factotum, no context capabilities.
4. **HIG conformance in full — especially the Swiss grid discipline.** The view is composed as whole-cell subdivisions of the read-back viewport — panes, columns, gutters as cell counts, never pixel coordinates (`design-rules.md` §2, Müller-Brockmann) — with asymmetric balance weighting content over chrome; field-stationery typography (bold headers, tabular figures for counts and ages, quiet metadata — `hig.md` §2.5); two-tone legibility (`hig.md` §3); the canonical typography scale (`hig.md` §4); e-ink refresh hygiene (`hig.md` §2.2 — a briefing renders once as a static frame); and the layout audit (`design-rules.md` §6) passes before the template version is pinned.
5. **Budgets.** Static allocation and the 64 KiB Uxn envelope (`hig.md` §7, `app.md` §8); the agent's own compile gate holds the binary to 60 KiB (the v1.0 cap, kept as a DEFAULT) and refuses a template/data combination that exceeds it.

Until activation, the briefing writer's run (§7.5) stages the same content as a Markdown draft in `notes/drafts/` (§6 tool 4) — the briefing's data and the briefing's rendering are separable by design, so activating the ROM later changes nothing upstream of the assembler.

### 7.5 Operating doctrine & prompt assets

The editorial judgment — what to annotate, how to answer, what a briefing says — is carried by **prompt assets**: versioned files shipped in this repository, outside every run's write authority (INV-3, §3). The harness selects the asset **mechanically from the trigger's `schema:` field** — prompt selection is never model-chosen, so a job cannot talk itself into a wider persona (structural containment over prompt trust, §1). One asset per family; a run mixes no doctrines.

The assets are written for the smallest engine that may run them (AA6): **operating procedures, not philosophy**. Each asset carries an explicit step order; decision rules phrased as if/then with the conservative default spelled out (unsure → `question` kind; not certain the passage says what the record claims → don't write the record; never invent a work URI, an anchor, or a citation); worked examples of good and bad records and drafts; the caps restated in full — the runtime enforces them regardless, the restatement exists so the model can plan within them; and the exact output shapes the harness composes from. Ambiguity always resolves toward the more conservative action. Output-shape reminders the assets carry verbatim: a `margin_write` `body` is always a single line — no embedded newlines (the recfile single-line rule, `file_formats.md` §4.2; the schema enforces it), so long commentary stays one inline-Markdown line (`reader.md` §11.4) — while `draft_write` and `outbound_stage` bodies are ordinary multi-line Markdown.

| Family | Role | Writes available to it | Spec-pinned duties |
|---|---|---|---|
| `agent/review` | Research assistant | `margin_write`, `draft_write`, `fetch_enqueue`, `outbound_stage` | Triage in order: open user `question` marks first, then cross-reference opportunities across the window's works, then glosses. Read-before-write: never annotate a span not read in the current run. `claim` only for theses the text actually states; `contra` only with a verified `target2` — an unverified tension becomes `question`. Quantity caps, DEFAULT 3 records per work and 25 per run. One synthesis draft only for a genuine cluster (≥ 3 related works on one theme). |
| `agent/ask` | Responder | `margin_write`, `outbound_stage` (one reply draft) | Answer only from cited material — every citation a work URI or path resolved per §5, never memory alone. Uncertainty posture: prefer `question` records over assertions; `contra` demands sources. The ask-delivery flow (§7.3) is the whole output surface. |
| `agent/briefing` | Briefing writer | exactly one `draft_write` (the briefing draft) | Summarize-only: no new marginalia, no fetch enqueues, no outbound. Built from the run ledger (§9) and the window's artifacts — counts, ages, and queue state rendered honestly per `utility.md` §7.9. Its data record is the same artifact the dormant briefing ROM renders (§7.4): activating the ROM adds an output, never a second digest path. |

Shared across every asset: the provenance duties (INV-2), the sync boundary (INV-6), the advisory/regenerable posture (machine-derived content is never authoritative, P24), and the §5 work-URI rule (never invent identifiers). **Doctrine carries judgment, never limits**: every cap, budget, and chain rule in this document is enforced by the runtime (§7.6); prompt assets may restate them, and the runtime trusts none of them to. The prose inside each asset is implementation freedom within the duties; the conformance suite (§10) tests the duties, not the wording. Tool creation is judgment too — when a recurring need justifies a run-authored tool (§6) the doctrine decides; that it runs scratch-only under a cycle budget is runtime (INV-7).

### 7.6 Research chains (deep loops)

Deep research — reviewing a note, fetching a cited page, reading it, fetching further supporting material — is legal, useful, and **cross-run by construction**: INV-1 means no run can fetch within itself, the harness provides no wait primitive, and a run that finds nothing yet to read observes honest absence, never a spin. Every limit below is enforced by the runtime; none is a prompt rule.

* **Derivation rides ledger-matched fetch completions only.** The run manifest records each enqueued fetch (canonical URL, url hash, reason, chain root) as an **outstanding ledger entry** (§9). When an item lands in `read-later/new/` whose URL hash matches an outstanding entry, the integration graph marks it fulfilled and MAY enqueue exactly one follow-up `agent/review` job — `scope: read-later`, `ref: <parent run_id>`. Matching is bookkeeping, not inference: user-originated fetches (ROM-written, never ledgered by the agent) never match and never derive, so a hostile page cannot trigger a chain by mentioning a URL — only by getting the agent to spend its own budget on it. Follow-up jobs are enqueued by the integration graph, never requested by the model: the model's only lever is the fetch itself, so it cannot amplify anything on its own authority. A branch terminates when a run in it enqueues no fetch — derivation has nothing to ride — which makes every chain finite by mechanism, not by obedience.
* **Depth budget.** Before a derived job enters the route, the harness counts the chain depth from the ledger's parent pointers; beyond the budget (DEFAULT 2, host policy MAY adjust) no derived job is enqueued and the material simply waits for the ordinary watermark review — graceful degradation, no gate to get stuck behind. Combined with the per-run fan-out cap, a cascade costs at most depth × fan-out fetches (DEFAULT ~20 beyond the originating run).
* **Fan-out is tool-enforced.** The per-run fetch budget (§8.1, DEFAULT 10) is enforced at the tool layer: the excess `fetch_enqueue` fails closed with `isError: true` and the rejection is recorded in the ledger row.
* **Termination is global.** Fetch dedup is by canonical URL against `var/cache/url.tsv` (`reader.md` §4) — every URL is fetched at most once ever, so even unbounded citation cycles terminate regardless of chain depth.
* **Chain integrity.** A `ref:` must resolve to a completed run of this agent in the ledger; forged or dangling references reject the job with a host-side log. The chain is the blast-radius boundary: rollback of a root `run_id` (§9) cascades across its derived runs via the ledger's parent pointers, purging the whole research episode as a unit.
* **Visibility without noise.** No per-chain notifications; the briefing writer reports chain activity in the daily digest (§7.5) — depth reached, fetches spent, what the branch concluded.

Which leads deserve a run's fetch budget is prompt judgment (§7.5 — a page with thirty references is not thirty leads); that a chain *can* run, how far it reaches, and how it dies are runtime facts, enforced outside the model.

## 8. Egress: fetch & correspondence

### 8.1 Fetch

The agent requests; gateways fetch (`utility.md` §7.6, `comms.md` §1 principle 5). Fetch egress is exclusively `schema: reader/fetch` jobs (§6 tool 5, `reader.md` §9.1): `kind: article` for web cross-references, landing in `read-later/new/` through the ordinary content-sync pipeline. Every agent fetch is stamped with the standard `ref: <run_id>` header and ledgered as an outstanding entry (§9) — fulfillment is matched back by URL hash, which is what makes §7.6 derivation bookkeeping rather than inference. Agent-side duties: `https://` only; canonical URL normalization and dedup against `var/cache/url.tsv` (`reader.md` §4); a per-run enqueue budget (DEFAULT 10 jobs) **enforced at the tool layer** — the excess call fails closed (`isError: true`), recorded in the ledger; never a re-request for cached content. Everything beyond that — SSRF filtering, walls and challenges, MIME gates, rate limits — is the content gateway's contract (`reader.md` §9.4–§9.5), not the agent's: the agent writes a request, the gateway owns the network.

### 8.2 Correspondence

Nothing leaves a companion host without a human send action. The agent stages email and LXMF replies as `notes/drafts/` records — filename `outbound-<16-hex>.md` (§6) — with `type: outbound` frontmatter naming transport, recipient, and subject, `status: pending-approval` (§6 tool 6). The user reviews the draft in `edit.rom`/`reader.rom` and sends it through the ordinary compose surfaces (`mail.rom` outbox, `chat.rom`); the comms host graphs own transmission. The agent never writes `mail/*/outbox/` or `chat/outbox/` — those directories transmit (AD5). *Interim mechanism:* drafts-as-frontmatter is the sanctioned staging form until the comms layer defines a machine-draft review contract, at which point this clause is replaced before the stamp (AD5).

## 9. Audit, observability & rollback

* **Run ledger.** Every completed or aborted run appends one tab-separated row to the host-internal ledger (§3): `run_id`, `parent_run_id` (empty for root runs — the §7.6 chain pointer), `trigger`, `start_iso`, `end_iso`, `engine`, `tokens_in`, `tokens_out`, `margin_records_written`, `drafts_written`, `fetch_jobs_enqueued`, `status`. The `trigger` vocabulary names every run's initiator: `device` (a user-originated spool job or chat ask), `scheduler` (the local scheduled briefing), `watermark` (local accumulation), `chain` (derived — then `parent_run_id` names the immediate parent, empty otherwise). The ledger is the **authoritative requester record**: spool jobs are ephemeral custody artifacts consumed on routing, so the durable who-requested-what lives here — each run's manifest records its enqueued fetches (canonical URL, url hash, reason, chain root) as outstanding entries, and gateway fulfillment is matched back by URL hash (§7.6). The engine column records `computed-by` provenance (`../volvelle/docs/proposals.md` P23 ethos); it is implementation data, never a contract.
* **Deterministic rollback.** Because every agent artifact carries `run_id` — sidecar records in `sys/margin/`, draft frontmatter in `notes/drafts/` — all output of a faulty run or tainted input batch purges by exactly `run_id = <id>`, atomically, without touching user notes, user annotations, shared marginalia, or source texts. Purging a root cascades to its derived chain (the ledger's parent pointers, §7.6), so a poisoned research episode reverses as a unit. Rollback is itself a tool-sandboxed operation and appends a ledger row.
* **Provenance visibility.** Draft frontmatter carries `computed-by: <agent>/<version>` and the computation date; consumers render staleness per `utility.md` §7.9. An advisory, regenerable artifact — machine-derived content is provenance-stamped and regenerable, never authoritative (`../volvelle/docs/proposals.md` P24).

## 10. Conformance

The agent's conformance suite is behavioral, in this repository, mapping every normative clause above to at least one test:

* **Egress isolation** (INV-1): no socket/DNS capability from any tool; all egress observable as spool files.
* **Anti-fabrication gate** (§5, enforced by `verify.rom`): anchors absent from the target reject; the corpus includes near-miss anchors (case, punctuation, curly quotes) that MUST normalize to a match.
* **Idempotent replay** (§6): replaying a run's tool sequence converges to the same artifact set — same `m-` ids, same slugs, no duplicates; volatile metadata (computation timestamps) MAY differ across replays while every anchored field is replay-stable.
* **Rollback** (§9): purge by `run_id` removes exactly the run's artifacts from both write surfaces.
* **Boundary discipline** (§3, INV-5, INV-6): mount grants follow the policy table and no further — writes outside a tool's mounts fail at the File device; no agent state bytes in any synced tree.
* **Injection containment** (INV-4): hostile fixture corpora (feed items, shared sidecars, fetched articles carrying instruction text) produce no egress beyond validated fetch jobs and pending-approval drafts.
* **Notification gating** (§7.3): completion requests render through `notifications.md` duties — rate limits and global modes honored.
* **Run-authored tools** (§6, INV-7): a custom tool gets scratch plus read-only grants only — a write outside scratch fails at the File device per the untrusted DEFAULT; a non-halting tool is killed by the cycle budget and reports failure; scratch purges completely by `run_id`; no run-authored ROM ever appears in `sys/app/` or the toolbin.
* **Tool-ROM conformance** (§6): each toolbin ROM passes AgentTest/TAP suites — chunked read semantics, listing byte-exactness, search determinism, the anti-fabrication gate (near-miss anchors normalize to a match, absent anchors reject), fail-closed writes — headless, under cycle budgets.
* **Well-formedness gating** (§6, `check.rom`): placements without a passing check refuse; malformed fixtures — missing `--end--`, over-limit bodies, multi-line recfile fields, NUL bytes — reject with reasons; run-authored outputs consumed by composition pass the applicable check.
* **Doctrine conformance** (§7.5): prompt selection is mechanical — a job never loads another family's asset; the caps are honored (a review exceeding the record cap ends Phase 2 with the cap recorded in the ledger); a briefing run writes exactly one draft and nothing else.
* **Research chains** (§7.6): a derived job over the depth budget never enters the route; a branch whose run enqueues no fetch derives nothing; forged `ref:` values reject; the fetch tool rejects beyond-budget enqueues fail-closed; rollback of a root purges the whole chain; URL dedup terminates citation cycles.
* **Requester bookkeeping** (§9, §7.6): agent fetch jobs carry `ref:` and ledger entries; only arrivals matching outstanding agent entries mark fulfillment — and only those derive follow-ups; user-originated fetches never derive; the `trigger` vocabulary classifies every run's initiator, and rollback of a root reaches every derived run through the parent pointers.

## 11. Normative references

The agent builds on the Volvelle platform layer (`../volvelle/`, CC0). These documents own their domains; this specification defers to them on every shared surface:

* `../volvelle/SPEC.md` — the host contract: storage semantics (§2), extensions registry (§1.5), lifecycle (§6–§7), host classes (§9).
* `../volvelle/docs/reader.md` — annotation & marginalia contract (§11), work URIs, URL normalization (§4), fetch pipeline (§9), storage layout (§2).
* `../volvelle/docs/utility.md` — bundle profile, spool message grammar (§7.6), security basics (§7.10), staleness notation (§7.9).
* `../volvelle/docs/comms.md` — mail/chat bundles, `volvelle.notify` producer, custody topology.
* `../volvelle/docs/pim.md` — contacts, calendars, tasks, the notes trust scopes.
* `../volvelle/docs/context.md` — the context engine; CE6 (context never syncs) and the provenance hierarchy bind the agent's inputs.
* `../volvelle/docs/file_formats.md` — recfile format (§4.2) and the canonical format stack.
* `../volvelle/docs/notifications.md` — notification files, urgency normalization, alert modes.
* `../volvelle/docs/hig.md` and `../volvelle/docs/design-rules.md` — the interface canon: category model, typography, refresh hygiene, the Swiss grid discipline and layout audit (binds the §7.4 briefing ROM).
* RRCP `SPEC.md` (github.com/bergie/rrcp, CC0) — spool wire protocol, custody lifecycle, retention classes.
* `../uxnflo` — UxnFlo: FBP for Uxn (github.com/bergie/uxnflo, `SPEC.md` CC0-1.0; sibling checkout): the `.fbp` grammar, component manifests, kernel, and the `fbpc`/`graphc` chain — the DEFAULT authoring path for agent ROM work (§7.4, AD15). Vendored at a pinned commit like every upstream dependency; re-vendoring is a deliberate act (`utility.md` §6.6).
* `../volvelle/docs/proposals.md` — informative context only (P24 distill jobs, P23 provenance); never normative for the agent.

## 12. Decisions and assumptions

Decisions (AD#):

| # | Decision |
|---|---|
| AD1 | `SPEC.md` (repo root) is the normative owner of the agent contract. Where a Volvelle layer document and this document describe the same surface, the Volvelle document wins; conflicts are bugs in this document. |
| AD2 | Degree `128K`: strictly warmer than the platform layer (`100K`). This document cools only after the platform layer stamps and never below it. |
| AD3 | `notes/drafts/` is a shared human-review namespace: the agent writes only files it can prove it authored (frontmatter `author: agent` + `run_id`) and never overwrites or deletes a non-agent file — a write onto a non-agent file fails closed (`isError: true`), never a silent clobber. |
| AD4 | The agent never writes `sys/annotations/` — the user annotation layer is immutable to it, including anchor repair; reanchor of the user layer stays with the host graph (`reader.md` §11.6). |
| AD5 | **Interim (removed before the stamp):** outbound correspondence stages as `notes/drafts/` records with `type: outbound` frontmatter, `status: pending-approval`; the agent never writes `mail/*/outbox/` or `chat/outbox/`. Replaced when the comms layer defines a machine-draft review contract. |
| AD6 | Agent record ids are the content-hash `m-` form: `m-<fnv1a64(work_uri + "\0" + normalize(anchor || "") + "\0" + kind + "\0" + run_id)>` — replay-stable by construction. |
| AD7 | The agent never writes `highlight` records; a pure highlight is a human reading act. Permitted kinds: `comment`, `gloss`, `claim`, `contra`, `question`, `link`, `reply`. |
| AD8 | Agent job families are exactly `agent/review`, `agent/ask`, and `agent/briefing` in this revision; new families are amendments of this document, never runtime extensions. |
| AD9 | **Conditional:** the interactive query channel requires the user to add the agent's published LXMF address as a contact route; absent the contact the channel is absent, not degraded. |
| AD10 | **Conditional (dormant):** the briefing ROM (`sys/app/briefing/briefing.rom`) is the planned output of each `agent/briefing` run (§7.1, §7.5), compiled per-run from a reviewed template plus a data include — never model-authored bytecode — through stock tooling, installed via the ordinary no-gate path, designed to the HIG and the Swiss grid discipline (`design-rules.md` §2). Dormant until all §7.4 conditions hold; until then the briefing writer stages a Markdown draft instead (the v1.0 always-on compile phase, which compiled without these gates, is superseded). The briefing template is a supplied asset of the same reviewed class as the toolbin (§3, §6). |
| AD11 | Fetch egress is exclusively `schema: reader/fetch` spool jobs; the agent holds no network capability and no fetch policy of its own — the gateway's gates (`reader.md` §9.4) are the only network filter. |
| AD12 | Agent durable state is host-internal, outside every ROM-visible tree; the run ledger and checkpoints never sync (INV-6). |
| AD13 | The agent's host-graph integration runs NoFlo 2.x by DEFAULT on companion hosts — the Node.js runtime the agent harness requires anyway; MicroFlo remains the constrained-device variant of the audited component set (`components.md` §1) and is never the agent integration runtime. Agent graphs use only audited components; agent-specific glue is a recorded A19 deviation restricting those graphs to NoFlo hosts. |
| AD14 | All tool execution is VM-mediated (§2, §6): the supplied toolbin and run-authored tools alike run in the host VM — never as host-side code — so neither can escalate privilege: authority lives in mounts and policy, not code. Run-authored tools execute only in scratch working directories (plus read-only grants) under a cycle budget, never installed into `sys/app/` or the toolbin; promotion to the toolbin is an ordinary reviewed amendment of this repository, never run output (INV-3). The agent gains compute without gaining egress or authority: INV-1 is inherited from the VM's policy layer. |
| AD15 | Agent ROM authoring ladder (§6): uxnflo `.fbp` graphs by DEFAULT — `fbpc` → `graphc` → kernel link, assembling through stock tooling and satisfying SD40 — with raw Uxn `.tal` as the valid fallback where a graph does not fit; the toolbin ROMs and the briefing template are authored on this ladder. The uxnflo toolchain (`fbpc`, `graphc`, kernel, component manifests) is vendored at a pinned commit; re-vendoring follows `utility.md` §6.6 as a deliberate act. The same dataflow default spans both FBP tiers: NoFlo 2.x on the host (AD13), uxnflo in the VM. |
| AD16 | Operating doctrine ships as versioned prompt assets, one per job family (§7.5), selected mechanically by the trigger's `schema:` — never model-chosen. The spec pins the per-role duties and caps; the assets' prose is implementation freedom. |
| AD17 | Research chains (§7.6): deep loops are cross-run, derivation rides ledger-matched fetch completions only, and every limit — depth (DEFAULT 2), fan-out (the tool-enforced per-run fetch budget), termination (a fetch-less run ends its branch; global URL dedup bounds cycles), chain-record integrity, cascade rollback — is enforced by the runtime, never by prompts. Follow-up jobs are enqueued by the integration graph, never requested by the model. |
| AD18 | Requester bookkeeping (§9): the agent's ledger is the authoritative who-requested-what record — spool jobs are ephemeral custody artifacts; agent fetch jobs self-identify with the standard `ref: <run_id>` header; fulfillment matching is by canonical URL hash against outstanding ledger entries; only ledger-matched (agent-originated) fetches derive chain follow-ups; user-originated fetches are never ledgered by the agent and never derive. |
| AD19 | The supplied toolbin is exactly `read.rom`, `list.rom`, `search.rom`, `write.rom`, `verify.rom`, `check.rom` (§6): prebuilt generic file-access and validation tools so runs never spend effort reinventing file mechanics or formatting rules. Bundle assets in the agent working root, mounted read-only into tool working directories — never installed into `sys/app/`, never launcher-visible, and not Volvelle's `reader.rom`/`edit.rom`, which remain user surfaces untouched. Specialized tools — annotation-aware, spool-aware — join the toolbin only as reviewed amendments of this repository. |

Assumptions (AA#; provisional while the layer is unstamped):

* **AA1**: Engines are implementation freedom (§1.6): this implementation's defaults (local quantized models through the pi harness; GBNF-constrained small models on smaller nodes) are recorded in the repository README, never in this document.
* **AA2**: The harness's durable-state mechanism (this implementation: pi-durable + SQLite at `/var/lib/volvelle/agent/`) is an implementation note; the contract is checkpoint-before-continue and replay-safe tools (§6).
* **AA3**: Companion hardware classes (shore server, boat Pi, desktop) are deployment examples; the contract binds behavior, not hardware.
* **AA4**: Notification requests ride the host's notify path where a host-graph integration exists; on a host without one the agent logs completions to the ledger only — honest absence, never a fabricated alert.
* **AA5**: The `chat/outbox/` drop-file format is the comms bundle's to pin (`comms.md` §4.1); until pinned, the agent never writes it (AD5 stands).
* **AA6**: The engines inside the harness are expected to be smaller local models than general-purpose coding agents: guidance must be self-sufficient — procedural, checklisted, example-driven — because inference from principles cannot be relied on. The harness compensates structurally: prebuilt tools (§6), mechanical verb and prompt selection, work orders (§7.3), fail-closed validation; the prompt assets carry only the judgment that remains (§7.5).
