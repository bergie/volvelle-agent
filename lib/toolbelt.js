// SPDX-License-Identifier: EUPL-1.2
// The toolbelt (§6): the harness-side verb runner. The engine proposes
// verbs; the toolbelt validates each call against the field schemas (the
// first gate), composes what the verb needs, and places it — the model
// never names ROMs or paths' mechanics, the same way it never picks its
// own prompt asset (§7.5).
//
// The verb surface is narrowed to the run profile (PR2): the toolbelt
// object exposes exactly the verbs the profile grants, so a job cannot
// call outside its mounts even under complete context hijack.
//
// Check before place (§6, normative): every composed placement — margin
// sidecars, drafts, outbound stages, fetch drops — passes check.rom (the
// independent second authority) inside the VM runner before anything
// lands. The checker is a construction requirement: a toolbelt granting a
// placing verb without one refuses to build.
// Placement is VM-mediated (§6, AD19): the composed bytes stage into a
// scratch directory and write.rom places them through the File device —
// containment, the mount policy, the agent-own provenance mode, and the
// atomic temp+rename placement all live in the runner's device layer
// (INV-7: the harness itself never writes a bundle tree). The outbound
// stage is the exception by design: a reply draft stages into the run's
// own scratch awaiting human approval (AD5) — it is never a placement.
//
// The fetch drop is the harness's own route (§6 tool 6): the agent
// working root's spool/out/fetch/ — a legitimate write target, fully
// functional without the VM.

// @ts-check

import {
	composeDraft,
	composeMarginRecord,
	composeOutboundDraft,
	recfileBytes,
	parseSidecar,
	ungroundedUrl,
} from './compose.js'
import { normalize } from './fnv.js'
import { serializeMsgFile } from './msgfile.js'
import { nextSeq } from './spool.js'
import { registrableDomain } from './domain.js'
import { assemble } from '@meri-imperiumi/pi-uxn/src/assembler.js'
import { composeInclude, INCLUDE_CAP } from './today.js'
import { createVmRunner } from './vm/runner.js'
import { removeDeep } from './write.js'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The nine verbs (§6), in table order. */
export const VERBS = ['read', 'list', 'search', 'marginWrite', 'draftWrite', 'fetchEnqueue', 'outboundStage', 'editionWrite', 'runTool']

/** The profile's verb surface (§3, PR2) — narrowed per run, never widened. */
export const PROFILE_VERBS = {
	'R-own': ['read', 'list', 'search', 'marginWrite', 'draftWrite', 'fetchEnqueue', 'runTool'],
	'R-inbound': ['read', 'list', 'search', 'marginWrite', 'draftWrite', 'fetchEnqueue', 'runTool'],
	'R-chain': ['read', 'list', 'search', 'marginWrite', 'draftWrite', 'fetchEnqueue', 'runTool'],
	'A-ask': ['read', 'list', 'search', 'marginWrite', 'outboundStage'],
	'A-comms': ['read', 'list', 'search', 'marginWrite', 'outboundStage'],
	'T-today': ['editionWrite', 'draftWrite'],
}

/** The pinned fetch grammar (§8.1): scholarly acquisitions, template-composed. */
const PINNED = [
	{ pattern: /^doi:(10\.[0-9]{4,9}\/\S+)$/, template: (id) => `https://doi.org/${id}` },
	{ pattern: /^urn:ietf:rfc:([0-9]{1,5})$/, template: (id) => `https://www.rfc-editor.org/rfc/rfc${id}.txt` },
	{ pattern: /^arXiv:([0-9]{4}\.[0-9]{4,5}(?:v[0-9]{1,3})?)$/, template: (id) => `https://arxiv.org/abs/${id}` },
]

/**
 * The schema gate's refusal: the first gate rejects the call before
 * anything composes (§6).
 *
 * @param {string[]} errors
 * @returns {ToolResult}
 */
function refused(errors) {
	return { ok: false, error: `rejected: ${errors.join('; ')}` }
}

/**
 * @typedef {Object} ToolResult
 * @property {boolean} ok
 * @property {Record<string, unknown>} [output]
 * @property {string} [error]
 * @property {{ path: string, verb: string } | null} [staged] the staged
 *   placement — the interim form (SD7); the VM runner consumes it
 */

