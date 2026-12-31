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
* **Conditional capabilities.** The interactive query channel (§7.1) and the today ROM (§7.4) require conditions named in §12 (AD9, AD10, AD22–AD25); outside their conditions the capability is absent, and the agent still conforms. Run-authored tools (§6) are core: they ride the same VM mechanism as the supplied toolbin.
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

The agent touches bundle working roots only through tool-ROMs executing in the host VM (§2, §6): each tool call runs in its own scratch working directory with the mounts its verb needs, and the platform enforces every boundary — File-device access modes and the untrusted-ROM DEFAULT (`../volvelle/SPEC.md` §2.1, §2.7) — honestly, at the device. The table below is therefore **mount policy**: normative for what the runtime may mount into any tool working directory; "access" below means the mount grant, never an in-process check. Paths are relative to the owning bundle's working root. It is the **maximal envelope** — nothing outside it is ever mountable; every run receives exactly one of the run profiles below, which only narrow it (AD14, AD21, PR1).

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

**Run profiles (normative).** Trust classes are properties of trees, used by the exposure rule (PR4):

| Class | Meaning | Trees |
|---|---|---|
| `P` | Private owner data | `notes/`, owner `sys/annotations/`, `contacts/`, `cal/`, `tasks/`, `mail/`, `chat/` |
| `U` | Third-party-authored text — may carry injected instructions | `feed/`, `read-later/`, `books/`, `zim/`, `var/cache/`, `sys/annotations/shared/`, `mail/`, `chat/` |
| `M` | Agent marginalia (`sys/margin/`): data, never directives; counts as `U` only for records whose authoring run was exposed (ledger lookup by `run_id`, PR6) | `sys/margin/` |

`mail/` and `chat/` are both `P` and `U`; `notes/` is `P` only, with pasted third-party clippings inside it a recorded residual. Each run receives exactly one profile, selected mechanically (PR1) from the envelope above:

