// SPDX-License-Identifier: EUPL-1.2
// Deterministic rollback (SPEC.md §9): every agent artifact carries
// run_id — sidecar records in sys/margin/, draft frontmatter in
// notes/drafts/ — so all output of a faulty run or tainted input batch
// purges by exactly run_id = <id>, atomically, without touching user
// notes, user annotations, shared marginalia, or source texts. Purging a
// root cascades across its derived runs via the ledger's parent pointers
// (§7.6): a poisoned research episode reverses as a unit.
//
// The destructive half executes inside the sandboxed VM runner (AD20):
// the harness classifies the run's artifacts (the ledger and the AD3
// content hashes are host-internal, outside every ROM-visible tree),
// preserves the bytes of human-edited artifacts into the state root's
// quarantine (host-internal, never synced — INV-6), then hands the
// toolbin's purge.rom a plan of paths; the ROM deletes each through the
// File device and reports what it did. A purge.rom fault aborts the
// rollback — the plan is recomputable, and a re-run sees only what
// survived (already-purged files drop out of the walk).
//
// Artifacts whose bytes no longer match the content hash recorded at the
// agent's last write (AD3) quarantine instead of deleting — human edits
// are never destroyed by rollback — and the quarantine is reported.

// @ts-check

import { appendRow, readRows } from './ledger.js'
import { parseRecFile } from './collect.js'
import { recfileBytes, parseSidecar } from './compose.js'
import { fnv1a64Bytes } from './fnv.js'
import { createVmRunner } from './vm/runner.js'

/**
 * @param {string} text
 * @returns {string | null}
 */
function draftRunId(text) {
	const at = text.indexOf('---\n')
	if (at !== 0) return null
	const end = text.indexOf('\n---', 4)
	if (end === -1) return null
	const match = /^run_id: (.+)$/m.exec(text.slice(4, end))
	return match === null ? null : match[1]
}

/**
 * The run's chain: the run id plus every derived run transitively (the
 * ledger's parent pointers, §7.6).
 *
 * @param {string} runId
 * @param {Record<string, string | number>[]} rows
 * @returns {string[]}
 */
export function chainOf(runId, rows) {
	/** @type {Set<string>} */
	const ids = new Set([runId])
	let grew = true
	while (grew) {
		grew = false
		for (const row of rows) {
			if (typeof row.parent_run_id === 'string' && ids.has(row.parent_run_id) && !ids.has(row.run_id)) {
				ids.add(row.run_id)
				grew = true
			}
		}
	}
	return [...ids]
}

/**
 * Purge one run's chain. Returns the report; the caller appends the
 * ledger row. The deletion runs inside the VM runner through the
 * toolbin's purge.rom — the harness classifies, the ROM disposes.
 *
 * @param {{ fs: import('./fs-port.js').FsPort, state: import('./state.js').State, stateFs: import('./fs-port.js').FsPort, ledgerPath: string, runId: string, rom: Uint8Array, writeRom?: Uint8Array, quarantineDir?: string, planPath?: string, log?: (line: string) => void }} deps
 * @returns {{ chain: string[], purged: string[], quarantined: string[], revised: string[] }}
 */