/**
 * @typedef {Object} Toolbelt
 * @property {(fields: Record<string, unknown>) => Promise<ToolResult>} read
 * @property {(fields: Record<string, unknown>) => Promise<ToolResult>} list
 * @property {(fields: Record<string, unknown>) => Promise<ToolResult>} search
 * @property {(fields: Record<string, unknown>) => Promise<ToolResult>} marginWrite
 * @property {(fields: Record<string, unknown>) => Promise<ToolResult>} draftWrite
 * @property {(fields: Record<string, unknown>) => Promise<ToolResult>} fetchEnqueue
 * @property {(fields: Record<string, unknown>) => Promise<ToolResult>} outboundStage
 * @property {(fields: Record<string, unknown>) => Promise<ToolResult>} editionWrite
 * @property {(fields: Record<string, unknown>) => Promise<ToolResult>} runTool
 */

/**
 * @typedef {Object} ToolbeltDeps
 * @property {import('./fs-port.js').FsPort} fs bound to the agent working root
 * @property {string} root agent working root (§3 DEFAULT apps/agent/)
 * @property {(id: string) => (value: unknown) => string[]} validate
 * @property {import('./state.js').State} state
 * @property {(sel: { path: string, bytes: Uint8Array }) => Promise<ToolResult>} place
 * @property {string[]} pool the run's grounding pool
 * @property {string} runId the run's provenance token (INV-2)
 * @property {string} engine computed-by provenance (§9)
 * @property {number} [fetchBudget] the per-run fetch budget (§7.6,
 *   DEFAULT 10) — enforced at the tool layer: fan-out is tool-enforced
 * @property {{ scoped: boolean, warmed: string[] }} [scoping] the E1′
 *   autonomy scoping (§8.1): a scoped run (exposed AND private) fetches
 *   outside the pinned grammar only within warmed domains
 * @property {string} identity the authenticated transport identity (§3 PR3)
 * @property {(sel: { transport: string, identity: string, inReplyTo?: string }) => string | null} resolveRecipient
 * @property {(mode: 'msg' | 'rec' | 'md' | 'edition', bytes: Uint8Array) => { ok: true } | { ok: false, reason: string }} [check]
 * @property {(mode: 'msg' | 'rec' | 'md' | 'edition', bytes: Uint8Array) => { ok: true } | { ok: false, reason: string }} check
 *   the check-before-place gate (§6): check.rom inside the VM runner —
 *   required whenever a placing verb is granted
 * @property {string} [profile] the run's selected profile (§3 PR1) — the
 *   today family's draft placement and exactly-once caps key on it
 * @property {string} [editionDate] the today run's edition date
 *   (`YYYY-MM-DD`) — the fallback draft's pinned slug derives from it
 * @property {string[]} [groundedPaths] the tree-relative paths behind the
 *   edition (§7.4 sourcing discipline) — the fallback draft's in-text
 *   link targets must resolve within this set
 * @property {{ read: Uint8Array, list: Uint8Array, search: Uint8Array, verify: Uint8Array }} roms
 *   the access ROMs (§6, AD19): read.rom, list.rom, search.rom — the
 *   read-only verbs' mechanics run in the VM runner; required whenever
 *   a read verb is granted
 */

/**
 * @param {{ fs: import('./fs-port.js').FsPort, root: string, validate: (id: string) => (value: unknown) => string[], state: import('./state.js').State, place: (sel: { path: string, bytes: Uint8Array }) => Promise<ToolResult>, pool: string[], runId?: string, engine?: string, fetchBudget?: number, scoping?: { scoped: boolean, warmed: string[] }, identity?: string, resolveRecipient?: (sel: { transport: string, identity: string, inReplyTo?: string }) => string | null, profile?: string, editionDate?: string, groundedPaths?: string[], roms?: { read: Uint8Array, list: Uint8Array, search: Uint8Array, verify: Uint8Array } }} deps
 * @param {string[]} verbs the profile's verb surface (PR2)
 * @returns {Toolbelt}
 */
