// Node tests for the local scheduler (§7.1, AD22): the daily
// `agent/today` enqueue is idempotent by construction — a completed run
// or a pending job skips the day — and the enqueued job drains as the
// day's run.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { scheduleToday } from '../lib/schedule.js'
import { runDoctor, MAP_KEYS } from '../lib/doctor.js'
import { createChecker } from '../lib/check.js'
import { MemoryFs } from '../lib/fs-port.js'
import { createState } from '../lib/state.js'
import { appendRow } from '../lib/ledger.js'
import { loadPrompts } from '../lib/prompts.js'
import { loadSchemas } from '../lib/schemas.js'
import { parseMsgFile } from '../lib/msgfile.js'
import { executeRun } from '../lib/runs.js'
import { createStubEngine } from '../lib/engines/stub.js'
import { createPlacer } from '../lib/write.js'
import { fingerprint } from '../lib/ids.js'
import { readFileSync } from 'node:fs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const checkRom = new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url)))
const writeRom = new Uint8Array(readFileSync(new URL('../toolbin/write.rom', import.meta.url)))
const roms = Object.fromEntries(
	['check', 'purge', 'read', 'list', 'search', 'verify', 'write'].map((name) => [
		name,
		new Uint8Array(readFileSync(new URL(`../toolbin/${name}.rom`, import.meta.url))),
	]),
)

const DATE = '2026-12-31'

/** A scheduling env over the memory backend. */
function scheduleHarness() {
	const fs = new MemoryFs()
	const stateFs = new MemoryFs()
	return {
		fs,
		stateFs,
		checker: createChecker({ fs, rom: checkRom }).check,
	}
}

test('the scheduler enqueues the day\u2019s job once (§7.1, AD22)', () => {
	const { fs, stateFs, checker } = scheduleHarness()
	const first = scheduleToday({ fs, stateFs, ledgerPath: 'ledger.tsv', root: 'apps/agent', check: checker, date: DATE })
	assert.equal(first.status, 'enqueued')
	assert.equal(first.runId, 'today-20261231')
	// the composed job: the family, the sequence id, the edition date
	const bytes = fs.read('apps/agent/spool/in/agent/00000001.msg')
	assert.notEqual(bytes, null)
	const parsed = parseMsgFile(bytes, '00000001.msg')
	assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.reason)
	assert.equal(parsed.value.headers.schema, 'agent/today')
	assert.equal(parsed.value.body.date, DATE)
	// a redelivered cron tick skips the day
	const second = scheduleToday({ fs, stateFs, ledgerPath: 'ledger.tsv', root: 'apps/agent', check: checker, date: DATE })
	assert.equal(second.status, 'pending')
	assert.equal(second.seq, '00000001')
})

test('a completed day skips; tomorrow enqueues (§7.1)', () => {
	const { fs, stateFs, checker } = scheduleHarness()
	appendRow(stateFs, 'ledger.tsv', { run_id: 'today-20261231', parent_run_id: '', status: 'done' })
	const outcome = scheduleToday({ fs, stateFs, ledgerPath: 'ledger.tsv', root: 'apps/agent', check: checker, date: DATE })
	assert.equal(outcome.status, 'done')
	// the next day enqueues its own job
	const next = scheduleToday({ fs, stateFs, ledgerPath: 'ledger.tsv', root: 'apps/agent', check: checker, date: '2027-01-01' })
	assert.equal(next.status, 'enqueued')
	assert.equal(next.runId, 'today-20270101')
})

test('the check.rom gate refuses a bad job before it enters the route (§6)', () => {
	const { fs, stateFs } = scheduleHarness()
	const outcome = scheduleToday({
		fs,
		stateFs,
		ledgerPath: 'ledger.tsv',
		root: 'apps/agent',
		// a broken gate: the refusal fails closed, the route stays empty
		check: () => ({ ok: false, reason: 'gate broken' }),
		date: DATE,
	})
	assert.equal(outcome.status, 'refused')
	assert.match(outcome.reason, /gate broken/)
	assert.equal(fs.read('apps/agent/spool/in/agent/00000001.msg'), null)
})

test('the enqueued job drains as the day\u2019s run (§7.1 → §7.3)', async () => {
	const { fs, stateFs, checker } = scheduleHarness()
	const outcome = scheduleToday({ fs, stateFs, ledgerPath: 'ledger.tsv', root: 'apps/agent', check: checker, date: DATE })
	assert.equal(outcome.status, 'enqueued')
	const state = createState(new MemoryFs())
	const bytes = fs.read('apps/agent/spool/in/agent/00000001.msg')
	const parsed = parseMsgFile(bytes, '00000001.msg')
	const row = await executeRun(
		{
			fs,
			root: 'apps/agent',
			state,
			collector: { collect: () => ({ items: [], openQuestions: [] }), map: { context: 'sys/context' } },
			engine: createStubEngine(),
			prompts: loadPrompts(new URL('../prompts', import.meta.url).pathname),
			schemas: loadSchemas(new URL('../schemas', import.meta.url).pathname),
			place: createPlacer({ fs, rom: writeRom }).place,
			check: createChecker({ fs, rom: checkRom }).check,
			identity: 'local',
			resolveRecipient: () => null,
		},
		{
			file: '00000001.msg',
			id: 'job',
			fingerprint: fingerprint(bytes),
			value: parsed.value,
			trigger: 'device',
			owner: true,
		},
	)
	assert.equal(row.status, 'done')
	assert.equal(row.run_id, 'today-20261231')
	assert.equal(row.profile, 'T-today')
	// the drain cycle appends the row (lib/cycle.js) — the test mirrors it
	appendRow(stateFs, 'ledger.tsv', row)
	// the day is now scheduled-out: a cron redelivery skips even though
	// the job file lingers unconsumed in this direct-execute fixture
	const redelivery = scheduleToday({ fs, stateFs, ledgerPath: 'ledger.tsv', root: 'apps/agent', check: checker, date: DATE })
	assert.equal(redelivery.status, 'done')
})