export function rollback(deps) {
	const { fs, state, stateFs, ledgerPath, runId, rom } = deps
	const log = deps.log ?? (() => {})
	const rows = readRows(stateFs, ledgerPath)
	const chain = chainOf(runId, rows)
	const known = rows.some((row) => row.run_id === runId)
	if (!known) {
		throw new Error(`rollback: ${runId} is not in the ledger`)
	}
	if (rom === undefined) {
		throw new Error('rollback: no purge.rom wired — the purge runs inside the VM runner (§9, AD20)')
	}
	const chainSet = new Set(chain)
	/** @type {string[]} */
	const purged = []
	/** @type {string[]} */
	const quarantined = []
	/** @type {string[]} */
	const revised = []
	/** @type {{ path: string, bytes: Uint8Array }[]} */
	const surgeries = []
	const quarantineDir = deps.quarantineDir ?? 'quarantine'
	// record-level revision runs write.rom over the surviving records
	// (§9): the accumulated sidecar (reader.md §11.4) holds records from
	// many runs, so a chain purge must revise, not clobber
	const writer = deps.writeRom === undefined ? null : createVmRunner({ fs })
	let revisionSeq = 0

	// margin sidecars (sys/margin/**): the accumulated sidecar holds
	// records from many runs (reader.md §11.4) — a chain purge revises
	// the file when sibling records survive, purges whole only when the
	// chain owns every record. Human edits quarantine instead (AD3)
	for (const path of listDeep(fs, 'sys/margin')) {
		if (!path.endsWith('.rec')) continue
		const records = parseRecFile(fs, path)
		// pre-accumulation sidecars carried run_id in the header record
		// only — the annotations inherit it (reader.md §11.1 pins the
		// per-record form; the header form migrates transparently)
		const header = records.find((record) => typeof record.id !== 'string') ?? {}
		const annotations = records.filter((record) => typeof record.id === 'string')
		const ownerOf = (record) => {
			const id = record.run_id
			return typeof id === 'string' && id !== '' ? id : header.run_id
		}
		const runs = annotations.map(ownerOf).filter((id) => typeof id === 'string')
		if (annotations.length === 0 || !runs.some((id) => chainSet.has(id))) continue
		const survivors = annotations.filter((record) => !chainSet.has(String(ownerOf(record) ?? '')))
		const changed = bytesChanged(state, fs, path)
		if (survivors.length === 0) {
			planRemoval(fs, path, purged, quarantined, changed)
		} else if (changed || writer === null) {
			// human hands touched the sidecar, or no writer is wired — the
			// file quarantines whole, never destroyed by a revision
			planRemoval(fs, path, purged, quarantined, true)
		} else {
			const sidecar = parseSidecar(/** @type {Uint8Array} */ (fs.read(path)))
			surgeries.push({
				path,
				bytes: recfileBytes({
					...(sidecar.work === undefined ? {} : { work: sidecar.work }),
					...(sidecar.doc_title === undefined ? {} : { doc_title: sidecar.doc_title }),
					author: 'agent',
				}, survivors),
			})
		}
	}

	// synthesis and outbound drafts (notes/drafts/*.md): the frontmatter
	// run_id names the run; agent-authored only, never a human file
	for (const path of listDeep(fs, 'notes/drafts')) {
		if (!path.endsWith('.md')) continue
		const bytes = fs.read(path)
		if (bytes === null) continue
		const text = new TextDecoder().decode(bytes)
		const owner = draftRunId(text)
		if (owner === null || !chainSet.has(owner)) continue
		planRemoval(fs, path, purged, quarantined, bytesChanged(state, fs, path))
	}

	// the today fallback draft (notes/briefings/*.md, §7.4): the same
	// frontmatter duties carry the run_id — it purges like any draft
	for (const path of listDeep(fs, 'notes/briefings')) {
		if (!path.endsWith('.md')) continue
		const bytes = fs.read(path)
		if (bytes === null) continue
		const text = new TextDecoder().decode(bytes)
		const owner = draftRunId(text)
		if (owner === null || !chainSet.has(owner)) continue
		planRemoval(fs, path, purged, quarantined, bytesChanged(state, fs, path))
	}

	// the today archive (§7.4, §9): the manifest row names the run — the
	// include purges, the row leaves the manifest, so the library forgets
	// the edition as a unit. The row bookkeeping is host-internal (the
	// manifest is agent-internal, INV-6); the data.txt deletion rides the
	// purge plan like every other artifact
	const manifestBytes = fs.read('archive/today/manifest.tsv')
	if (manifestBytes !== null) {
		const lines = new TextDecoder().decode(manifestBytes).split('\n').filter((line) => line !== '')
		/** @type {string[]} */
		const kept = []
		let removed = false
		for (const line of lines) {
			const fields = line.split('\t')
			if (chainSet.has(fields[1] ?? '')) {
				const dataPath = `archive/today/${fields[0]}/data.txt`
				planRemoval(fs, dataPath, purged, quarantined, bytesChanged(state, fs, dataPath))
				removed = true
			} else {
				kept.push(line)
			}
		}
		if (removed) {
			fs.write('archive/today/manifest.tsv', new TextEncoder().encode(kept.length === 0 ? '' : `${kept.join('\n')}\n`))
		}
	}

	// the revisions: write.rom places the surviving records through the
	// File device — the same VM-mediated placement every margin write
	// rides (§6, AD19, §9)
	for (const surgery of surgeries) {
		revisionSeq += 1
		const staged = `scratch/rollback/${revisionSeq}`
		fs.write(`${staged}/in`, surgery.bytes)
		let result
		try {
			result = /** @type {NonNullable<typeof writer>} */ (writer).run({
				rom: /** @type {Uint8Array} */ (deps.writeRom),
				dir: '.',
				args: [`${staged}/in`, surgery.path],
				policy: { write: ['sys/margin'] },
			})
		} finally {
			const removeDeep = (dir) => {
				for (const entry of fs.listEntries(dir)) {
					if (entry.dir) removeDeep(`${dir}/${entry.name}`)
					else fs.remove(`${dir}/${entry.name}`)
				}
				fs.remove(dir)
			}
			removeDeep(staged)
		}
		const verdict = (result.output.split('\n')[0] ?? '').trim()
		if (!result.ok || verdict !== 'placed') {
			throw new Error(`rollback: the revision of ${surgery.path} refused (${verdict || result.error}) — the plan is recomputable, re-run the rollback`)
		}
		state.recordWrite(surgery.path, surgery.bytes)
		revised.push(surgery.path)
	}

	// the quarantine's byte preservation happens BEFORE the purge runs:
	// the state root is host-internal (INV-6) — outside every ROM-visible
	// tree — so the preservation is harness work, the deletion is the ROM's
	for (const path of quarantined) {
		const bytes = fs.read(path)
		if (bytes === null) continue
		const safe = path.replaceAll('/', '_')
		stateFs.write(`${quarantineDir}/${runId}/${safe}`, bytes)
	}

	// the plan: one path per line, the verb naming the artifact's class
	const planPath = deps.planPath ?? 'scratch/purge-plan'
	const plan = [
		...purged.map((path) => `purge ${path}`),
		...quarantined.map((path) => `quarantine ${path}`),
	].join('\n')
	if (plan !== '') {
		fs.write(planPath, new TextEncoder().encode(`${plan}\n`))
		const runner = createVmRunner({ fs })
		const result = runner.run({ rom, dir: '', args: [planPath] })
		fs.remove(planPath)
		if (!result.ok) {
			throw new Error(`rollback: the purge faulted: ${result.error} — the plan is recomputable, re-run the rollback`)
		}
		// the ROM's report is the authority on what left the tree; a
		// skipped line means the artifact was missing or the sandbox
		// refused it — reported, never silent
		const done = new Set()
		for (const line of result.output.split('\n')) {
			if (line.startsWith('purged ')) {
				done.add(line.slice('purged '.length))
			} else if (line.startsWith('quarantined ')) {
				done.add(line.slice('quarantined '.length))
			} else if (line.startsWith('skipped ')) {
				log(`agent: rollback skipped ${line.slice('skipped '.length)}`)
			} else if (line === 'malformed') {
				throw new Error('rollback: the purge reported a malformed plan line')
			}
		}
		// only artifacts the ROM removed report as purged
		const kept = purged.filter((path) => done.has(path))
		const keptQuarantined = quarantined.filter((path) => done.has(path) || fs.read(path) === null)
		purged.length = 0
		quarantined.length = 0
		purged.push(...kept)
		quarantined.push(...keptQuarantined)
	}

	log(`agent: rollback ${runId}: chain [${chain.join(' ')}], ${purged.length} purged, ${revised.length} revised, ${quarantined.length} quarantined`)
	return { chain, purged, quarantined, revised }
}

