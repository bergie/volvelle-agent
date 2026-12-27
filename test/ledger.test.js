// Node tests for the run ledger (SPEC.md §9): the pinned column order, the
// empty parent column for root runs, and numeric round trips.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MemoryFs } from '../lib/fs-port.js'
import { COLUMNS, appendRow, readRows, rowsForRun } from '../lib/ledger.js'

const row = {
	run_id: 'batch-20261210-09-0a1b',
	parent_run_id: '',
	trigger: 'device',
	profile: 'R-own',
	exposed: 0,
	start_iso: '2026-12-10T09:00:00Z',
	end_iso: '2026-12-10T09:04:00Z',
	engine: 'stub/0',
	tokens_in: 0,
	tokens_out: 0,
	margin_records_written: 0,
	drafts_written: 0,
	fetch_jobs_enqueued: 0,
	status: 'done',
}

test('columns are the pinned §9 order', () => {
	assert.deepEqual(COLUMNS, [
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
	])
})

test('appendRow writes one tab-separated line; a root run has the empty parent column', () => {
	const fs = new MemoryFs()
	appendRow(fs, 'state/ledger.tsv', row)
	const text = new TextDecoder().decode(fs.read('state/ledger.tsv'))
	assert.match(text, /^batch-20261210-09-0a1b\t\tdevice\tR-own\t0\t/)
	assert.equal(text.split('\n').filter((l) => l !== '').length, 1)
})

test('rows read back with numeric columns as numbers', () => {
	const fs = new MemoryFs()
	appendRow(fs, 'state/ledger.tsv', row)
	const rows = readRows(fs, 'state/ledger.tsv')
	assert.equal(rows.length, 1)
	assert.equal(rows[0].exposed, 0)
	assert.equal(rows[0].tokens_in, 0)
	assert.equal(rows[0].status, 'done')
	assert.equal(rows[0].parent_run_id, '')
})

test('comment lines are skipped on read', () => {
	const fs = new MemoryFs()
	fs.write('state/ledger.tsv', new TextEncoder().encode('# run_id\n'))
	assert.deepEqual(readRows(fs, 'state/ledger.tsv'), [])
})

test('chain pointers resolve through parent_run_id (§7.6)', () => {
	const fs = new MemoryFs()
	appendRow(fs, 'state/ledger.tsv', row)
	assert.equal(rowsForRun(readRows(fs, 'state/ledger.tsv'), row.run_id).length, 0)
	const derived = { ...row, run_id: 'batch-20261210-11-0c2d', parent_run_id: row.run_id }
	appendRow(fs, 'state/ledger.tsv', derived)
	assert.equal(rowsForRun(readRows(fs, 'state/ledger.tsv'), row.run_id).length, 1)
	assert.deepEqual(readRows(fs, 'state/ledger.tsv').find((r) => r.run_id === derived.run_id)?.parent_run_id, row.run_id)
})