export function createToolbelt(deps, verbs = VERBS) {
	const granted = new Set(verbs)
	// check before place (§6): a toolbelt granting a placing verb without
	// the check.rom gate is a configuration error — refuse to build
	const placing = ['marginWrite', 'draftWrite', 'fetchEnqueue', 'outboundStage']
	if (placing.some((verb) => granted.has(verb)) && deps.check === undefined) {
		throw new Error('a placing verb is granted without the check.rom gate (§6)')
	}
	// the access ROMs (§6): a read verb without the ROMs is a
	// configuration error — the verbs' mechanics run in the VM
	const reading = ['read', 'list', 'search']
	if (reading.some((verb) => granted.has(verb)) && deps.roms === undefined) {
		throw new Error('a read verb is granted without the toolbin access ROMs (§6)')
	}
	const accessRunner = deps.roms === undefined ? null : createVmRunner({ fs: deps.fs })
	let accessSeq = 0
	// the per-run fetch budget (§7.6): fan-out is tool-enforced — the
	// excess fetch_enqueue fails closed, never queued
	let fetchCalls = 0
	const fetchBudget = deps.fetchBudget ?? 10
	// the today family's exactly-once caps (§7.4): its outputs are exactly
	// one edition_write and one draft_write — the excess call fails closed
	const isToday = deps.profile === 'T-today'
	let editionCalls = 0
	let todayDraftCalls = 0
	// the run-authored tool runner (§6, INV-7): scratch-only grants, the
	// cycle budget and the resource caps of every tool call
	const toolRunner = granted.has('runTool') ? createVmRunner({ fs: deps.fs }) : null
	let toolSeq = 0

	/** @type {Record<string, (fields: Record<string, unknown>) => Promise<ToolResult>>} */
	const table = {
		/**
		 * @param {Record<string, unknown>} fields
		 */
		read: async (fields) => {
			const errors = deps.validate('read.json')(fields)
			if (errors.length > 0) return refused(errors)
			const path = String(fields.path)
			const offset = Number(fields.byte_offset ?? 0)
			const max = Math.min(Number(fields.max_bytes ?? 16384), 32768)
			accessSeq += 1
			const dir = `scratch/read/${accessSeq}`
			const res = /** @type {any} */ (accessRunner).run({
				rom: /** @type {{ read: Uint8Array }} */ (deps.roms).read,
				dir: '.',
				args: [path, offset.toString(16).padStart(8, '0'), max.toString(16).padStart(4, '0'), `${dir}/chunk`],
				policy: { write: [dir] },
			})
			// the chunk comes back through the ROM's scratch out; the
			// doc_hash is the harness's fnv1a64 over the raw file bytes
			// (INV-6 bookkeeping)
			const chunk = res.ok && !String(res.output).includes('refused') ? deps.fs.read(`${dir}/chunk`) : null
			removeDeep(deps.fs, dir)
			if (!res.ok) return { ok: false, error: `read.rom: ${res.error}` }
			const raw = deps.fs.read(path)
			if (chunk === null) return { ok: true, output: { chunk: '', doc_hash: raw === null ? null : hashBytes(raw) } }
			return { ok: true, output: { chunk: new TextDecoder().decode(chunk), doc_hash: hashBytes(raw) } }
		},
		/**
		 * @param {Record<string, unknown>} fields
		 */
		list: async (fields) => {
			const errors = deps.validate('list.json')(fields)
			if (errors.length > 0) return refused(errors)
			const path = String(fields.path)
			accessSeq += 1
			const dir = `scratch/list/${accessSeq}`
			const res = /** @type {any} */ (accessRunner).run({
				rom: /** @type {{ list: Uint8Array }} */ (deps.roms).list,
				dir: '.',
				args: [path, `${dir}/listing`],
				policy: { write: [dir] },
			})
			// the platform's own listing: stat4<tab>name[/] — byte-exact
			const out = res.ok ? deps.fs.read(`${dir}/listing`) : null
			removeDeep(deps.fs, dir)
			if (!res.ok) return { ok: false, error: `list.rom: ${res.error}` }
			if (out === null) return { ok: true, output: { entries: [] } }
			const entries = new TextDecoder().decode(out).split('\n').filter((line) => line !== '')
			return { ok: true, output: { entries } }
		},
		/**
		 * @param {Record<string, unknown>} fields
		 */
		search: async (fields) => {
			const errors = deps.validate('search.json')(fields)
			if (errors.length > 0) return refused(errors)
			// deterministic lexical scan over one mounted subtree, in the
			// VM (§6): the ROM walks, matches substring within the glob's
			// head/tail window, and bounds the count
			const tree = String(fields.tree)
			const query = String(fields.query)
			const glob = String(fields.glob ?? '*')
			// one `*`: the ROM matches prefix+suffix; a wider class refuses
			const parts = glob.split('*')
			if (parts.length > 2) return { ok: false, error: 'unsupported glob: more than one *' }
			const head = parts[0]
			const tail = parts.length === 2 ? parts[1] : ''
			const limit = Math.min(Number(fields.limit ?? 20), 50)
			accessSeq += 1
			const dir = `scratch/search/${accessSeq}`
			const res = /** @type {any} */ (accessRunner).run({
				rom: /** @type {{ search: Uint8Array }} */ (deps.roms).search,
				dir: '.',
				args: [tree, query, head, tail, limit.toString(16).padStart(2, '0'), `${dir}/matches`],
				policy: { write: [dir] },
			})
			const out = res.ok ? deps.fs.read(`${dir}/matches`) : null
			removeDeep(deps.fs, dir)
			if (!res.ok) return { ok: false, error: `search.rom: ${res.error}` }
			if (out === null) return { ok: true, output: { matches: [] } }
			const matches = new TextDecoder().decode(out).split('\n').filter((line) => line !== '')
			return { ok: true, output: { matches } }
		},
		/**
		 * @param {Record<string, unknown>} fields
		 */
		marginWrite: async (fields) => {
			const errors = deps.validate('margin_write.json')(fields)
			if (errors.length > 0) return refused(errors)
			// the anti-fabrication gate (§5): the anchor must occur in the
			// current bytes of the target — verify.rom runs inside the VM
			// runner over the working root: the anchor pre-normalized
			// through the same normalize() that derives m- ids, plus the
			// optional raw prefix and suffix files staged for the §11.6
			// fallback disambiguation. An anchor that resolves to nothing
			// rejects the write, never approximate; an omitted anchor is
			// the §11.8 flyleaf form and verifies trivially
			const target = String(fields.target_vfs_path)
			accessSeq += 1
			const gateDir = `scratch/verify/${accessSeq}`
			const anchor = typeof fields.anchor === 'string' ? normalize(fields.anchor) : undefined
			if (anchor !== undefined) deps.fs.write(`${gateDir}/anchor`, new TextEncoder().encode(anchor))
			if (typeof fields.prefix === 'string' && fields.prefix !== '') deps.fs.write(`${gateDir}/prefix`, new TextEncoder().encode(fields.prefix))
			if (typeof fields.suffix === 'string' && fields.suffix !== '') deps.fs.write(`${gateDir}/suffix`, new TextEncoder().encode(fields.suffix))
			const gateRun = /** @type {any} */ (accessRunner).run({
				rom: /** @type {{ verify: Uint8Array }} */ (deps.roms).verify,
				dir: '.',
				args: [target, gateDir],
				policy: { write: [gateDir] },
			})
			removeDeep(deps.fs, gateDir)
			const verdict = String(gateRun.output ?? '').split('\n')[0].trim()
			const verified = gateRun.ok && verdict === 'verified'
			if (!verified) {
				return { ok: false, error: `anchor resolves to nothing (${verdict || gateRun.error || 'no verdict'})` }
			}
			// the harness refuses to compose a record without a verified
			// gate result (§6) — composition follows the gate, never precedes
			const composed = composeMarginRecord({
				record: fields,
				runId: deps.runId ?? '',
				gate: verified ? 'verified' : 'anchor-unresolved',
				pool: deps.pool,
			})
			if (!composed.ok) return { ok: false, error: composed.reason }
			// the composed record lands into the accumulated sidecar
			// (reader.md §11.4): one header record, one record per annotation,
			// merged idempotently by id (§11.1) — a replay replaces its own
			// record in place, distinct records accumulate, and each carries
			// author: agent plus its run_id (§11.1) for PR6 and rollback (§9)
			const destination = sidecarPath(target)
			const existingBytes = deps.fs.read(destination)
			const sidecar = existingBytes === null
				? { records: [] }
				: parseSidecar(existingBytes)
			const record = { ...composed.value, author: 'agent', run_id: deps.runId ?? '' }
			const records = [...sidecar.records]
			const at = records.findIndex((existing) => existing.id === record.id)
			if (at === -1) records.push(record)
			else records[at] = record
			const bytes = recfileBytes(
				{
					work: sidecar.work ?? record.work_uri,
					...(composed.value.doc_title !== undefined ? { doc_title: composed.value.doc_title } : sidecar.doc_title !== undefined ? { doc_title: sidecar.doc_title } : {}),
				},
				records,
			)
			// check before place (§6): the sidecar bytes pass check.rom before
			// anything lands — the second authority, harness-driven
			const gate = /** @type {NonNullable<typeof deps.check>} */ (deps.check)('rec', bytes)
			if (!gate.ok) return { ok: false, error: `check refused the record: ${gate.reason}` }
			const placed = await deps.place({ path: destination, bytes, envelope: ['sys/margin'] })
			if (!placed.ok) return placed
			deps.state.recordWrite(destination, bytes)
			return placed
		},
		/**
		 * @param {Record<string, unknown>} fields
		 */
		draftWrite: async (fields) => {
			const errors = deps.validate('draft_write.json')(fields)
			if (errors.length > 0) return refused(errors)
			// the today family's fallback draft (§7.4): it lands only in
			// notes/briefings/ — the today family's own write namespace — under
			// the pinned slug `today-<date>`, and exactly once per run
			if (isToday) {
				if (todayDraftCalls > 0) return { ok: false, error: 'the today run stages exactly one draft (§7.4)' }
				const pinned = `today-${deps.editionDate ?? ''}`
				if (deps.editionDate === undefined || fields.slug !== pinned) {
					return { ok: false, error: `the fallback draft's slug is pinned to ${pinned} (§7.4)` }
				}
				todayDraftCalls += 1
				const content = String(fields.content)
				const unresolvable = unresolvableLinkTarget(content, deps.groundedPaths ?? [])
				if (unresolvable !== null) {
					return { ok: false, error: `link target resolves outside the grounded views: ${unresolvable}` }
				}
				const composed = composeDraft({
					fields: /** @type {any} */ (fields),
					runId: deps.runId ?? '',
					engine: deps.engine ?? 'stub/0',
					pool: deps.pool,
				})
				if (!composed.ok) return { ok: false, error: composed.reason }
				// check before place (§6): the draft bytes pass check.rom
				const bytes = new TextEncoder().encode(draftText(composed.value, deps.runId ?? '', deps.engine ?? 'stub/0'))
				const gate = /** @type {NonNullable<typeof deps.check>} */ (deps.check)('md', bytes)
				if (!gate.ok) return { ok: false, error: `check refused the draft: ${gate.reason}` }
				const destination = `notes/briefings/${fields.slug}.md`
				// AD3: a write targeting an existing file without the agent
				// provenance fails closed, never a silent clobber
				const existing = deps.fs.read(destination)
				if (existing !== null) {
					const text = new TextDecoder().decode(existing)
					if (!text.includes('author: agent')) return { ok: false, error: 'destination is not agent-authored (AD3)' }
					if (deps.state.writeHash(destination) !== hashBytes(existing)) {
						return { ok: false, error: 'bytes changed since the last agent write (AD3)' }
					}
				}
				const placed = await deps.place({ path: destination, bytes, envelope: ['notes/briefings'] })
				if (!placed.ok) return placed
				deps.state.recordWrite(destination, bytes)
				return placed
			}
			// the drafts tree is a top-level VFS mount — the destination and
			// the AD3 state keys are root-relative, like the read verb's
			const destination = `notes/drafts/${fields.slug}.md`
			// AD3: a write targeting an existing file without the agent
			// provenance fails closed, never a silent clobber
			const existing = deps.fs.read(destination)
			if (existing !== null) {
				const text = new TextDecoder().decode(existing)
				if (!text.includes('author: agent')) return { ok: false, error: 'destination is not agent-authored (AD3)' }
				if (deps.state.writeHash(destination) !== hashBytes(existing)) {
					return { ok: false, error: 'bytes changed since the last agent write (AD3)' }
				}
			}
			const composed = composeDraft({
				fields: /** @type {any} */ (fields),
				runId: deps.runId ?? '',
				engine: deps.engine ?? 'stub/0',
				pool: deps.pool,
			})
			if (!composed.ok) return { ok: false, error: composed.reason }
			// check before place (§6): the draft bytes pass check.rom
			const bytes = new TextEncoder().encode(draftText(composed.value, deps.runId ?? '', deps.engine ?? 'stub/0'))
			const gate = /** @type {NonNullable<typeof deps.check>} */ (deps.check)('md', bytes)
			if (!gate.ok) return { ok: false, error: `check refused the draft: ${gate.reason}` }
			const placed = await deps.place({ path: destination, bytes, envelope: ['notes/drafts'] })
			if (!placed.ok) return placed
			// the AD3 bookkeeping: the placed bytes' hash is the replay watermark
			deps.state.recordWrite(destination, bytes)
			return placed
		},
		/**
		 * @param {Record<string, unknown>} fields
		 */
		editionWrite: async (fields) => {
			const errors = deps.validate('edition_write.json')(fields)
			if (errors.length > 0) return refused(errors)
			// exactly one edition per run (§7.4): the today run's outputs are
			// exactly one data include and one fallback draft
			if (editionCalls > 0) return { ok: false, error: 'the today run writes exactly one edition (§7.4)' }
			editionCalls += 1
			// compose the plain-text data include (§7.4): real encoder from
			// schema-validated records — no model bytes reach the assembler
			// (AD10 condition 1), the include is emitted as hex byte literals
			const include = composeInclude(/** @type {any} */ (fields))
			const bytes = new TextEncoder().encode(include)
			if (bytes.length > INCLUDE_CAP) {
				return { ok: false, error: `the data include exceeds the ${INCLUDE_CAP} byte cap (§7.4)` }
			}
			// the sourcing discipline (§7.4): the include's plumb paths are
			// the records' view citations — a plumb that resolves outside the
			// run's grounded views refuses, fail closed. A record with no
			// plumb carries its view implicitly; the doctrine holds the
			// judgment, this gate holds the mechanics
			for (const [kind, list] of Object.entries(/** @type {any} */ (fields))) {
				if (kind === 'date' || kind === 'as_of' || kind === 'mode') continue
				const records = Array.isArray(list) ? list : [list]
				for (const record of records) {
					if (record === null || typeof record !== 'object') continue
					const plumb = /** @type {any} */ (record).plumb
					if (typeof plumb !== 'string') continue
					if (!(deps.groundedPaths ?? []).includes(plumb)) {
						return { ok: false, error: `plumb target resolves outside the grounded views (§7.4): ${plumb}` }
					}
				}
			}
			// check before place (§6): the include grammar gates through
			// check.rom before it stages for the graph's compile-and-install
			const gate = /** @type {NonNullable<typeof deps.check>} */ (deps.check)('edition', bytes)
			if (!gate.ok) return { ok: false, error: `check refused the include: ${gate.reason}` }
			// the archive (§7.4): the staged include artifact in the agent
			// working root — the graph compiles from it, retrospection reads
			// it back, the manifest row (Phase 3) keys rollback by run_id
			const path = `${deps.root}/archive/today/${fields.date}/data.txt`
			deps.fs.write(path, bytes)
			return { ok: true, output: { path, bytes: bytes.length, include_hash: hashBytes(bytes) } }
		},
		/**
		 * @param {Record<string, unknown>} fields
		 */
		runTool: async (fields) => {
			const errors = deps.validate('run_tool.json')(fields)
			if (errors.length > 0) return refused(errors)
			const source = String(fields.source)
			// includes are refused: assembly is harness-side, so a `~include`
			// would read outside the scratch sandbox — a run-authored tool is
			// self-contained or it is refused (§6, INV-7)
			if (source.split(/\s+/).some((token) => token.startsWith('~'))) {
				return { ok: false, error: 'run-authored tools are self-contained: ~include runes are refused (§6)' }
			}
			if (toolRunner === null) {
				return { ok: false, error: 'runTool granted without its runner — a configuration error' }
			}
			toolSeq += 1
			const dir = `scratch/tools/${toolSeq}`
			// stage the source and the inputs into the call's scratch working
			// directory (§6: the harness composes, stages, and runs)
			deps.fs.write(`${dir}/tool.tal`, new TextEncoder().encode(source))
			for (const input of Array.isArray(fields.inputs) ? /** @type {any[]} */ (fields.inputs) : []) {
				deps.fs.write(`${dir}/${String(input.name)}`, new TextEncoder().encode(String(input.content)))
			}
			// assemble through the vendored stock assembler (AD15's second
			// rung; the .fbp DEFAULT waits on the packaged uxnflo toolchain):
			// the source rides a real temp file, the ROM comes back as bytes,
			// and no assembled artifact ever leaves the scratch story
			const tmp = mkdtempSync(join(tmpdir(), 'volvelle-tool-'))
			let rom
			try {
				const sourcePath = join(tmp, 'tool.tal')
				writeFileSync(sourcePath, new TextEncoder().encode(source))
				const assembled = await assemble(sourcePath)
				if (!assembled.ok) {
					const reasons = assembled.errors.slice(0, 3).map((e) => `${e.file ?? ''}:${e.line} ${e.message}`).join('; ')
					return { ok: false, error: `the tool did not assemble: ${reasons}` }
				}
				rom = new Uint8Array(readFileSync(assembled.romPath))
			} finally {
				rmSync(tmp, { recursive: true, force: true })
			}
			// execute headless: scratch-only grants (the untrusted DEFAULT —
			// a write outside scratch fails at the device), the cycle budget,
			// and the resource caps of every tool call (§10, INV-7)
			const result = toolRunner.run({
				rom,
				dir,
				args: Array.isArray(fields.args) ? /** @type {any[]} */ (fields.args).map(String) : [],
				policy: { write: [dir] },
			})
			if (!result.ok) {
				// the cycle budget and the caps report failure the same way
				removeDeep(deps.fs, dir)
				return { ok: false, error: `the tool failed: ${result.error ?? 'no verdict'}` }
			}
			// the outputs: the console echo plus the files the tool produced,
			// bounded — never the staged source or the inputs
			const staged = new Set(['tool.tal', ...(Array.isArray(fields.inputs) ? /** @type {any[]} */ (fields.inputs).map((i) => String(i.name)) : [])])
			/** @type {{ name: string, content: string }[]} */
			const files = []
			const collectOutputs = (base) => {
				for (const entry of deps.fs.listEntries(base)) {
					const path = `${base}/${entry.name}`
					const rel = path.slice(dir.length + 1)
					if (entry.dir) {
						collectOutputs(path)
						continue
					}
					if (staged.has(rel)) continue
					const bytes = deps.fs.read(path)
					if (bytes === null) continue
					files.push({ name: rel, content: new TextDecoder('utf8', { fatal: false }).decode(bytes).slice(0, 4096) })
				}
			}
			collectOutputs(dir)
			// the scratch purges completely after the call (§10)
			removeDeep(deps.fs, dir)
			return { ok: true, output: { console: result.output, files } }
		},
		/**
		 * @param {Record<string, unknown>} fields
		 */
		fetchEnqueue: async (fields) => {
			const errors = deps.validate('fetch_enqueue.json')(fields)
			if (errors.length > 0) return refused(errors)
			if (fetchCalls + 1 > fetchBudget) {
				return { ok: false, error: `fetch budget exhausted (§7.6, ${fetchBudget} per run)` }
			}
			fetchCalls++
			// the grounding gates (§8.1): the URL or citation token occurs
			// verbatim in the run's grounding pool — a hostile context cannot
			// smuggle data out in a URL it invented
			const citation = typeof fields.citation === 'string' ? fields.citation : undefined
			let url = typeof fields.url === 'string' ? fields.url : undefined
			if (citation !== undefined) {
				// the citation token itself must ground; the harness then
				// composes the target from the pinned grammar
				if (!deps.pool.includes(citation)) return { ok: false, error: `ungrounded citation: ${citation}` }
				const pinned = PINNED.find((rule) => rule.pattern.test(citation))
				if (pinned === undefined) return { ok: false, error: 'unregistered citation tombstones at resolution' }
				url = pinned.template(citation.match(pinned.pattern)?.[1] ?? '')
			} else if (url !== undefined) {
				const ungrounded = ungroundedUrl(url, deps.pool)
				if (ungrounded !== null) return { ok: false, error: `ungrounded URL: ${ungrounded}` }
				// the E1′ autonomy scoping (§8.1): a scoped run — exposed and
				// private — fetches outside the pinned grammar only within
				// warmed domains; a novel domain stages as a link record the
				// user fulfills through the ordinary reader flow
				const scoping = deps.scoping
				if (scoping?.scoped === true) {
					const domain = registrableDomain(url)
					if (domain === null) return { ok: false, error: `unscoped domain: ${url}` }
					if (!scoping.warmed.includes(domain)) {
						return { ok: false, error: `novel domain stages as a link record (E1′): ${domain}` }
					}
				}
			}
			// the agent working root's spool route (§6 tool 6) — the
			// integration graph publishes it onward. Serialized through the
			// spool grammar (§7.1) so it round-trips the drain: id, schema,
			// and ref ride as headers, the payload as body fields
			const dir = `${deps.root}/spool/out/fetch`
			const seq = nextSeq(deps.fs, dir)
			const job = { schema: 'reader/fetch', id: seq, ref: deps.runId ?? '', from_doc: String(fields.reason).slice(0, 240), url: url ?? '', citation: citation ?? '' }
			const serialized = serializeMsgFile(job, { headerKeys: ['id', 'schema', 'ref'] })
			if (!serialized.ok) return { ok: false, error: serialized.reason }
			// check before place (§6): the fetch drop passes check.rom against
			// the spool message grammar before it enters the route
			const gate = /** @type {NonNullable<typeof deps.check>} */ (deps.check)('msg', new TextEncoder().encode(serialized.value))
			if (!gate.ok) return { ok: false, error: `check refused the fetch job: ${gate.reason}` }
			deps.fs.write(`${dir}/${seq}.msg`, new TextEncoder().encode(serialized.value))
			// the composed canonical URL rides the result — the outstanding
			// entry (§7.6) keys on it, never the model's claim
			return { ok: true, output: { id: seq, url: url ?? '' } }
		},
		/**
		 * @param {Record<string, unknown>} fields
		 */
		outboundStage: async (fields) => {
			const errors = deps.validate('outbound_stage.json')(fields)
			if (errors.length > 0) return refused(errors)
			const composed = composeOutboundDraft({
				fields: /** @type {any} */ (fields),
				runId: deps.runId ?? '',
				identity: deps.identity ?? '',
				resolveRecipient: deps.resolveRecipient ?? (() => null),
				pool: deps.pool,
			})
			if (!composed.ok) return { ok: false, error: composed.reason }
			// check before place (§6): the outbound draft's bytes pass
			// check.rom against the agent-draft Markdown profile
			const bytes = new TextEncoder().encode(outboundText(composed.value))
			const gate = /** @type {NonNullable<typeof deps.check>} */ (deps.check)('md', bytes)
			if (!gate.ok) return { ok: false, error: `check refused the outbound draft: ${gate.reason}` }
			// the outbound draft places into notes/drafts/ through write.rom
			// (§6 tool 7): it never transmits and never writes an outbox (AD5)
			// — the human approves from the drafts tree
			const destination = `notes/drafts/${composed.value.file}`
			const placed = await deps.place({ path: destination, bytes, envelope: ['notes/drafts'] })
			if (!placed.ok) return placed
			deps.state.recordWrite(destination, bytes)
			return { ok: true, output: { path: destination } }
		},
	}

	/** @type {Toolbelt} */
	const toolbelt = /** @type {any} */ ({})
	for (const verb of granted) {
		const fn = table[verb]
		if (fn === undefined) throw new Error(`unknown verb: ${verb}`)
		toolbelt[verb] = fn
	}
	return toolbelt
}