/**
 * Classify one artifact: an AD3-clean file purges; bytes changed since
 * the agent's last write quarantine — human edits are never destroyed.
 *
 * @param {import('./fs-port.js').FsPort} fs
 * @param {string} path
 * @param {string[]} purged
 * @param {string[]} quarantined
 * @param {boolean} changed
 */
function planRemoval(fs, path, purged, quarantined, changed) {
	if (changed) {
		quarantined.push(path)
	} else if (fs.read(path) !== null) {
		purged.push(path)
	}
}

/**
 * AD3 check: bytes no longer matching the recorded content hash mean
 * human hands — the artifact quarantines, never deletes. A file with no
 * recorded hash purges (the hash records when the write lands).
 *
 * @param {import('./state.js').State} state
 * @param {import('./fs-port.js').FsPort} fs
 * @param {string} path
 * @returns {boolean}
 */
function bytesChanged(state, fs, path) {
	const recorded = state.writeHash(path)
	if (recorded === null) return false
	const bytes = fs.read(path)
	if (bytes === null) return false
	return fnv1a64Bytes(bytes) !== recorded
}

/** Depth-first file listing under a tree, paths relative to the fs root. */
function listDeep(fs, base) {
	/** @type {string[]} */
	const out = []
	/**
	 * @param {string} dir
	 */
	const walk = (dir) => {
		for (const entry of fs.listEntries(dir)) {
			const path = dir === '' ? entry.name : `${dir}/${entry.name}`
			if (entry.dir) {
				walk(path)
				continue
			}
			out.push(path)
		}
	}
	walk(base)
	return out.sort()
}

/** The ledger's appended rollback row (§9). */

/**
 * Append the rollback's ledger row.
 *
 * @param {import('./fs-port.js').FsPort} stateFs
 * @param {string} ledgerPath
 * @param {string} runId
 * @param {{ purged: number, quarantined: number }} report
 * @returns {Record<string, string | number>}
 */
export function appendRollbackRow(stateFs, ledgerPath, runId, report) {
	const row = {
		run_id: runId,
		parent_run_id: '',
		trigger: 'device',
		profile: '',
		exposed: 0,
		start_iso: '',
		end_iso: new Date().toISOString(),
		engine: '',
		tokens_in: report.purged,
		tokens_out: report.quarantined,
		margin_records_written: 0,
		drafts_written: 0,
		fetch_jobs_enqueued: 0,
		status: 'rolled-back',
	}
	appendRow(stateFs, ledgerPath, row)
	return row
}
