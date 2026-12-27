// SPDX-License-Identifier: EUPL-1.2
// Run ledger (SPEC.md §9): every completed or aborted run appends one
// tab-separated row. The ledger is the authoritative requester record —
// spool jobs are ephemeral custody artifacts consumed on routing (§2.3),
// so the durable who-requested-what lives here. Host-internal state
// (INV-6): the caller keeps it outside spool/ and every synced tree.

// @ts-check

/** Ledger columns, in order (§9). */
export const COLUMNS = [
	'run_id',
	'parent_run_id',
	'trigger',
	'profile',
	'exposed',
	'start_iso',
	'end_iso',
	'engine',
	'tokens_in',
	'tokens_out',
	'margin_records_written',
	'drafts_written',
	'fetch_jobs_enqueued',
	'status',
]

/** Columns that round-trip as numbers. */
const NUMERIC = new Set([
	'exposed',
	'tokens_in',
	'tokens_out',
	'margin_records_written',
	'drafts_written',
	'fetch_jobs_enqueued',
])

/**
 * @typedef {Record<(typeof COLUMNS)[number], string | number>} LedgerRow
 */

/**
 * Append one ledger row as the file's final tab-separated line. A root
 * run's parent_run_id is the empty column (§9), not a blank field. Complete-
 * buffer write: the whole file is serialized before anything touches the
 * store, the same discipline as mailbox/Publish (§2.3).
 *
 * @param {import('./fs-port.js').FsPort} fs
 * @param {string} ledgerPath
 * @param {LedgerRow} row
 */
export function appendRow(fs, ledgerPath, row) {
	const line = COLUMNS.map((key) => String(row[key] ?? '')).join('\t')
	const bytes = fs.read(ledgerPath)
	const existing = bytes === null ? '' : new TextDecoder().decode(bytes).replace(/\n*$/, '')
	const text = existing === '' ? `${line}\n` : `${existing}\n${line}\n`
	fs.write(ledgerPath, new TextEncoder().encode(text))
}

/**
 * Read every ledger row. Values carry no tabs — job fields are validated
 * single-line — so a row always splits back into the columns (§9); numeric
 * columns round-trip as numbers.
 *
 * @param {import('./fs-port.js').FsPort} fs
 * @param {string} ledgerPath
 * @returns {LedgerRow[]}
 */
export function readRows(fs, ledgerPath) {
	const bytes = fs.read(ledgerPath)
	if (bytes === null) return []
	/** @type {LedgerRow[]} */
	const rows = []
	for (const line of new TextDecoder().decode(bytes).split('\n')) {
		if (line === '' || line.startsWith('#')) continue
		const cells = line.split('\t')
		if (cells.length !== COLUMNS.length) {
			throw new Error(`ledger row has ${cells.length} cells, expected ${COLUMNS.length}`)
		}
		const row = /** @type {LedgerRow} */ ({})
		COLUMNS.forEach((key, i) => {
			row[key] = NUMERIC.has(key) ? Number(cells[i]) : cells[i]
		})
		rows.push(row)
	}
	return rows
}

/**
 * Chain bookkeeping (§7.6): the derived jobs of one run, via the ledger's
 * parent pointers — not the root run itself.
 *
 * @param {LedgerRow[]} rows
 * @param {string} runId
 * @returns {LedgerRow[]}
 */
export function rowsForRun(rows, runId) {
	return rows.filter((row) => row.parent_run_id === runId)
}