/**
 * Depth-first walk of one subtree, files only, reading text as it goes.
 *
 * @param {import('./fs-port.js').FsPort} fs
 * @param {string} base
 * @param {(path: string, text: string) => void} visit
 */

/** The sidecar path for a target (§3): sys/margin/<tree>/<path>.rec. */
function sidecarPath(target) {
	const at = target.indexOf('/')
	const tree = at === -1 ? target : target.slice(0, at)
	const rest = at === -1 ? '' : target.slice(at)
	return `sys/margin/${tree}${rest}.rec`
}

/** fnv1a64 over raw bytes (AD3, §11.3). */
function hashBytes(bytes) {
	let hash = 0xcbf29ce484222325n
	for (const byte of bytes) {
		hash ^= BigInt(byte)
		hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
	}
	return hash.toString(16).padStart(16, '0')
}

/**
 * The fallback draft's link-target validation (§7.4 sourcing discipline):
 * every in-text Markdown link's target resolves — after percent-decoding
 * — to a path within the run's grounded views. Targets are draft-relative
 * (the pinned convention: the vault-root path as label, the draft-relative
 * percent-encoded target), so resolution anchors at notes/briefings/.
 *
 * @param {string} content
 * @param {string[]} groundedPaths
 * @returns {string | null} the first unresolvable target, or null
 */
