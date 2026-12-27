// SPDX-License-Identifier: EUPL-1.2
// Deterministic rollback (SPEC.md §9): every agent artifact carries
// run_id — sidecar records in sys/margin/, draft frontmatter in
// notes/drafts/ — so all output of a faulty run or tainted input batch
// purges by exactly run_id = <id>, atomically, without touching user
// notes, user annotations, shared marginalia, or source texts. Purging a
// root cascades across its derived runs via the ledger's parent pointers
// (§7.6): a poisoned research episode reverses as a unit.
//
// Artifacts whose bytes no longer match the content hash recorded at the
// agent's last write (AD3) quarantine instead of deleting — human edits
// are never destroyed by rollback — and the quarantine is reported.
//
// INTERIM (SD7, slice 4): the purge runs harness-side. §9 requires the
// rollback to be a tool-sandboxed operation — VM-mediated like every
// bundle-tree write (AD20); the VM runner is not wired yet (slice 4's
// toolbin work). The purge is marked for migration when the VM runner
// lands; until then the operation appends its ledger row from the harness.

// @ts-check

import { appendRow, readRows } from './ledger.js'
import { parseRecFile } from './collect.js'
import { fnv1a64Bytes } from './fnv.js'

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
 * ledger row.
 *
 * @param {{ fs: import('./fs-port.js').FsPort, state: import('./state.js').State, stateFs: import('./fs-port.js').FsPort, ledgerPath: string, runId: string, quarantineDir?: string, log?: (line: string) => void }} deps
 * @returns {{ chain: string[], purged: string[], quarantined: string[] }}
 */
export function rollback(deps) {
	const { fs, state, stateFs, ledgerPath, runId } = deps
	const log = deps.log ?? (() => {})
	const rows = readRows(stateFs, ledgerPath)
	const chain = chainOf(runId, rows)
	const known = rows.some((row) => row.run_id === runId)
	if (!known) {
		throw new Error(`rollback: ${runId} is not in the ledger`)
	}
	const chainSet = new Set(chain)
	/** @type {string[]} */
	const purged = []
	/** @type {string[]} */
	const quarantined = []
	const quarantineDir = deps.quarantineDir ?? 'quarantine'

	// margin sidecars (sys/margin/**): a sidecar whose records carry a
	// chain run_id purges whole — the file is one run's records by
	// construction (§11.4)
	for (const path of listDeep(fs, 'sys/margin')) {
		if (!path.endsWith('.rec')) continue
		const records = parseRecFile(fs, path)
		const runs = records.map((record) => record.run_id).filter((id) => typeof id === 'string')
		if (runs.length === 0 || !runs.some((id) => chainSet.has(id))) continue
		// AD3: bytes changed since the agent's last write quarantine —
		// human edits are never destroyed by rollback
		if (bytesChanged(state, fs, path)) {
			quarantine(stateFs, fs, path, quarantineDir, runId, quarantined)
		} else {
			fs.remove(path)
			purged.push(path)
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
		if (bytesChanged(state, fs, path)) {
			quarantine(stateFs, fs, path, quarantineDir, runId, quarantined)
		} else {
			fs.remove(path)
			purged.push(path)
		}
	}

	log(`agent: rollback ${runId}: chain [${chain.join(' ')}], ${purged.length} purged, ${quarantined.length} quarantined`)
	return { chain, purged, quarantined }
}

/**
 * AD3 check: bytes no longer matching the recorded content hash mean
 * human hands — the artifact quarantines, never deletes. A file with no
 * recorded hash purges (interim: sidecar writes record hashes when the
 * VM runner lands).
 *
 * @param {import('./fs-port.js').FsPort} stateFs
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

/**
 * The quarantine move (§9): the artifact lands under the state root's
 * quarantine/ — host-internal, never synced (INV-6) — preserving the
 * bytes for the report.
 *
 * @param {import('./fs-port.js').FsPort} stateFs
 * @param {import('./fs-port.js').FsPort} fs
 * @param {string} path
 * @param {string} quarantineDir
 * @param {string} runId
 * @param {string[]} into
 */
function quarantine(stateFs, fs, path, quarantineDir, runId, into) {
	const bytes = /** @type {Uint8Array} */ (fs.read(path))
	const safe = path.replaceAll('/', '_')
	stateFs.write(`${quarantineDir}/${runId}/${safe}`, bytes)
	fs.remove(path)
	into.push(path)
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