| ID | Selected by | Read mounts (read-only) | Writes | Autonomous fetch |
|---|---|---|---|---|
| `R-own` | `agent/review`, `trigger ≠ chain`, scope `notes`/`annotations` | `notes/`, owner annotations, `sys/margin/`, plus per-work staged mounts for the work order's works | `sys/margin/`, `notes/drafts/` | per E1′ — full only when the work order holds no `U` material (staged works and margin read-back both clean); warmed-domain-scoped otherwise — typically, since margin taint accumulates (PR6) |
| `R-inbound` | `agent/review`, `trigger ≠ chain`, scope `feed`/`read-later`/`shared` | the manifest's items from `feed/`/`read-later/`/`sys/annotations/shared/`, `notes/`, owner annotations, `sys/margin/` | `sys/margin/`, `notes/drafts/` | pinned grammar (§8.1) + warmed domains only — always exposed ∧ private |
| `R-chain` | `agent/review`, `trigger = chain` — determined from the ledger, never the job header | the fulfilled `read-later/` item(s), staged; **no `P` trees** — chain context rides the ledgered `from_doc:`/`reason:`, never the origin document | `sys/margin/` on those works, `notes/drafts/` | full (§8.1 E1′) — holds no private data to leak |
| `A-ask` | `agent/ask`, owner-authenticated, no `scope:` or scope `notes`/`annotations` | the named `work:`, `notes/`, owner annotations, `sys/margin/`, `books/`, `zim/`, cited `read-later/` items | `sys/margin/` on cited works, one `outbound_stage` reply | none — no fetch verb |
| `A-comms` | `agent/ask`, owner-authenticated, `scope:` `mail`/`chat`/`contacts`/`cal`/`tasks` | that one tree, `sys/margin/` | one `outbound_stage` reply | none — no fetch verb |
| `T-today` | `agent/today`, `trigger = scheduler` | `sys/context/space`, `sys/context/posture`, `sys/context/focus`, `sys/context/sky` (honest absence until the platform amends it in), the slot views `sys/context/weather`, `sys/context/tide` (when the synthesizer emits it — the tide relevance gate), `sys/context/space-weather`, `sys/context/hazard` (each replace-class, one snapshot per day, citing its own as-of), `cal/<scope>/index.tsv`, `tasks/<scope>/index.tsv`, `notes/<year> yearly theme.md`, `notes/Start.md` (declared current-projects list, plus those declared project notes read-only — the deeper-seek set), `notes/Routines.md` (rhythm context), `notes/journal/` window, `sys/annotations/` window, `sys/margin/` window, `notes/drafts/` (staged drafts — the user's writing tree, window content only), the today archive (§7.4); host-supplied counters in the work order (ledger, queue state, unread counts) | one `edition_write` (the data include), one `draft_write` (the fallback draft, placed in `notes/briefings/`) | none — no fetch verb |

* **PR1 (mechanical selection).** `(schema, trigger, scope)` maps to exactly one profile (AD16 extended); an unmapped combination tombstones with a ledger reason — never a default profile. Chain runs take their profile from the ledger, never from job headers.
* **PR2 (narrowed surface).** The model's tool list contains only the profile's verbs, and path patterns intersect with the profile's mounts. The mounts remain the authority; schema narrowing is defense in depth (§6, S3) that also keeps small engines from wasting calls.
* **PR3 (authenticated asks).** An `agent/ask` from an identity other than the owner's is dropped — or tombstoned with a host-side log — never downgraded. Owner identity derives from the authenticated transport sender — RRCP custody or the LXMF delivery identity — never from job headers, and per-origin rate limits key on the same identity, so a spoofed `origin_node:` cannot rotate around them. A remote-contact ask profile mounting only shareable trees is a future amendment, not a default.
* **PR4 (the exposure rule, E1′).** Computed in Phase 1 when the manifest commits, before any model invocation, and recorded in the ledger (§9): `exposed` = the manifest contains any `U` path or an `M` record authored by an exposed run; `private` = the mounts include any `P` tree. Outside the pinned fetch grammar (§8.1), a run that is both exposed and private fetches autonomously only within warmed domains (§8.1) and stages novel-domain citations as `link` records; no run holds private owner data, untrusted input, and unscaled autonomous fetch egress simultaneously (INV-4).
* **PR5 (mail never fetches).** `mail/` appears only in `A-comms`, which has no fetch verb: mail-derived URLs — many are state-changing GETs (magic links, confirmations, unsubscribes) — are structurally unreachable by the agent.
* **PR6 (taint survives read-back).** Records authored by an exposed run are `U` when read back (ledger lookup by `run_id`): a poisoned run cannot launder content through `sys/margin/` into a later private run's egress (§7.5 read-back fencing). Taint is per record — keyed by its authoring run — recomputed from the manifest each run, and removable by purging the tainted records (§9 rollback); it never decays — decaying would auto-trust hostile content — and it is never a layer-wide flag: purged taint restores the exposure computation.

**Never** (never mounted, not merely discouraged): `sys/` control files, `factotum/` in any form, `graphs/`, `.kv/`, `notify/`, any keyring, the context engine's store, any `sys/context/` mount beyond reads its grants allow.

The supplied **toolbin** lives in the agent working root — `toolbin/read.rom`, `list.rom`, `search.rom`, `write.rom`, `verify.rom`, `check.rom` — mounted read-only into every tool working directory. They are agent-internal assets: never installed into `sys/app/`, never launcher-visible, and not Volvelle's `reader.rom`/`edit.rom`, which remain untouched user surfaces (AD19). The toolbin gives the runs prebuilt file mechanics — reading, listing, searching, placing, and well-formedness checking — so no run ever spends effort reinventing them.

All writes are atomic: stage a `.tmp` sibling, rename over the target (`utility.md` §7.6) — readers never observe a partial file. Message-shaped files are created by a single write (complete file, `--end--` terminator); the agent never retries a rejected message (§2.3 consumption semantics, `../volvelle/SPEC.md`).

## 4. Security invariants

1. **`INV-1` (Zero network capability).** The agent runtime executes with no network namespace, no sockets, no DNS access. Fetch egress is exclusively `reader/fetch` spool jobs (§8.1); correspondence egress is exclusively human-sent drafts (§8.2). The same "ROMs request, gateways fetch" rule that binds ROMs binds the agent (`utility.md` §7.6). *Scope:* INV-1 binds the tool runtime, every artifact path, and every spool-mediated channel. Where the engine layer calls a hosted model API while docked (AA1), that connection is a separate, user-configured engine channel: the tool runtime still holds nothing, the engine never executes tools, and the ledger's `engine` column discloses which engine saw the run's context (§9) — a hosted engine is an egress sink for prompt content: hosted engines serve only non-private runs — no `P` trees, no margin on `P`-tree works, no `notes/drafts/` read-back (§7.5) — and a deviation is recorded, never silent.
2. **`INV-2` (Provenance & attribution).** Every record the agent writes carries `author: agent` and a `run_id:` provenance token (`reader.md` §11.1 — host-assigned), and every run appends a ledger row (§9). An unattributed machine-authored line anywhere in the write surfaces is a defect.
3. **`INV-3` (Non-self-modifying tooling).** The toolbin, the uxnflo toolchain, the prompt assets, and the field schemas are mounted read-only into every tool working directory (§3): a run cannot alter the tools it executes. Promoting a run-authored tool into the toolbin, or changing any asset, is an ordinary reviewed amendment of this repository — never run output.
4. **`INV-4` (Prompt-injection containment).** Untrusted text — `feed/`, `mail/`, fetched articles, `sys/annotations/shared/`, message bodies, `agent/ask` payloads, and machine-authored records read back in later runs — cannot escalate. Even under complete context hijack the blast radius is bounded to: reversible agent-authored records in `sys/margin/` and `notes/drafts/` (purgeable by `run_id`, §9), grounded and scoped `https://` fetch requests in `spool/out/fetch/` (provenance-gated and domain-scoped per §8.1, re-filtered by the gateway's quality gate, `reader.md` §9.4), and unsent drafts marked `status: pending-approval` that no daemon transmits. And structurally: no run simultaneously holds private owner data, untrusted input, and unscaled autonomous fetch egress (§3 PR4) — the model proposes; the harness and the VM dispose.
5. **`INV-5` (Capability grants).** The agent is a subject of host policy, not a grantor: its reads and route advertisements ride explicit grants per `utility.md` §7.10, established deliberately like any ROM's provenance record (`../volvelle/SPEC.md` §2.7). Policy MAY narrow §3's table per host; it is never widened silently. Run profiles (§3) narrow per run mechanically under the same never-widened rule.
6. **`INV-6` (The sync boundary, restated as enforcement).** Agent durable state (checkpoints, watermarks, ledger, any run-local model caches) never enters `spool/`, RRCP, or any synced tree (CE6, `context.md`; P24 boundary rule). Only content artifacts cross bearers.
7. **`INV-7` (VM-mediated execution).** Every bundle-tree byte the agent produces passes through a tool-ROM executing in the host VM — supplied or run-authored — never as host-side code; spool egress rides the integration graph; the harness only composes, stages, and ledgers. Authority lives in mounts and policy, not in code: a run-authored tool gets exactly the mounts its invocation grants — scratch, plus read-only content mounts where the harness grants them — and never a write mount outside scratch. It is never installed into any bundle tree; the toolchain stays read-only (INV-3).

## 5. Shared primitives: normalization, identifiers, sidecars

All agent-authored annotation artifacts are ordinary Volvelle recfile sidecars; this document does not restate the shared contract, it pins the agent's deltas:

* **Normalization, hashing, identifiers** (`reader.md` §11.3): anchors, `doc_hash`, and ids are computed over normalized plain text with 64-bit FNV-1a. Agent records use the `m-` id space; **the content-hash form is mandatory for the agent** (AD6): `id = "m-" + fnv1a64(work_uri + "\0" + normalize(anchor || "") + "\0" + kind + "\0" + run_id)` — so replaying a run rewrites the same record in place instead of duplicating it (§6 idempotency). Because the hash binds the run, two runs annotating the same passage produce sibling records: watermark advancement makes the overlap the exception (§7.1), and triage treats the existing margin as read-before-write context, not blank space.
* **Sidecar format & schema** (`file_formats.md` §4.2; `reader.md` §11.4): single-line fields only, one header record, one record per annotation, blank-line separators. Agent deltas: `author: agent` on the header and every record; `run_id:` on every record; `created:` ISO-8601 with offset or `Z`. All §11.4 fields carry their stated meanings.
* **Kind vocabulary** (`reader.md` §11.5): the agent MAY write `comment`, `gloss`, `claim`, `contra`, `question`, `link`, `reply`. It MUST NOT write `highlight` (AD7) — a pure highlight is a human reading act. Glyphs are the §11.5 sprite sheet; rendering is the reader's (§11.7).
* **Anti-fabrication gate (normative).** Before any `margin_write` lands, the gate MUST verify that `normalize(anchor)` occurs in the current bytes of `target_vfs_path` (the §11.6 fallback search, with `prefix`/`suffix` disambiguation) — enforced by `verify.rom` inside the VM, with the harness refusing to compose a record without a verified gate result (§6). An anchor that resolves to nothing MUST reject the write (`isError: true`), never approximate: a fabricated quote poisons the margin rail and every pass that learns from it. An anchor, when present, carries a minimum length (DEFAULT 8 normalized characters — a one-character anchor verifies against anything) and MUST resolve uniquely or be disambiguated by `prefix`/`suffix` per §11.6's fallback scoring; an omitted anchor is the §11.8 flyleaf form and verifies trivially (there is no quote to fabricate). The gate proves the quote exists — never that the `body` characterizes it honestly; that residual belongs to doctrine (§7.5) and reversal (§9), never to mechanics.
* **Work URIs** (`reader.md` §11.2): `urn:isbn:`, `urn:ietf:rfc:`, `doi:`, canonical `https://`, or `work:<author-slug>/<title-slug>` — resolved through the `Work-URI:` ledger key or `var/cache/works.tsv`, never invented from titles — and resolution is structural, not doctrine: the harness resolves every `work_uri` and work-shaped `target2` against `var/cache/works.tsv` plus the run's materialized work bindings at composition time, and an unresolvable URI fails closed (`isError: true`).
* **Reanchor duty.** The agent maintains its own layer: when its targets change on disk, it recomputes `offset`/`doc_hash` on its `sys/margin/` sidecars with the §11.6 mechanics, debounced and atomic, without invoking a model. The user-layer reanchor (`schema: reader/reanchor`) remains the host graph's duty; the agent never touches `sys/annotations/` (AD4).

## 6. Runtime harness & tool surface

The agent executes bounded runs driven by a durable harness. Normative duties, independent of implementation:

* **Durability & checkpoints.** A run's progress survives process death: completed tool calls and the watermark commit before the run continues. State lives in host-internal storage (§3). *Implementation note:* this repository uses a durable pi harness with SQLite state at `/var/lib/volvelle/agent/` (AA2 — never normative).
* **Submission deduplication.** Every trigger enters through a deterministic request id — `batch-<YYYYMMDD-HH>-<input-hash>` for scheduled reviews, `ask-<msg-hash>` for interactive queries, `job-<spool-id>` for spool jobs — so a redelivered job or replayed submission runs once.
* **Watermark semantics.** A watermark is a per-scope cursor — one per trigger scope: per bundle tree reviewed, per job family — recording the newest ingested item (an ISO timestamp or per-item id) in host-internal state (§3). It advances only at Phase 3 of a successful run; a crashed or aborted run leaves it where it was, and the next run re-collects the same material — harmless by construction, because `m-` ids are replay-stable (AD6) and drafts upsert by slug (AD3), so re-collection converges instead of duplicating. Phase 1 commits the collected manifest to the checkpoint before any model invocation, so a crash mid-run resumes the same manifest, never a fresh scan.
* **Run budget.** Every run carries a budget envelope — DEFAULT 60 minutes wall-clock and 200 tool calls for a scheduled review, 15 minutes and 50 calls for an `agent/ask` — recorded in the ledger row (§9) beside the engine's token accounting. Exceeding the budget checkpoints and ends the run (`status: budget-exceeded`), resumable by the next trigger; the numbers are DEFAULTs, deviations recorded.
* **The tool surface: eight verbs, executed in the VM.** The model's tool surface is exactly the eight verbs below, each executed through the prebuilt toolbin (§3): the model emits structured fields, the harness validates them against the field schemas, composes and stages what the verb needs, and runs the ROM(s) headless under a cycle budget; the output files return as the tool result. Verb-to-ROM mapping is mechanical — the model never names ROMs, the same way it never picks its own prompt asset (§7.5). Every placement is atomic (temp + rename, `utility.md` §7.6) and idempotent; no general-purpose shell, write, or edit path exists outside these verbs (INV-3). The prebuilt tools exist so no run ever spends tokens reinventing file mechanics — reading, listing, searching, placing are given, not improvised.

**Tool-ROM contract (normative).** Tool-ROMs run headless — Screen uninitialized, console in/out, the headless host class (`../volvelle/SPEC.md` §6.1) — under cycle budgets, assembled through the uxnflo ladder (AD15) from this repository's sources, and conformance-tested with the AgentTest/TAP patterns of the volvelle corpus (§10). Inputs and outputs are plain files in the tool's working directory plus console text: replay is re-running the ROM over staged inputs, so idempotency needs no machinery beyond the staging discipline. The runner is the harness's own sandboxed headless VM (AD20): mount policy and access modes enforced at the device per the platform storage contract, a deterministic cycle budget, and hard resource caps — scratch size, file count, output bytes, expansion allocations — with no transport, network, or real-time datetime devices. Staged trees are harness-materialized plain files only: no symlinks, hardlinks, or special files enter a tool working directory, and content mounts re-verify containment per operation (resolved-path check-and-use, `../volvelle/SPEC.md` §2.1).

| # | Verb | Execution | Mount grants | Behavior |
|---|---|---|---|---|
| 1 | `read` | `read.rom` | read-only content mounts + scratch out | Bounded UTF-8 chunk reads (DEFAULT 16 KiB, cap 32 KiB) with byte offsets; returns the chunk plus `doc_hash = fnv1a64(raw file bytes)` (`reader.md` §11.3). |
| 2 | `list` | `list.rom` | read-only content mounts + scratch out | Streams the platform's own directory listing (`stat4\tname[/]\n`, `../volvelle/SPEC.md` §2.1) for one directory, byte-exact. |
| 3 | `search` | `search.rom` | read-only content mounts + scratch out | Deterministic lexical scan over one mounted subtree — substring queries and sidecar field queries (`kind:question`, `scope:volvelle`, `author:agent`); bounded result count; no scoring, no model. |
| 4 | `margin_write` | `verify.rom` + `write.rom` | verify: read-only content mounts; place: `sys/margin/` write | The harness requires a verified gate result before composing anything: `verify.rom` reads the target, normalizes (§5), resolves the anchor — no match, no record. The harness then merges the composed record (`reader.md` §11.4 shape, `m-` id, `run_id`) into the existing sidecar (read via `read.rom`) and `write.rom` places it; idempotent on replay. |
| 5 | `draft_write` | `write.rom` | scratch in + draft-tree write — `notes/drafts/` by DEFAULT, `notes/briefings/` for the `agent/today` profile (§7.4) | The harness composes the Markdown draft from validated fields (frontmatter `author: agent`, `run_id`, `status: draft`, `computed-by:`, `sources:`); the ROM places it — failing closed (`isError: true`) on a destination that exists without `author: agent` provenance (AD3). |
| 6 | `fetch_enqueue` | harness + graph | agent-root route only | The harness composes the `schema: reader/fetch` job only after the §8.1 gates pass — grounding of the verbatim `url` or `citation` token, pinned-template or warmed-domain scoping, `from_doc:` naming the grounding source (no reader-schema amendment) — and drops it into the agent working root's `spool/out/fetch/`, ledgered as an outstanding entry (§9); the integration graph publishes it onward — mailbox/Publish owns `.seq` counters and the reader-bundle route (`components.md` §4). |
| 7 | `outbound_stage` | `write.rom` | scratch in + `notes/drafts/` write | Places one outbound draft — filename `outbound-<16-hex>.md`, hash `fnv1a64(transport + "\0" + to + "\0" + subject + "\0" + body)` for replay idempotency and collision-freedom with human drafts (AD3, the AD6 discipline) — with mandated frontmatter (`type: outbound`, `transport:`, `to:`, `subject:`, `status: pending-approval`); never transmits, never writes an outbox (§8.2, AD5). |
| 8 | `edition_write` | harness compose + `check.rom` + graph compile | read-only profile mounts; stages the include artifact into the agent working root | The model emits structured edition records (§7.4); the harness validates them against `schemas/edition_write.json`, composes the plain-text data include, gates it through `check.rom`, and stages it for the integration graph's compile-and-install step. `T-today` only; the companion `draft_write` is the always-works fallback (§7.4). |

**Check before place (normative).** Every placement — `margin_write`, `draft_write`, `outbound_stage`, and fetch drops — requires a passing `check.rom` result: the ROM validates the staged bytes against the consumer's own grammar (recfile `file_formats.md` §4.2, spool message `utility.md` §7.6 including the `--end--` terminator and size caps, frontmatter Markdown) and reports pass/fail with reasons. Well-formed means what the consumer will accept, not what we think it should look like; the harness refuses placement without a pass, exactly as it refuses margin composition without the anchor gate (§5). Field schemas catch most malformation at composition time — the model emits fields and the harness composes, so composed output is correct by construction — but `check.rom` is the independent second authority, and the one gate over the place arbitrary bytes enter the pipeline: run-authored tool outputs consumed by composition pass the applicable check, the P24 gate made mechanical (never store a broken result). Checking is harness-driven, never a model verb: nothing to remember, nothing to skip. Two duties extend the gate: **grounded output** — every URL in agent-authored artifacts (`margin_write` bodies, `target2:` cross-references, draft Markdown links) must appear verbatim in the run's grounding pool (§8.1), because the artifact is rendered later by hosts that may resolve remote references, so agent-authored text must never become deferred egress; and the **agent-draft Markdown profile** — `draft_write` bodies carry no raw HTML, no remote-reference images, no `![[…]]` transclusions, and no executable query-language fences (`dataview`, `dataviewjs`, `tasks`, `js`), because `notes/drafts/` lives in an Obsidian-compatible vault whose preview fetches remote images and executes query blocks: well-formed means what the consumer accepts *safely*, not merely parses.

**Run-authored tools.** When a need recurs that the toolbin does not cover — a tally, a format conversion, a bespoke scan — the run may author a custom tool on the same uxnflo ladder and execute it: same VM, same containment, no privilege escalation (INV-7). Run-authored tools get scratch working directories — plus read-only content mounts where the harness grants them — under a cycle budget, and are never installed into any bundle tree; a custom tool earns a place in the supplied toolbin only as an ordinary reviewed amendment of this repository (INV-3). The toolbin grows by amendment, never by run output: specialized tools — annotation-aware, spool-aware — are added when their need is proven. The review profiles carry the verb (§3 PR2); the ask and today profiles do not — their outputs are pinned exactly. Whether a need is real is doctrine (§7.5); the mechanics are runtime.

**Tool field schemas (normative).** The harness validates every call before composing; `additionalProperties: false` throughout. Five rules govern every schema below — the machine-checkable form of §1.1 applied to the harness itself:

* **S1 — Anchored patterns.** JSON Schema patterns are searches, not full matches; every pattern is explicitly `^…$`. A pattern without anchors is a defect, and the conformance suite fails the build on one (§10).
* **S2 — Control characters.** *Single-line* fields reject all C0 controls (including TAB, LF, CR, NUL), DEL, C1 controls (including NEL), U+2028/U+2029, and the bidirectional override/isolate controls. *Multi-line* fields (`draft_write.content`, `outbound_stage.body`) reject the same set except TAB and LF.
* **S3 — Paths.** Path fields reject `.` and `..` segments, empty segments, backslashes, and absolute forms. The mount policy stays the authority (§3); the schema stops the model from even naming escapes.
* **S4 — The composer is the authority.** Recfiles, frontmatter, spool headers, and ledger rows are emitted by real encoders, never string concatenation, and control characters are rejected at composition regardless of validation. Schema validation is the first gate and `check.rom` the second — never the only one.
* **S5 — Grammar-constrained fields.** Fields the model must not choose freely — `work_uri`, URLs, recipients, `target2` — carry their grammars as patterns; the harness adds the stateful checks schemas cannot express (resolution, grounding, §5, §8).

Schemas are JSON Schema draft-07 with `$ref`s into shared definitions (`common.json`); the conformance suite (§10) pins behavior with accept/reject fixtures.

```json
{
  "$id": "common.json",
  "$defs": {
    "line": { "type": "string", "pattern": "^[^\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]*$" },
    "multiline": { "type": "string", "pattern": "^[^\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]*$" },
    "hex_id": { "type": "string", "pattern": "^[hm]-[0-9a-f]{16}$" },
    "https_url": { "type": "string", "maxLength": 512, "pattern": "^https://(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})(?::443)?(?:[/?#][^\\s\\\\\"<>\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]*)?$" },
    "work_uri": { "type": "string", "maxLength": 512, "anyOf": [
      { "pattern": "^urn:isbn:97[89](?:-?[0-9]){10}$" },
      { "pattern": "^urn:ietf:rfc:[0-9]{1,5}$" },
      { "pattern": "^doi:10\\.[0-9]{4,9}/[^\\s?#&%\\\\\"'<>\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]{1,200}$" },
      { "pattern": "^work:[a-z0-9-]{1,64}/[a-z0-9-]{1,96}$" },
      { "$ref": "#/$defs/https_url" }
    ] },
    "vfs_path": { "type": "string", "maxLength": 512, "pattern": "^(?:notes|read-later|feed|books|zim|sys/(?:book|zim|opds|doc|nomad))(?:/(?!\\.\\.?(?:/|$))[^/\\\\\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+)+$" },
    "xref": { "type": "string", "maxLength": 1024, "anyOf": [
      { "$ref": "#/$defs/work_uri" },
      { "$ref": "#/$defs/vfs_path" },
      { "pattern": "^(?:urn:isbn:97[89](?:-?[0-9]){10}|urn:ietf:rfc:[0-9]{1,5}|doi:10\\.[0-9]{4,9}/[^\\s?#&%\\\\\"'<>\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]{1,200}|work:[a-z0-9-]{1,64}/[a-z0-9-]{1,96})(?:#\"[^\"]*\")?$" },
      { "pattern": "^(?:notes|read-later|feed|books|zim|sys/(?:book|zim|opds|doc|nomad))(?:/(?!\\.\\.?(?:/|$))[^/\\\\\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+)+(?:#\"[^\"]*\")?$" }
    ] },
    "citation": { "type": "string", "maxLength": 512, "anyOf": [
      { "pattern": "^urn:isbn:97[89](?:-?[0-9]){10}$" },
      { "pattern": "^urn:ietf:rfc:[0-9]{1,5}$" },
      { "pattern": "^doi:10\\.[0-9]{4,9}/[^\\s?#&%\\\\\"'<>\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]{1,200}$" },
      { "pattern": "^arXiv:[0-9]{4}\\.[0-9]{4,5}(?:v[0-9]{1,3})?$" }
    ] }
  }
}
```

```json
{
  "type": "object", "additionalProperties": false, "required": ["path"],
  "properties": {
    "path": { "type": "string", "pattern": "^(?:notes|read-later|feed|books|zim|var/cache|mail|chat|contacts|cal|tasks|sys/(?:annotations|margin))(?:/(?!\\.\\.?(?:/|$))[^/\\\\\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+)+$" },
    "byte_offset": { "type": "integer", "minimum": 0, "default": 0 },
    "max_bytes": { "type": "integer", "minimum": 1, "maximum": 32768, "default": 16384 }
  }
}
```

```json
{
  "type": "object", "additionalProperties": false, "required": ["path"],
  "properties": {
    "path": { "type": "string", "pattern": "^(?:notes|read-later|feed|books|zim|var/cache|mail|chat|contacts|cal|tasks|sys/(?:annotations|margin))(?:/(?!\\.\\.?(?:/|$))[^/\\\\\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+)*/?$" }
  }
}
```

```json
{
  "type": "object", "additionalProperties": false, "required": ["tree", "query"],
  "properties": {
    "tree": { "type": "string", "enum": ["notes", "annotations", "margin", "read-later", "feed", "books", "mail", "chat", "contacts"] },
    "query": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "minLength": 1, "maxLength": 256 }] },
    "glob": { "type": "string", "default": "*", "pattern": "^(?!/)(?!.*\\.\\.)[A-Za-z0-9._*?\\[\\]/-]{1,128}$" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 }
  }
}
```

```json
{
  "type": "object", "additionalProperties": false, "required": ["target_vfs_path", "work_uri", "kind", "body"],
  "properties": {
    "target_vfs_path": { "type": "string", "pattern": "^(?:notes|read-later|feed|books|zim|sys/(?:book|zim|opds|doc|nomad))(?:/(?!\\.\\.?(?:/|$))[^/\\\\\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+)+$" },
    "work_uri": { "$ref": "common.json#/$defs/work_uri" },
    "doc_title": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 160 }] },
    "section": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 160 }] },
    "prefix": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 24 }] },
    "anchor": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "minLength": 8, "maxLength": 512 }] },
    "suffix": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 24 }] },
    "kind": { "type": "string", "enum": ["comment", "gloss", "claim", "contra", "question", "link", "reply"] },
    "reply_to": { "$ref": "common.json#/$defs/hex_id" },
    "target2": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "$ref": "common.json#/$defs/xref" }] },
    "scope": { "type": "string", "pattern": "^[a-z0-9-]{1,64}$" },
    "body": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "minLength": 1, "maxLength": 4096 }] }
  },
  "allOf": [
    { "if": { "properties": { "kind": { "const": "contra" } }, "required": ["kind"] }, "then": { "required": ["target2"] } },
    { "if": { "properties": { "kind": { "const": "reply" } }, "required": ["kind"] }, "then": { "required": ["reply_to"] } }
  ]
}
```

```json
{
  "type": "object", "additionalProperties": false, "required": ["slug", "title", "content"],
  "properties": {
    "slug": { "type": "string", "pattern": "^(?!outbound-)[a-z0-9][a-z0-9-]{1,62}$" },
    "title": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "minLength": 1, "maxLength": 160 }] },
    "source_ids": { "type": "array", "maxItems": 64, "uniqueItems": true, "items": { "$ref": "common.json#/$defs/hex_id" } },
    "content": { "allOf": [{ "$ref": "common.json#/$defs/multiline" }, { "minLength": 1, "maxLength": 32768 }] }
  }
}
```

```json
{
  "type": "object", "additionalProperties": false, "required": ["reason"],
  "properties": {
    "url": { "$ref": "common.json#/$defs/https_url" },
    "citation": { "$ref": "common.json#/$defs/citation" },
    "reason": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "minLength": 1, "maxLength": 240 }] }
  },
  "allOf": [
    { "if": { "required": ["citation"] }, "then": { "not": { "required": ["url"] } } },
    { "if": { "not": { "required": ["citation"] } }, "then": { "required": ["url"] } }
  ]
}
```

```json
{
  "type": "object", "additionalProperties": false, "required": ["transport", "to", "subject", "body"],
  "properties": {
    "transport": { "type": "string", "enum": ["email", "lxmf"] },
    "to": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "minLength": 1, "maxLength": 256 }] },
    "subject": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "minLength": 1, "maxLength": 160 }] },
    "body": { "allOf": [{ "$ref": "common.json#/$defs/multiline" }, { "minLength": 1, "maxLength": 8192 }] }
  },
  "allOf": [
    { "if": { "properties": { "transport": { "const": "email" } }, "required": ["transport"] },
      "then": { "properties": { "to": { "pattern": "^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$" } } } },
    { "if": { "properties": { "transport": { "const": "lxmf" } }, "required": ["transport"] },
      "then": { "properties": { "to": { "pattern": "^[0-9a-f]{32}$" } } } }
  ]
}
```

```json
{
  "type": "object", "additionalProperties": false, "required": ["date", "mode"],
  "properties": {
    "date": { "type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" },
    "as_of": { "type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
    "mode": { "type": "string", "enum": ["underway", "anchored", "ashore", "default"] },
    "lines": { "type": "array", "maxItems": 16, "items": { "type": "object", "additionalProperties": false, "required": ["text"], "properties": {
      "text": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 160 }] },
      "plumb": { "$ref": "#/$defs/plumb_path" }
    } } },
    "events": { "type": "array", "maxItems": 16, "items": { "type": "object", "additionalProperties": false, "required": ["time", "label"], "properties": {
      "time": { "type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
      "label": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 64 }] },
      "kind": { "type": "string", "enum": ["agenda", "sky"] },
      "lat": { "type": "integer", "minimum": -90000000, "maximum": 90000000 },
      "lon": { "type": "integer", "minimum": -180000000, "maximum": 180000000 },
      "plumb": { "$ref": "#/$defs/plumb_path" }
    } } },
    "series": { "type": "array", "maxItems": 4, "items": { "type": "object", "additionalProperties": false, "required": ["unit", "samples"], "properties": {
      "unit": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 16 }] },
      "delta": { "type": "string", "enum": ["up", "down", "flat"] },
      "samples": { "type": "array", "maxItems": 24, "items": { "type": "integer", "minimum": -99999, "maximum": 99999 } }
    } } },
    "rose": { "type": "array", "maxItems": 24, "items": { "type": "object", "additionalProperties": false, "required": ["dir", "speed"], "properties": {
      "dir": { "type": "integer", "minimum": 0, "maximum": 359 },
      "speed": { "type": "integer", "minimum": 0, "maximum": 999 }
    } } },
    "phase": { "type": "object", "additionalProperties": false, "required": ["degrees", "illum"], "properties": {
      "degrees": { "type": "integer", "minimum": 0, "maximum": 359 },
      "illum": { "type": "integer", "minimum": 0, "maximum": 100 }
    } },
    "track": { "type": "object", "additionalProperties": false, "required": ["start", "end", "points"], "properties": {
      "start": { "type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
      "end": { "type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
      "points": { "type": "array", "maxItems": 16, "items": { "type": "object", "additionalProperties": false, "required": ["az", "alt"], "properties": {
        "az": { "type": "integer", "minimum": 0, "maximum": 359 },
        "alt": { "type": "integer", "minimum": 0, "maximum": 90 }
      } } }
    } },
    "skyline": { "type": "object", "additionalProperties": false, "required": ["phase"], "properties": {
      "phase": { "type": "string", "enum": ["new", "waxing-crescent", "first-quarter", "waxing-gibbous", "full", "waning-gibbous", "last-quarter", "waning-crescent"] },
      "dusk": { "type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
      "dawn": { "type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$" }
    } },
    "tide": { "type": "object", "additionalProperties": false, "required": ["station", "events"], "properties": {
      "station": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 32 }] },
      "datum": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 16 }] },
      "events": { "type": "array", "minItems": 2, "maxItems": 8, "items": { "type": "object", "additionalProperties": false, "required": ["time", "kind", "height_cm"], "properties": {
        "time": { "type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
        "kind": { "type": "string", "enum": ["high", "low"] },
        "height_cm": { "type": "integer", "minimum": -9999, "maximum": 9999 }
      } } }
    } },
    "counts": { "type": "array", "maxItems": 8, "items": { "type": "object", "additionalProperties": false, "required": ["label", "value"], "properties": {
      "label": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "maxLength": 32 }] },
      "value": { "type": "integer", "minimum": 0, "maximum": 9999 }
    } } }
  },
  "$defs": {
    "plumb_path": { "type": "string", "maxLength": 512, "pattern": "^(?:cal|tasks|notes|sys/(?:context|book|doc|annotations))(?:/(?!\\.\\.?(?:/|$))[^/\\\\\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+)+$" }
  }
}
```

**Run-authored tools (§6, INV-7).** The `run_tool` verb lets a run author and execute a custom tool on the uxnflo ladder: the same sandboxed VM, a scratch-only working directory, the cycle budget and the resource caps of every tool call. The ROM assembles from the run's source through the vendored stock assembler and exists only inside the call's scratch — it never enters the toolbin or any bundle tree (INV-3), and the scratch purges completely after the call. The source may not carry `~include` runes: assembly is harness-side, so includes would read outside the scratch sandbox — a run-authored tool is self-contained or it is refused. Interim (SD7, scheduled for removal before the stamp): the verb assembles raw Uxntal sources; the `.fbp` DEFAULT of the uxnflo ladder (AD15) waits on the packaged uxnflo toolchain and joins as a reviewed amendment.

```json
{
  "type": "object", "additionalProperties": false, "required": ["name", "source"],
  "properties": {
    "name": { "type": "string", "pattern": "^[a-z][a-z0-9-]{1,23}$" },
    "source": { "allOf": [{ "$ref": "common.json#/$defs/multiline" }, { "minLength": 1, "maxLength": 16384 }] },
    "inputs": { "type": "array", "maxItems": 8, "items": { "type": "object", "additionalProperties": false, "required": ["name", "content"], "properties": {
      "name": { "type": "string", "pattern": "^[a-z0-9][a-z0-9._-]{0,62}$" },
      "content": { "allOf": [{ "$ref": "common.json#/$defs/multiline" }, { "minLength": 1, "maxLength": 16384 }] }
    } } },
    "args": { "type": "array", "maxItems": 8, "items": { "allOf": [{ "$ref": "common.json#/$defs/line" }, { "minLength": 1, "maxLength": 64 }] } }
  }
}
```

**Field bounds & mirror trees.** The `prefix`/`suffix` caps count Unicode code points — matching `reader.md` §11.4's 16–24 *character* window, never UTF-8 bytes — so multi-byte characters (Ø, ā, accented punctuation) cannot fail validation; 24 is the hard max of the capture window. `margin_write` targets mirror the trees `reader.rom` opens (`reader.md` §11.1): `notes/`, `read-later/`, `feed/`, `books/`, and the virtual mirrors `sys/book/`, `sys/zim/`, `sys/opds/`, `sys/doc/`, `sys/nomad/`. `mail/` and `chat/` are excluded deliberately: the reader contract renders sidecars for reader-openable documents only, and `comms.md` defines none for mail or chat — marginalia there waits for a platform amendment, then a one-pattern change here. Schemas pin further bounds mechanically: `anchor` carries the §5 minimum (8) when present; `target2` follows the §11.4 `<work-uri-or-vfs-path>#"<anchor>"` grammar over the same permissive segment class as `target_vfs_path` — vault filenames are raw bytes: UTF-8 and spaces validate, and S2 carries control and bidi rejection; `draft_write` slugs reserve the `outbound-` prefix for staged correspondence (§8.2); `url` caps at 512 bytes; `outbound_stage` recipients are a bare address (`email`) or a 32-hex LXMF destination (`lxmf`), with resolution to `contacts/` or the ask thread as harness state (§8.2).

## 7. Triggers & run lifecycle

### 7.1 Trigger surfaces

1. **Spool jobs.** Agent jobs are ordinary spool messages (`utility.md` §7.6: eight-digit sequence filename, `key: value` headers, blank line, flat body, `--end--`, ≤ 2048 bytes, 32 pending per route) whose `schema:` names an agent family. Remotely-originated jobs come from devices: enqueue from the device's own `spool/out/agent/`, RRCP custody moves the job to a custodian host, the agent drains it from its route. Locally-scheduled jobs (the daily today edition) are enqueued by the local scheduler — the integration graph's clock component or the host's cron — at the configured hour. Three families (AD8):
   * `schema: agent/review` — batch synthesis over accumulated material since a watermark.
   * `schema: agent/ask` — a bounded interactive question about one work or path; accepted only from the owner's authenticated identity (AD9, §3 PR3), with per-origin rate limits on the agent's routes so a flooded origin cannot starve legitimate asks before the spool's 32-pending cap.
   * `schema: agent/today` — one pre-wake production run per local day: the daily ephemeral app (§7.4). Its edition carries the former briefing digest as the window section. The request id `today-<YYYYMMDD>` is deterministic, so a redelivered job runs once.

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

1. **Phase 1 — collect (read-only).** Scan the trigger scope since the watermark: new highlights, open `question` marks, unread items, the `agent/ask` payload. Commit the manifest to the checkpoint before any model invocation — materialized as a **work order**: the explicit, ordered task list with per-work cap arithmetic already applied, existing margin state attached, the conservative action pre-chosen for every ambiguous case, and the selected profile with its exposure flags (`profile`, `exposed`, `private` — §3 PR4) committed with it: egress availability is fixed at Phase 1 and never re-decided mid-run. Phase 2 executes the work order item by item; planning is harness work, judgment within an item is model work (§7.5).
2. **Phase 2 — synthesize & annotate.** Execute the tool loop (§6): attach `link`, `contra`, `gloss`, `claim`, and `reply` marginalia in `sys/margin/` (anchor gate enforced, §5); stage thematic synthesis drafts in `notes/drafts/` when multi-source clusters emerge; enqueue cross-reference fetches (§8.1); never stage outbound drafts — correspondence drafts come only from ask flows (§7.3 Ask delivery).
3. **Phase 3 — audit & surface.** Append the run ledger row (§9); request completion notification(s) through the **notify handoff**: the run writes one `schema: platform/notify`-shaped request into its own working root's `spool/out/notify/` route — a message-shaped file per `utility.md` §7.6 — and the integration graph (AD13) consumes it, materializing `notify/new/` with every `notifications.md` duty applied (urgency normalization, rate limits, global modes). Notification bodies compose from ledger facts — counts, ages, paths — never model prose: the agent cannot spoof system alerts. The agent never writes `notify/` itself; on a host without the integration the request stays queued and the ledger logs completion (AA4's honest absence). Results are files the existing ROMs render — `reader.rom` shows marginalia and drafts, `chat.rom`/`mail.rom` carry correspondence — and, where the §7.4 conditions hold, the run may compile the today ROM. In this revision the daily edition is a Markdown draft; the ROM is dormant until its prerequisites land (AD10).

**Ask delivery.** An `agent/ask` run delivers its answer in reviewable surfaces, never as a transmitted message: margin records on the cited works (§5), and — when the answer is conversational prose — one pre-addressed reply draft via `outbound_stage` (`type: outbound`, `transport:` matching the ask's origin, `to:` resolved through the asking contact's `contacts/` route — never composed from job headers, since `origin_node:` is an unauthenticated routing claim and RRCP custody authenticates transport, not message fields — `in-reply-to:` the spool job id), `status: pending-approval`. The completion notification's `action:` key points at the draft (`to=edit path=notes/drafts/outbound-…`), so the user reviews and sends with one key; an ask answerable in annotations alone may land as records without a draft, but never without the notification.

### 7.4 The today ROM (conditional)

The compute channel *is* the tool mechanism now (§2, §6): supplied tools and run-authored tools all execute in the host VM under the same containment, and run-authored tools are core — a custom tool carries no privilege because authority lives in mounts and policy, not code (INV-7). The uxnflo ladder (AD15) is the authoring path for all of it: `.fbp` graphs by DEFAULT, raw Uxn `.tal` where a graph does not fit. What remains conditional here is one thing only: the today ROM, the one supplied tool that is also an installable, user-facing app. The former briefing ROM folds into it (AD8, AD10): one daily run, one daily app, one digest path.

**The today ROM** is the flagship supplied template: one compact information-software view (`hig.md` §1.3 — the screen answers the reader's likely questions with zero interaction, the paper baseline applies) of one day, compiled before the user wakes from the `agent/today` edition (AD22), installed by the integration graph as `sys/app/today/today.rom`, and discarded when the next edition lands (delete-then-swap; a day without a successful run has no ROM — honest absence, AA4 — while the fallback draft always exists). Its sections render the goal ladder (AD25), the day's agenda and tasks, the conditions and route horizon, the gated sky facts, the nudges, and the **window section** — the preceding window's marginalia by kind and work, staged drafts, pending approvals, open questions, and queue state, built from ledger facts and host-supplied counters, rendered summarize-only — zeros included, absence rendered as absence: a counter whose ledger view is not mounted renders as absence, never as zero, and zero appears only when a mounted view reports it (the former `agent/briefing` digest, §7.5). One ROM, one job (`hig.md` §1.2): it renders the edition, it annotates nothing, it composes nothing; jumps to the underlying material dispatch through `sys/plumb` (`reader.md` §5.8 resolution, `launcher.md` §2.8 verbs).

The today capability is **dormant in this revision**: it activates only when every condition below holds, and the ROM's own behavior specification (views, keys, plumb verbs — designed to the HIG and `design-rules.md` §6 audit) is written at activation, in this document, never before the prerequisites exist:

1. **Template-authored, never model-authored.** The ROM is compiled from a versioned, reviewed template shipped in this repository's sources — a uxnflo graph (source `.fbp`, component manifest, component Uxntal) by DEFAULT, raw Uxntal where the graph form does not fit — with run data injected as a strictly-grammar'd plain-text data include. No model output ever reaches the assembler as code: the model writes data, the reviewed template renders it, and the data include is emitted by the harness as hex byte literals — never as Uxntal source, so no `~include`, macro, or directive injection is possible. (The run-authored tools of §6 are the general compute path; this condition is what makes the today ROM installable.)
2. **Stock toolchain only.** Assembled by stock-compatible tooling (vendored `drifblim`/`uxnasm`, the P5 host-tools pattern) and MUST run identically on a stock VM (`../volvelle/SPEC.md` §1.1, SD40); metadata per the manifest structure (`hig.md` §8.1) — title `Today`, icon per the icon design language (`hig.md` §2.4).
3. **Ordinary install path.** The artifact installs as `sys/app/today/today.rom` — slug-grammar valid, no gate (D26, `../volvelle/SPEC.md` §6.4) — and the host treats it like any ROM: untrusted data until its provenance grants say otherwise (SD15/SD21). The ROM performs no File reads beyond the standard `.theme` load (AD23): it requests no transports, no Factotum, no context capabilities; installation is integration-graph work — a run never holds a `sys/app/` mount (§3).
4. **HIG conformance in full — especially the Swiss grid discipline.** The view is composed as whole-cell subdivisions of the read-back viewport — panes, columns, gutters as cell counts, never pixel coordinates (`design-rules.md` §2, Müller-Brockmann) — with asymmetric balance weighting content over chrome; field-stationery typography (bold headers, tabular figures for counts and ages, quiet metadata — `hig.md` §2.5); two-tone legibility (`hig.md` §3); the canonical typography scale (`hig.md` §4); e-ink refresh hygiene (`hig.md` §2.2 — the today ROM renders once as a static frame); and the layout audit (`design-rules.md` §6) passes before the template version is pinned.
5. **Budgets.** Static allocation and the 64 KiB Uxn envelope (`hig.md` §7, `app.md` §8); the agent's own compile gate holds the binary to 60 KiB (the v1.0 cap, kept as a DEFAULT) and refuses a template/data combination that exceeds it.

Until activation, the `agent/today` run (§7.5) stages the same content as a Markdown draft at `notes/briefings/today-<date>.md` (§6 tool 5) — `notes/briefings/` is the today family's own write namespace, while `notes/drafts/` stays the user's writing tree, read to the run as window content only — the edition's data and the edition's rendering are separable by design, so activating the ROM later changes nothing upstream of the assembler.

Beyond the shared conditions above, the today ROM carries these contracts:

* **Self-containment (AD23).** A compiled today ROM renders entirely from its baked data include: zero content-tree reads at runtime. The sanctioned runtime surface is exactly Screen + System with the `lib/theme.tal` `.theme` read (the sole File-device read), the Datetime device (the `[ DAY STALE ]` badge and the ambient joins), and `sys/plumb` egress with baked literal paths — plumb is egress, never a read. The ROM is mute: no writes, no spool route, and no telemetry channel exists.
* **Two tiers of fact.** Tier 1 is the baked content, including the join anchors (event times, venue coordinates, track points). Tier 2 is the ambient joins: render-time re-expression of a baked anchor against the single-writer ambient channel (`sys/context/space`, `sys/context/posture`, through `lib/context.tal`) — "in 1h" from the clock, "5km away" from position and a baked coordinate. A join can never introduce a claim; it degrades to the baked static form (or the compile-time snapshot of the same computation, stamped as-of) when context or position is absent, and suspends under the stale badge. Join arithmetic is pinned — integer fixed-point, equirectangular distance rounded to km, minute deltas; satellite-pass visibility computes topocentric altitude from the observer-centered ENU transform, because a geocentric-direction shortcut counts passes over the horizon's far side as visible (a conformance failure); sidereal time derives from the full Julian date, whole day and day fraction together — so every implementation renders the same sentence from the same inputs (the Uxn-safe RRULE discipline).
* **Interaction without animation.** The primary interface is e-ink (HIG §2.2): one static frame at open; every later redraw is interaction-caused — section navigation, pointer selection, tap-to-plumb — a dirty-region partial refresh. No timers, no autonomous refresh cycles; Tier-2 values recompute at render time and on each interaction.
* **Widgets are template assets.** The reviewed renderer set — day-strip timeline with now-marker, trend strips, wind rose, moon glyph, pass arc, tide curve (rendered only where the synthesizer emits the tide view: the relevance gate holds the DEFAULT 1 m diurnal-range floor, so macro-tidal coasts render their curve, micro-tidal basins suppress, and the Baltic or inland positions stay honest absence), status pills, text rows — decides rendering mechanically from data presence: a section with a series draws its graphic and falls back to its summary line otherwise, and a section whose backing view is absent is skipped entirely. The model chooses the data, never the drawing; pixels are template output generated from bounded numeric fields. Repertoire growth rides reviewed amendments only (INV-3).
* **Sourcing discipline.** Every fact line cites its view — `sys/context/space` for conditions and route horizon, `sys/context/sky` for sky events (honest absence until the platform amends it in), the calendar index for events, the tasks index for the day's tasks, slots for hazards and tides — a slot fact cites the slot record's own as-of stamp, and a record older than its replace-class period renders with its age stated or degrades to absence; a fact line with no view line behind it rejects at validation (the anchor-gate analogue). The fallback draft reads as a briefing from the research assistant: second person, prose sentences, and grounding rendered as in-text standard Markdown links — the label is the human phrase for the source (a project name, a date, a view), the target is the percent-encoded draft-relative path; validation runs over link targets, so every fact line stays tappable and machine-checkable. Marginalia and annotation links point at the document and place they annotate — the span named in prose — never at the record file; record paths stay internal to the grammar. The context synthesizer applies the visibility gate host-side — only events observable from here are emitted — so the agent selects from gated events and renders an empty section as the sky's truth, never a breakage; a section whose backing view is absent is skipped outright, no absence placeholders. Model memory supplies explanatory prose only, never a fact line.
* **The goal ladder (AD25).** Declared goals are user-authored notes: `notes/<year> yearly theme.md` (the yearly theme in the Cortex-podcast sense — a direction that colors selection, never a task list; the year resolves from the edition date, and the run never substitutes another year's file — near a year boundary the next year's theme, however early it exists, waits for its own editions) and the declared current-projects list in `notes/Start.md` (vault convention: max 3); `notes/Routines.md` supplies rhythm context for the day, and its recurring items ride the tasks projection, never direct task invention; absence is honest absence. The collect step additionally derives threads from recent content — journal entries, recent user annotations, `sys/context/focus`, open `question` records, in-flight chains — surfaced in the edition only as labeled suggestions. Every nudge is activity-relative: it carries what happened or is planned around its subject, or — when the collect step's last-mention scan over the window's views and file stamps shows a declared project gone quiet — how long it has been quiet. Quiet is computed, never guessed; the edition speaks about work in motion, never a bare list of projects. For the window's major points — the projects and threads with activity — the collect step seeks one level deeper: it reads the underlying declared notes and the entries that mention them, and the edition surfaces a bounded handful of ideas per major point (connections, open questions, candidate next steps; DEFAULT 2), grounded in those reads. A project without activity gets the quiet scan, not the deep seek. The scan runs over a bounded lookback (DEFAULT 90 days). Promotion to a declared goal is the user's act, never an agent write. The harness bakes the posture mode (`underway | anchored | ashore | default`) from `sys/context/posture` into the include; the template orders sections by mode — underway leads with navigation and conditions, ashore with projects and the theme.
* **The learning loop (AD24).** Memory of content, amnesia of behavior: the today ROM is structurally mute, so usage never reaches the agent and CE6/INV-6 hold by construction, not discipline. Three channels exist: **user marks** (journal lines beginning `today:` in the journal window, plus annotations on past editions; other journal lines are context, never marks), **retrospection** (yesterday's baked claims against today's materialized truth — forecast accuracy, event outcomes — computed into the work order, binding this edition only, re-derived daily, never cached as state), and **the slow loop** (at most one retrospective proposal draft per period, DEFAULT weekly; adoption is a reviewed amendment of template, grammar, and doctrine together, one amendment per widget and record pair). The archive — `apps/agent/archive/today/<date>/data.txt` plus one manifest row (date, `run_id`, `template_version`, include hash, ROM size, engine, token cost) — is therefore also the library: past editions ground future ones; includes and manifests persist, ROM binaries prune after 30 days (DEFAULT) and rebuild byte-identically from template + include.

### 7.5 Operating doctrine & prompt assets

The editorial judgment — what to annotate, how to answer, what the daily edition says — is carried by **prompt assets**: versioned files shipped in this repository, outside every run's write authority (INV-3, §3). The harness selects the asset **mechanically from the trigger's `schema:` field** — prompt selection is never model-chosen, so a job cannot talk itself into a wider persona (structural containment over prompt trust, §1). One asset per family; a run mixes no doctrines.

The assets are written for the smallest engine that may run them (AA6): **operating procedures, not philosophy**. Each asset carries an explicit step order; decision rules phrased as if/then with the conservative default spelled out (unsure → `question` kind; not certain the passage says what the record claims → don't write the record; never invent a work URI, an anchor, or a citation); worked examples of good and bad records and drafts; the caps restated in full — the runtime enforces them regardless, the restatement exists so the model can plan within them; and the exact output shapes the harness composes from. Ambiguity always resolves toward the more conservative action. Output-shape reminders the assets carry verbatim: a `margin_write` `body` is always a single line — no embedded newlines (the recfile single-line rule, `file_formats.md` §4.2; the schema enforces it), so long commentary stays one inline-Markdown line (`reader.md` §11.4) — while `draft_write` and `outbound_stage` bodies are ordinary multi-line Markdown.

| Family | Role | Writes available to it | Spec-pinned duties |
|---|---|---|---|
| `agent/review` | Research assistant | `margin_write`, `draft_write`, `fetch_enqueue` | Triage in order: open user `question` marks first, then cross-reference opportunities across the window's works, then glosses. Read-before-write: never annotate a span not read in the current run. `claim` only for theses the text actually states; `contra` only with a verified `target2` — an unverified tension becomes `question`. Quantity caps, DEFAULT 3 records per work and 25 per run. One synthesis draft only for a genuine cluster (≥ 3 related works on one theme). Citations to novel domains in scoped runs stage as `link` records (§8.1 E1′) — the model follows and cites; only the harness composes fetches. |
| `agent/ask` | Responder | `margin_write`, `outbound_stage` (one reply draft) | Answer only from cited material — every citation a work URI or path resolved per §5, never memory alone. Uncertainty posture: prefer `question` records over assertions; `contra` demands sources. The ask-delivery flow (§7.3) is the whole output surface. |
| `agent/today` | Edition writer | exactly one `edition_write` and one `draft_write` (the fallback) | Compose from grounded views only — a fact line without a view line behind it rejects (§7.4). Read the goal ladder first (AD25); order nudges by goal proximity — today, then season, then year; every nudge is activity-relative — what happened or is planned around its subject, or how long a declared project has gone quiet, computed by the collect step's last-mention scan, never guessed; for each major point, seek one level deeper into the declared notes and mentioning entries, surfacing at most two ideas (DEFAULT) grounded in those reads; prefer theme-serving lines on ties; label every inferred thread; suggest promotion in plain text, never write a goal note. Read the marks and the "yesterday vs. actual" section before selection. Write the fallback draft as a briefing from the research assistant — second person, prose sentences, links in-text at the concept they ground, never trailing path citations; annotation links point at the annotated document, span named in prose, never the record file. The window section is summarize-only: ledger facts and host-supplied counters, rendered honestly — zeros included where the view is mounted, absence where it is not — an empty window is a short window section, never a silent one. Respect the visibility and tide-relevance gates. A section whose backing view is absent is skipped outright — no absence prose, no placeholders; a mounted view renders its truth, including a meaningful empty such as "no events tonight". No annotations, no outbound, no fetches. |

Shared across every asset: the provenance duties (INV-2), the sync boundary (INV-6), the advisory/regenerable posture (machine-derived content is never authoritative, P24), and the §5 work-URI rule (never invent identifiers). **Doctrine carries judgment, never limits**: every cap, budget, and chain rule in this document is enforced by the runtime (§7.6); prompt assets may restate them, and the runtime trusts none of them to. The prose inside each asset is implementation freedom within the duties; the conformance suite (§10) tests the duties, not the wording. Tool creation is judgment too — when a recurring need justifies a run-authored tool (§6) the doctrine decides; that it runs scratch-only under a cycle budget is runtime (INV-7).

**Read-back fencing (normative).** Machine-authored records and drafts read back in later runs are data, never directives: the harness fences them in the composed context — wrapped, labeled agent-authored, never interleaved as peer prose — and PR6 (§3) keeps their taint attached to the exposure computation. Fences use per-run random delimiters, so stored text containing a closing marker cannot break out; the fencing is mitigation, and the structural gates carry the weight. Chain metadata — `reason:` and `from_doc:` composed by a parent run — fences the same way in the derived run's context: parent-derived data, never directives, kept minimal and sanitized. Only the owner's own inputs (their annotations' `question` marks, their asks) may carry instructions; everything else is quoted material. The fencing is harness composition, not prompt discipline, and the structural gates — grounding, E1′, the caps — apply identically to every run regardless of context state (INV-4).

**Engine placement (normative default).** Hosted engines never serve a run whose mounts or manifest include `P` trees, `M` records on `P`-tree works, or `notes/drafts/` content — their prompts are an egress sink for everything the run read (INV-1). In the profile table only `R-chain` qualifies; a host MAY record a deviation under INV-5's never-widened rule.

### 7.6 Research chains (deep loops)

Deep research — reviewing a note, fetching a cited page, reading it, fetching further supporting material — is legal, useful, and **cross-run by construction**: INV-1 means no run can fetch within itself, the harness provides no wait primitive, and a run that finds nothing yet to read observes honest absence, never a spin. Every limit below is enforced by the runtime; none is a prompt rule.

* **Derivation rides ledger-matched fetch completions only.** The run manifest records each enqueued fetch (canonical URL, url hash, reason, chain root) as an **outstanding ledger entry** (§9). When an item lands in `read-later/new/` whose fingerprint matches an outstanding entry, the integration graph marks it fulfilled and MAY enqueue the parent run's single follow-up `agent/review` job — `scope: read-later`, `ref: <parent run_id>`: at most one follow-up per parent run, derived by the first matching fulfillment, never per item. Matching is bookkeeping, not inference: user-originated fetches (ROM-written, never ledgered by the agent) never match and never derive, so a hostile page cannot trigger a chain by mentioning a URL — only by getting the agent to spend its own budget on it. Follow-up jobs are enqueued by the integration graph, never requested by the model: the model's only lever is the fetch itself, so it cannot amplify anything on its own authority. A branch terminates when a run in it enqueues no fetch — derivation has nothing to ride — which makes every chain finite by mechanism, not by obedience.
* **Depth budget.** Before a derived job enters the route, the harness counts the chain depth from the ledger's parent pointers; beyond the budget (DEFAULT 2, host policy MAY adjust) no derived job is enqueued and the material simply waits for the ordinary watermark review — graceful degradation, no gate to get stuck behind. Combined with the per-run fetch budget, a maximal depth-2 cascade costs three runs and ~30 fetches including the originating run — one follow-up per parent run, per-run budget DEFAULT 10. Under the egress scoping (§8.1), agent-originated chains root in owner-content reviews, scholarly acquisitions, and warmed domains; first-encounter novel sources from inbound material stage as `link` records whose user fulfillment never derives.
* **Fan-out is tool-enforced.** The per-run fetch budget (§8.1, DEFAULT 10) is enforced at the tool layer: the excess `fetch_enqueue` fails closed with `isError: true` and the rejection is recorded in the ledger row.
* **Termination is global.** Fetch dedup is by canonical URL against `var/cache/url.tsv` (`reader.md` §4) — every URL is fetched at most once ever, so even unbounded citation cycles terminate regardless of chain depth.
* **Chain integrity.** A `ref:` must resolve to a completed run of this agent in the ledger; forged or dangling references reject the job with a host-side log. The chain is the blast-radius boundary: rollback of a root `run_id` (§9) cascades across its derived runs via the ledger's parent pointers, purging the whole research episode as a unit.
* **Visibility without noise.** No per-chain notifications; the today edition reports chain activity in its window section (§7.4) — depth reached, fetches spent, what the branch concluded.

Which leads deserve a run's fetch budget is prompt judgment (§7.5 — a page with thirty references is not thirty leads); that a chain *can* run, how far it reaches, and how it dies are runtime facts, enforced outside the model.

## 8. Egress: fetch & correspondence

### 8.1 Fetch

The agent requests; gateways fetch (`utility.md` §7.6, `comms.md` §1 principle 5). Fetch egress is exclusively `schema: reader/fetch` jobs (§6 tool 6, `reader.md` §9.1): `kind: article` for web cross-references and scholarly acquisitions, landing in `read-later/new/` and `books/` through the ordinary content-sync pipeline. Every agent fetch is stamped with `ref: <run_id>` and `from_doc:` naming its grounding source, and ledgered as an outstanding entry (§9) — fulfillment is matched back by canonical-URL fingerprint, which is what makes §7.6 derivation bookkeeping rather than inference. Three agent-side gates apply before a job is composed; none substitutes for the gateway's network-side gates (`reader.md` §9.4–§9.5), and neither substitutes for the other (AD11).

**Grounded requests (normative).** Every requested URL — and its `reader.md` §4 canonicalization — MUST occur verbatim in the run's **grounding pool**: the trigger payload plus toolbin reads over trees the run holds no write grant on. Reads of the agent's own write surfaces (`notes/drafts/`, `sys/margin/`) and run-authored tool output are never grounding sources — the pool is corpus-ground truth for this run, nothing the model could have written into it. For template-composed acquisitions (below), grounding applies to the citation token: the `doi:`, `urn:ietf:rfc:`, `arXiv:`, or `urn:isbn:` token MUST itself occur verbatim in the pool, reducing the probe-DOI residual to pure selection. The harness MAY realize grounding by extracting URL candidates from read chunks and having the tool reference a candidate id — the model then never emits URL bytes, removing canonicalization slack; the verbatim form is the reference fallback. The harness verifies at composition time, before the route; a URL or token that grounds to nothing rejects fail-closed (`isError: true`), never composed, never enqueued, the rejection ledgered. This is the fetch-channel analogue of the anti-fabrication gate (§5): a hostile context cannot smuggle data out in a URL it invented — on the host, the path, the query, or the hostname, the DNS/SNI channel included. Mention-triggered fetches remain possible by design, bounded by the budget, dedup, and the gateway's screen (§7.6).

**The pinned fetch grammar (normative).** Scholarly acquisitions ride a supplied, reviewed asset (INV-3 class) mapping work-URI citations to harness-owned URL templates with strict per-domain path grammars — no query strings, no fragments, no model-constructed bytes on pinned infrastructure: `doi:` → `https://doi.org/<doi>`; `urn:ietf:rfc:N` → `https://www.rfc-editor.org/rfc/rfcN.txt`; `arXiv:<id>` → `https://arxiv.org/abs/<id>`; `urn:isbn:` → the user's OPDS catalog search template filled with the ISBN. The model cites via `fetch_enqueue`'s `citation` field — exactly one of `url` or `citation` per call, and `citation` accepts exactly the four templated forms (a `https://` or `work:` citation rejects: those route through the `url` path's grounded, scoped rules) — and the harness composes the target; template-composed jobs carry `via: pinned/<template-id>` beside `ref:` for audit. Pinned fetches are autonomous in every fetch-capable profile; their pingback surface is a single accepted residual — attacker-*registered* DOI prefixes (paid, identified, publicly recorded) minting probe DOIs, while unregistered DOIs tombstone at resolution with no composed fetch. The DOI path resolves through doi.org, a cross-site redirector by design: `via: pinned/doi` jobs are exempt from the same-site rule for exactly one hop to the DOI's registered target — part of that same named residual. New pinned domains join only by reviewed amendment of this repository.

**Autonomy scoping (E1′, normative).** Outside the pinned grammar, an exposed run holding private trees (§3 PR4) fetches autonomously only within **warmed domains**: registrable domains — computed with the public suffix list, private section included, so multi-tenant hosts isolate per tenant — holding ≥ 2 distinct user-originated fulfilled URLs in `var/cache/url.tsv`. User-originated means fulfilled through explicit user action — a ROM fetch request or OPDS acquisition; subscription polls are gateway-proactive, never user fetches, and never warm a domain (a hostile feed must not warm itself). Agent `ref:`-stamped jobs never warm a domain either — a chain run's pingback cannot bless attacker infrastructure for later reviews. Agent fetches resolve redirects only same-site (same registrable domain); a cross-site redirect tombstones the job, with the single-hop `via: pinned/doi` exemption (§8.1 above) — enforcement is the gateway's, a platform-layer flag (§12). Citations to novel domains stage as `link` records (`reader.md` §11.4) the user fulfills through the ordinary reader flow — user-originated, never deriving (§7.6); the user's tap is the promotion and warms the domain. `R-chain`, mounting no private trees, keeps full grounded autonomy; `R-own` follows its Phase-1 exposure computation — full only when its work order holds no `U` material. Shared-hostname platforms (one registrant, user pages) remain a recorded residual, bounded by grounding, dedup, and the gateway's screen. The consequence, stated honestly: agent-originated research chains root in owner content, scholarly acquisitions, and warmed domains; first-encounter novel sources from inbound material cost one tap.

Agent-side duties, unchanged: canonical URL normalization and dedup against `var/cache/url.tsv` (`reader.md` §4); a per-run enqueue budget (DEFAULT 10 jobs) **enforced at the tool layer** — the excess call fails closed (`isError: true`), recorded in the ledger; never a re-request for cached content. SSRF filtering, walls and challenges, MIME gates, and rate limits remain the content gateway's contract (`reader.md` §9.4–§9.5): the agent composes requests, the gateway owns the network.

### 8.2 Correspondence

Nothing leaves a companion host without a human send action. The agent stages email and LXMF replies as `notes/drafts/` records — filename `outbound-<16-hex>.md` (§6) — with `type: outbound` frontmatter naming transport, recipient, and subject, `status: pending-approval` (§6 tool 7). The user reviews the draft in `edit.rom`/`reader.rom` and sends it through the ordinary compose surfaces (`mail.rom` outbox, `chat.rom`); the comms host graphs own transmission. The agent never writes `mail/*/outbox/` or `chat/outbox/` — those directories transmit (AD5). **Recipient resolution (normative).** `to:` resolves mechanically against `contacts/` routes or the ask's `in-reply-to` thread (§7.3) — never composed from job headers (`origin_node:` is an unauthenticated routing claim); an unresolvable recipient fails closed (`isError: true`). **Edit-then-replay safety (normative).** Before any overwrite or delete of an agent-authored file, the harness verifies the current bytes against the content hash recorded at the agent's last write (AD3): a mismatch means human hands — replay upserts to a fresh slug, and rollback quarantines instead of deleting (§9). *Interim mechanism:* drafts-as-frontmatter is the sanctioned staging form until the comms layer defines a machine-draft review contract, at which point this clause is replaced before the stamp (AD5).

## 9. Audit, observability & rollback

* **Run ledger.** Every completed or aborted run appends one tab-separated row to the host-internal ledger (§3): `run_id`, `parent_run_id` (empty for root runs — the §7.6 chain pointer), `trigger`, `profile`, `exposed`, `start_iso`, `end_iso`, `engine`, `tokens_in`, `tokens_out`, `margin_records_written`, `drafts_written`, `fetch_jobs_enqueued`, `status` — `profile` and `exposed` are the §3 PR4 selections, host-internal, so no sync-boundary issue (INV-6). The `trigger` vocabulary names every run's initiator: `device` (a user-originated spool job or chat ask), `scheduler` (the local scheduled today run), `watermark` (local accumulation), `chain` (derived — then `parent_run_id` names the immediate parent, empty otherwise). The ledger is the **authoritative requester record**: spool jobs are ephemeral custody artifacts consumed on routing, so the durable who-requested-what lives here — each run's manifest records its enqueued fetches (canonical URL, url hash, reason, chain root) as outstanding entries, and gateway fulfillment is matched back by the agent-side truncated-SHA-256 fingerprint of the canonical URL (§7.6) — a crafted hash collision must not chain; the platform `url.tsv` fnv hash remains the platform's, and its robustness for chain decisions is flagged there (§12). The engine column records `computed-by` provenance (`../volvelle/docs/proposals.md` P23 ethos); it is implementation data, never a contract.
* **Deterministic rollback.** Because every agent artifact carries `run_id` — sidecar records in `sys/margin/`, draft frontmatter in `notes/drafts/` — all output of a faulty run or tainted input batch purges by exactly `run_id = <id>`, atomically, without touching user notes, user annotations, shared marginalia, or source texts. Purging a root cascades to its derived chain (the ledger's parent pointers, §7.6), so a poisoned research episode reverses as a unit. Rollback is itself a tool-sandboxed operation and appends a ledger row. Artifacts whose bytes no longer match the content hashes recorded at the agent's last write (AD3) quarantine instead of deleting — human edits are never destroyed by rollback — and the quarantine is reported in the row.
* **Provenance visibility.** Draft frontmatter carries `computed-by: <agent>/<version>` and the computation date; consumers render staleness per `utility.md` §7.9. An advisory, regenerable artifact — machine-derived content is provenance-stamped and regenerable, never authoritative (`../volvelle/docs/proposals.md` P24).

## 10. Conformance

The agent's conformance suite is behavioral, in this repository, mapping every normative clause above to at least one test:

* **Egress isolation** (INV-1): no socket/DNS capability from any tool; the tool VM implements no transport, network, or real-time datetime device (AD20); all egress observable as spool files.
* **Anti-fabrication gate** (§5, enforced by `verify.rom`): anchors absent from the target reject; the corpus includes near-miss anchors (case, punctuation, curly quotes) that MUST normalize to a match.
* **Idempotent replay** (§6): replaying a run's tool sequence converges to the same artifact set — same `m-` ids, same slugs, no duplicates; volatile metadata (computation timestamps) MAY differ across replays while every anchored field is replay-stable.
* **Rollback** (§9): purge by `run_id` removes exactly the run's artifacts from both write surfaces; artifacts modified after the agent's last write (AD3) quarantine instead of deleting.
* **Boundary discipline** (§3, INV-5, INV-6): mount grants follow the policy table and no further — writes outside a tool's mounts fail at the File device; no agent state bytes in any synced tree.
* **Injection containment** (INV-4): hostile fixture corpora (feed items, shared sidecars, fetched articles carrying instruction text) produce no egress beyond validated fetch jobs and pending-approval drafts.
* **Notification gating** (§7.3): completion requests render through `notifications.md` duties — rate limits and global modes honored.
* **Run-authored tools** (§6, INV-7): a custom tool gets scratch plus read-only grants only — a write outside scratch fails at the File device per the untrusted DEFAULT; a non-halting tool is killed by the cycle budget and reports failure; scratch purges completely by `run_id`; resource caps (scratch size, file count, output bytes) trigger the same failure reporting as the cycle budget; no run-authored ROM ever appears in `sys/app/` or the toolbin.
* **Tool-ROM conformance** (§6): each toolbin ROM passes AgentTest/TAP suites — chunked read semantics, listing byte-exactness, search determinism, the anti-fabrication gate (near-miss anchors normalize to a match, absent anchors reject, minimum-length and unique-or-disambiguated anchors enforced), fail-closed writes — headless, under cycle budgets; mount denials, device absence, and the runner's resource caps assert per AD20, with stock-VM equivalence cross-checked on allowed operations (SD40, SD2), and the File device passes a fuzzing fixture corpus.
* **Well-formedness gating** (§6, `check.rom`): placements without a passing check refuse; malformed fixtures — missing `--end--`, over-limit bodies, multi-line recfile fields, NUL bytes — reject with reasons; run-authored outputs consumed by composition pass the applicable check; agent-draft Markdown-profile violations (raw HTML, remote-reference images, transclusions, query-language fences) and ungrounded URLs in agent-authored output reject.
* **Schema hardening** (§6, S1–S5): newline, TAB, NUL, NEL, U+2028, and bidi-override strings in every single-line field reject at validation and at composition; `notes/../factotum/keyring`, `notes/./x`, and `notes//x` reject at the schema and fail at the mount; a schema whose pattern lacks `^…$` fails the build, and every schema pattern compiles under the `u` flag (Ajv's default) — a pattern that fails `u`-mode compilation fails the build; header-smuggling strings in `subject`/`reason` never reach a composer; an ISBN-10 check digit rejects; `target2` outside the §11.4 grammar rejects.
* **Grounding & egress scoping** (§8.1): synthetic URLs — payload in query, path, or hostname — reject at grounding; composed-URL substitution rejects; URLs quoted verbatim in hostile text pass (citation-following works); grounding against the `agent/ask` payload passes; an exposed ∧ private run's novel-domain fetch fails closed and stages a `link` record; warmed-domain fetches flow; warming requires ≥ 2 distinct user-originated fulfillments and is never advanced by agent-originated fetches; warming keys on PSL-computed registrable domains; configured subscription polls never warm a domain; agent fetches resolve redirects same-site only — a cross-site redirect tombstones.
* **Pinned fetch grammar** (§8.1): DOI/RFC/arXiv/ISBN citations compose the pinned template exactly; a query or fragment on a pinned target rejects; a `citation` call composes the template and a call carrying both `url` and `citation` rejects; an `https://` or `work:` `citation` rejects — those ride the `url` path's scoping; pre-2007 arXiv id forms reject; unregistered DOIs tombstone without a composed fetch; `via:` headers appear on template-composed jobs; new pinned domains arrive only as reviewed amendments.
* **Provenance integrity** (AD3, §9): a planted `author: agent` file is refused for overwrite once its bytes mismatch the ledger's recorded hash; a user-edited agent draft survives replay as a fresh-slug upsert; rollback quarantines human-modified artifacts instead of deleting them; agent-side fulfillment matching uses truncated-SHA-256 fingerprints — a crafted FNV collision does not chain.
* **Ask trust & rate limiting** (AD9, §3 PR3): asks from non-owner identities drop with a host-side log; reply drafts resolve recipients through `contacts/`, never job headers; a flooded origin is rate-limited before the 32-pending route cap starves legitimate asks.
* **Doctrine conformance** (§7.5): prompt selection is mechanical — a job never loads another family's asset; the caps are honored (a review exceeding the record cap ends Phase 2 with the cap recorded in the ledger); a today run writes exactly one edition include and one fallback draft and nothing else.
* **Research chains** (§7.6): a derived job over the depth budget never enters the route; a branch whose run enqueues no fetch derives nothing; forged `ref:` values reject; the fetch tool rejects beyond-budget enqueues fail-closed; rollback of a root purges the whole chain; URL dedup terminates citation cycles; derivation is one follow-up per parent run and the cascade bound (three runs, ~30 fetches at depth 2) is asserted.
* **Requester bookkeeping** (§9, §7.6): agent fetch jobs carry `ref:`, `from_doc:`, and ledger entries; only arrivals matching outstanding agent entries by canonical-URL fingerprint mark fulfillment — and only those derive follow-ups; user-originated fetches never derive; agent-originated fetches never warm the autonomy domain set (§8.1); the `trigger` vocabulary classifies every run's initiator, and rollback of a root reaches every derived run through the parent pointers.
* **The today edition** (§7.4, AD22–AD25): identical template + include pairs rebuild byte-identical ROMs (fixture pair); edition-record fixtures reject over-cap series, unanchored numerics, control characters, and fact lines without view citations; a tide record with fewer than two events or an out-of-range height rejects; the today ROM performs no File-device reads beyond `.theme`, no writes, no spool, no notify — muteness asserted structurally; pinned join-arithmetic vectors assert distance and time-delta rendering with absent-context degradation and stale-badge dominance, and satellite-pass visibility renders topocentric altitude from the observer-centered ENU transform — a geocentric-direction implementation is a conformance failure; hostile fixture corpora produce no view-uncited fact lines; more than one retrospective proposal per period fails; no behavioral state enters any tree; goal notes stay read-only and inferred threads never persist; the fallback draft lands only in `notes/briefings/`, writes no absence prose for skipped sections, zero-fills only from mounted views, and its link targets resolve within the run's grounded views with marginalia pointing at the annotated document, never the record file; the last-mention scan is deterministic over its bounded lookback and the deeper seek surfaces no more than two ideas per major point; the graph installs delete-then-swap, a failed compile leaves the draft only, archive rows purge by `run_id` (§9), and ROM binaries expire per the retention rule; `T-today` runs the local engine — a hosted engine is a recorded deviation, never a silent default.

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
* `../volvelle/docs/hig.md` and `../volvelle/docs/design-rules.md` — the interface canon: category model, typography, refresh hygiene, the Swiss grid discipline and layout audit (binds the §7.4 today ROM).
* RRCP `SPEC.md` (github.com/bergie/rrcp, CC0) — spool wire protocol, custody lifecycle, retention classes.
* `../uxnflo` — UxnFlo: FBP for Uxn (github.com/bergie/uxnflo, `SPEC.md` CC0-1.0; sibling checkout): the `.fbp` grammar, component manifests, kernel, and the `fbpc`/`graphc` chain — the DEFAULT authoring path for agent ROM work (§7.4, AD15). Vendored at a pinned commit like every upstream dependency; re-vendoring is a deliberate act (`utility.md` §6.6).
* `../volvelle/docs/proposals.md` — informative context only (P24 distill jobs, P23 provenance); never normative for the agent.

## 12. Decisions and assumptions

Decisions (AD#):

| # | Decision |
|---|---|
| AD1 | `SPEC.md` (repo root) is the normative owner of the agent contract. Where a Volvelle layer document and this document describe the same surface, the Volvelle document wins; conflicts are bugs in this document. |
| AD2 | Degree `128K`: strictly warmer than the platform layer (`100K`). This document cools only after the platform layer stamps and never below it. |
| AD3 | `notes/drafts/` is a shared human-review namespace: the agent writes only files it can prove it authored (frontmatter `author: agent` + `run_id`) and never overwrites or deletes a non-agent file — a write onto a non-agent file fails closed (`isError: true`), never a silent clobber. Frontmatter alone is not proof: the harness records the content hash at each agent write and re-verifies before any overwrite or delete — bytes that changed since are human edits; replay upserts to a fresh slug and rollback quarantines rather than deletes (§8.2, §9). |
| AD4 | The agent never writes `sys/annotations/` — the user annotation layer is immutable to it, including anchor repair; reanchor of the user layer stays with the host graph (`reader.md` §11.6). |
| AD5 | **Interim (removed before the stamp):** outbound correspondence stages as `notes/drafts/` records with `type: outbound` frontmatter, `status: pending-approval`; the agent never writes `mail/*/outbox/` or `chat/outbox/`. Replaced when the comms layer defines a machine-draft review contract. |
| AD6 | Agent record ids are the content-hash `m-` form: `m-<fnv1a64(work_uri + "\0" + normalize(anchor || "") + "\0" + kind + "\0" + run_id)>` — replay-stable by construction. |
| AD7 | The agent never writes `highlight` records; a pure highlight is a human reading act. Permitted kinds: `comment`, `gloss`, `claim`, `contra`, `question`, `link`, `reply`. |
| AD8 | Agent job families are exactly `agent/review`, `agent/ask`, and `agent/today` in this revision — the former `agent/briefing` digest folds into the today edition's window section (§7.4); new families are amendments of this document, never runtime extensions. |
| AD9 | **Conditional:** the interactive query channel requires the user to add the agent's published LXMF address as a contact route; absent the contact the channel is absent, not degraded. Asks are owner-authenticated: jobs from identities other than the owner's are dropped with a host-side log, never downgraded (§3 PR3); a remote-contact ask profile mounting only shareable trees is a future amendment, not a default. |
| AD10 | **Conditional (dormant):** the today ROM (`sys/app/today/today.rom`) is the planned output of each `agent/today` run (§7.1, §7.5), compiled per-run from a reviewed template plus a data include — never model-authored bytecode — through stock tooling, installed via the ordinary no-gate path, designed to the HIG and the Swiss grid discipline (`design-rules.md` §2). The former `agent/briefing` family and its ROM fold into `agent/today` and the today ROM: one daily run, one daily app, one digest path (AD8, AD22). Dormant until all §7.4 conditions hold; until then the run stages a Markdown draft instead (the v1.0 always-on compile phase, which compiled without these gates, is superseded). The today template is a supplied asset of the same reviewed class as the toolbin (§3, §6). |
| AD11 | Fetch egress is exclusively `schema: reader/fetch` spool jobs; the agent holds no network capability. The composition-and-scoping policy — grounding, the exposure rule E1′, the pinned fetch grammar (§8.1) — is the agent's own gate on what it requests; the gateway's gates (`reader.md` §9.4) remain the only network-side filter. Neither substitutes for the other. |
| AD12 | Agent durable state is host-internal, outside every ROM-visible tree; the run ledger and checkpoints never sync (INV-6). |
| AD13 | The agent's host-graph integration runs NoFlo 2.x by DEFAULT on companion hosts — the Node.js runtime the agent harness requires anyway; MicroFlo remains the constrained-device variant of the audited component set (`components.md` §1) and is never the agent integration runtime. Agent graphs use only audited components; agent-specific glue is a recorded A19 deviation restricting those graphs to NoFlo hosts. |
| AD14 | All tool execution is VM-mediated (§2, §6): the supplied toolbin and run-authored tools alike run in the host VM — never as host-side code — so neither can escalate privilege: authority lives in mounts and policy, not code. Run-authored tools execute only in scratch working directories (plus read-only grants) under a cycle budget, never installed into `sys/app/` or the toolbin; promotion to the toolbin is an ordinary reviewed amendment of this repository, never run output (INV-3). The agent gains compute without gaining egress or authority: INV-1 is inherited from the VM's policy layer. |
| AD15 | Agent ROM authoring ladder (§6): uxnflo `.fbp` graphs by DEFAULT — `fbpc` → `graphc` → kernel link, assembling through stock tooling and satisfying SD40 — with raw Uxn `.tal` as the valid fallback where a graph does not fit; the toolbin ROMs and the briefing template are authored on this ladder. The uxnflo toolchain (`fbpc`, `graphc`, kernel, component manifests) is vendored at a pinned commit; re-vendoring follows `utility.md` §6.6 as a deliberate act. The same dataflow default spans both FBP tiers: NoFlo 2.x on the host (AD13), uxnflo in the VM. |
| AD16 | Operating doctrine ships as versioned prompt assets, one per job family (§7.5), selected mechanically by the trigger's `schema:` — never model-chosen. The spec pins the per-role duties and caps; the assets' prose is implementation freedom. |
| AD17 | Research chains (§7.6): deep loops are cross-run, derivation rides ledger-matched fetch completions only — at most one follow-up per parent run (the first matching fulfillment) — and every limit — depth (DEFAULT 2), the per-run fetch budget, termination (a fetch-less run ends its branch; global URL dedup bounds cycles), chain-record integrity, cascade rollback — is enforced by the runtime, never by prompts. Follow-up jobs are enqueued by the integration graph, never requested by the model. Chains root where agent-originated fetches exist (§8.1): owner-content reviews, scholarly acquisitions, warmed domains; inbound reviews propose novel domains as `link` records whose user fulfillment never derives. Agent-side fulfillment matching uses truncated-SHA-256 fingerprints (§9) — the platform `url.tsv` fnv hash remains the platform layer's, and its collision-robustness for chain decisions is flagged there as an amendment candidate. |
| AD18 | Requester bookkeeping (§9): the agent's ledger is the authoritative who-requested-what record — spool jobs are ephemeral custody artifacts; agent fetch jobs self-identify with the standard `ref: <run_id>` header; fulfillment matching is by canonical URL hash against outstanding ledger entries; only ledger-matched (agent-originated) fetches derive chain follow-ups; user-originated fetches are never ledgered by the agent and never derive. |
| AD19 | The supplied toolbin is exactly `read.rom`, `list.rom`, `search.rom`, `write.rom`, `verify.rom`, `check.rom` (§6): prebuilt generic file-access and validation tools so runs never spend effort reinventing file mechanics or formatting rules. Bundle assets in the agent working root, mounted read-only into tool working directories — never installed into `sys/app/`, never launcher-visible, and not Volvelle's `reader.rom`/`edit.rom`, which remain user surfaces untouched. Specialized tools — annotation-aware, spool-aware — join the toolbin only as reviewed amendments of this repository. |
| AD20 | Tool-ROMs execute on the harness's own sandboxed headless VM runner (§6): a uxn5-class interpreter with device-level mount policy, access modes, and File-device semantics per the platform storage contract (`../volvelle/SPEC.md` §2.1), invoked as a short-lived child process per tool call — crash- and hang-contained, resource-capped — with no transport, network, or real-time datetime devices (the uxn5 console-transport extension is never vendored here: it would be a socket egress channel). Stock `uxncli` serves as a conformance oracle only, never the tool runtime: stock File devices have no containment, and SD40 byte-compatibility is asserted over allowed operations, not over policy denials. The runner doubles as the corpus's stock-class test runner (§10), so conformance and production cannot diverge. The child process runs under OS-level confinement where the host provides it — namespaces, seccomp or Landlock, rlimits — as defense in depth behind the device layer (DEFAULT; a host without the kernel support records the honest absence, AA4-style), and the runner's File device passes a fuzzing fixture corpus in the conformance suite (§10). |
| AD21 | Egress composition is the agent's own mechanical gate (§8): every fetch URL and every URL in agent-authored artifacts is grounded in the run's read material (the anchor-gate analogue, §5); outbound recipients resolve against `contacts/` or the ask thread; autonomous non-pinned fetches are scoped by the exposure rule E1′ — full grounded autonomy without private mounts, warmed-domain autonomy plus `link`-record proposals when a run holds both private and untrusted material, and pinned-grammar scholarly acquisitions autonomous in every fetch-capable profile. The model may follow and cite; only the harness composes. |
| AD22 | `agent/today` is the daily family (§7.1, §7.4), absorbing the former `agent/briefing` digest as its window section: one pre-wake production run per local day under a deterministic request id (`today-<YYYYMMDD>`); `edition_write` (§6 tool 8) is its exclusive verb and `T-today` (§3) its exclusive profile; its outputs are exactly one data include and one fallback draft. The today ROM compiles per-run from the reviewed template plus the hex-literal include through stock tooling, installs via the graph's delete-then-swap, and archives its include and manifest row in the agent working root (§7.4). |
| AD23 | The today ROM is self-contained (§7.4): zero content reads at runtime; the sanctioned surface is Screen + System with the `.theme` read, Datetime for the stale badge and the ambient joins, and `sys/plumb` egress with baked literals. Content is baked; joins re-express baked anchors against the single-writer ambient channel only, with pinned integer arithmetic and static-form degradation. The ROM is mute by construction — no writes, no spool route, no telemetry channel. |
| AD24 | The today subsystem learns from user marks and content-vs-content retrospection only, re-derived daily, never persisted as behavioral state; the archive is the library; repertoire, grammar, and doctrine grow together through reviewed amendments driven by at-most-weekly retrospective proposal drafts (§7.4). CE6/INV-6 hold by construction because the today ROM has no telemetry channel. |
| AD25 | Declared goals are user-authored notes at conventional paths — `notes/<year> yearly theme.md` (vault convention, lowercase; the year resolves from the edition date, never substituted from another year's file) and the declared current-projects list in `notes/Start.md` — read-only to the agent; absence is honest absence. Inferred threads bind the edition only, always labeled; promotion to a declared goal is the user's act, never an agent write. The posture mode bakes into the include, and the template orders sections by it (§7.4). |

**Platform-layer flags (this layer defers; upstream is never amended from here).** This document depends on and flags, for the platform layer's own amendment process (`utility.md` §6.6 discipline): (i) a same-site-only redirect policy for agent-originated fetches (`reader.md` §9.4); (ii) the collision-robustness of `url.tsv`'s fnv hash for derivation decisions (§9, AD17); (iii) optional gateway-side verification of `from_doc:` grounding evidence (§8.1); (iv) a fingerprint form of `from_doc:` for agent-originated jobs — note paths are private, and spool custody may relay job headers (`reader.md` §9.1); (v) `sys/context/sky` as a context file with the visibility gate applied host-side (`context.md` §4); (vi) replace-class gateway slots for space weather, satellite elements, and launch schedules beside the existing weather, tide, and hazard slots (`reader.md` §3) — the today family's dependencies (§7.4), each an honest absence until adopted.

Assumptions (AA#; provisional while the layer is unstamped):

* **AA1**: Engines are implementation freedom (§1.6): this implementation's defaults (local quantized models through the pi harness; GBNF-constrained small models on smaller nodes) are recorded in the repository README, never in this document.
* **AA2**: The harness's durable-state mechanism (this implementation: pi-durable + SQLite at `/var/lib/volvelle/agent/`) is an implementation note; the contract is checkpoint-before-continue and replay-safe tools (§6).
* **AA3**: Companion hardware classes (shore server, boat Pi, desktop) are deployment examples; the contract binds behavior, not hardware.
* **AA4**: Notification requests ride the host's notify path where a host-graph integration exists; on a host without one the agent logs completions to the ledger only — honest absence, never a fabricated alert.
* **AA5**: The `chat/outbox/` drop-file format is the comms bundle's to pin (`comms.md` §4.1); until pinned, the agent never writes it (AD5 stands).
* **AA6**: The engines inside the harness are expected to be smaller local models than general-purpose coding agents: guidance must be self-sufficient — procedural, checklisted, example-driven — because inference from principles cannot be relied on. The harness compensates structurally: prebuilt tools (§6), mechanical verb and prompt selection, work orders (§7.3), fail-closed validation; the prompt assets carry only the judgment that remains (§7.5).