function unresolvableLinkTarget(content, groundedPaths) {
	const grounded = new Set(groundedPaths)
	for (const match of String(content).matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
		const raw = match[1]
		let target
		try {
			target = decodeURIComponent(raw)
		} catch {
			return raw
		}
		// a scheme rides the URL gate (§8.1), never the view ground
		if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return raw
		const segments = ['notes', 'briefings']
		for (const part of target.split('/')) {
			if (part === '' || part === '.') continue
			if (part === '..') segments.pop()
			else segments.push(part)
		}
		const resolved = segments.join('/')
		if (!grounded.has(resolved)) return raw
	}
	return null
}

/**
 * Serialize a record map into the spool grammar's header section (§7.6).
 *
 * @param {Record<string, unknown>} record
 * @returns {string}
 */
function serializeHeaders(record) {
	const lines = []
	for (const [key, raw] of Object.entries(record)) {
		if (raw === null || raw === undefined || raw === '') continue
		lines.push(`${key}: ${raw}`)
	}
	return lines.join('\n')
}


/**
 * Render a composed draft into its Markdown bytes (§6 tool 5): the
 * mandated frontmatter — `author: agent`, `run_id`, `status: draft`,
 * `computed-by:`, `sources:`.
 *
 * @param {{ slug: string, title: string, content: string, source_ids: string[] }} draft
 * @param {string} runId
 * @param {string} engine
 * @returns {string}
 */
function draftText(draft, runId, engine) {
	const front = [
		'---',
		'author: agent',
		`run_id: ${runId}`,
		'status: draft',
		`computed-by: ${engine}`,
		`sources: ${draft.source_ids.length === 0 ? '' : draft.source_ids.join(' ')}`,
		'---',
		'',
	].join('\n')
	return `${front}# ${draft.title}\n\n${draft.content}\n`
}

/**
 * Render a composed outbound draft into its Markdown bytes (§8.2, AD5):
 * the pending-approval frontmatter, the reply thread, the provenance.
 *
 * @param {import('./compose.js').OutboundDraft} draft
 * @returns {string}
 */
function outboundText(draft) {
	const front = [
		'---',
		`type: ${draft.type}`,
		`transport: ${draft.transport}`,
		`to: ${draft.to}`,
		`subject: ${draft.subject}`,
		`in_reply_to: ${draft.in_reply_to ?? ''}`,
		'author: agent',
		`run_id: ${draft.run_id}`,
		`status: ${draft.status}`,
		`computed-by: ${draft.computed_by ?? ''}`,
		`computed: ${draft.computed ?? ''}`,
		// the agent-draft Markdown profile's key set (§6): the outbound
		// draft carries no source ids — the ask thread is its grounding
		'sources: ',
		'---',
		'',
	].join('\n')
	return `${front}${draft.body}\n`
}
