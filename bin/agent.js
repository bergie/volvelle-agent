#!/usr/bin/env node

// volvelle-agent - the background agent harness (SPEC.md §6, §7)
// SPDX-License-Identifier: EUPL-1.2
//
// Drains the agent spool route (DEFAULT <root>/spool/in/agent/) and
// executes each job as a checkpointed run (§7.3), one drain cycle per
// invocation by DEFAULT; --interval-ms keeps draining. Durable state lives
// under --state-dir (DEFAULT /var/lib/volvelle/agent/ per AA2) —
// host-internal, outside every ROM-visible tree and outside spool/, never
// synced (INV-6). The working-root map is supplied configuration (--map),
// never discovery (§3).
//
// Usage:
//   node bin/agent.js [--root <agent working root>] [--map <json>]
//       [--map-file <path>] [--state-dir <dir>] [--once]
//       [--interval-ms <ms>] [--trigger <t>] [--engine <id>]
//       [--ledger <path>]

// @ts-check

import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { makeCollector } from '../lib/collect.js'
import { createPiEngine } from '../lib/engines/pi.js'
import { createStubEngine } from '../lib/engines/stub.js'
import { fingerprint, submissionId } from '../lib/ids.js'
import { appendRow, readRows } from '../lib/ledger.js'
import { loadPrompts } from '../lib/prompts.js'
import { NodeFs } from '../lib/node-fs.js'
import { loadSchemas } from '../lib/schemas.js'
import { executeRun } from '../lib/runs.js'
import { createState } from '../lib/state.js'
import { drainRoute } from '../lib/spool.js'

const { values } = parseArgs({
	options: {
		root: { type: 'string', default: 'apps/agent' },
		map: { type: 'string' },
		'map-file': { type: 'string' },
		'state-dir': { type: 'string', default: '/var/lib/volvelle/agent' },
		once: { type: 'boolean', default: false },
		'interval-ms': { type: 'string', default: '2000' },
		trigger: { type: 'string', default: 'device' },
		engine: { type: 'string', default: 'stub' },
		ledger: { type: 'string' },
	},
})

const root = resolve(values.root)
const stateDir = resolve(values['state-dir'])
const route = `${root}/spool/in/agent`
const ledgerPath = values.ledger ? resolve(values.ledger) : join(stateDir, 'ledger.tsv')

const fs = new NodeFs(root)
const stateFs = new NodeFs(stateDir)
const state = createState(stateFs)
// the prompt assets and schemas ship with the agent, not the store —
// resolved from the module, the same way the tests load them
const assets = new URL('../', import.meta.url).pathname
const prompts = loadPrompts(join(assets, 'prompts'))
const schemas = loadSchemas(join(assets, 'schemas'))
const engine = values.engine === 'pi' ? createPiEngine() : createStubEngine()
/** @type {Record<string, string>} */
const map = values['map-file']
	? JSON.parse(readFileSync(resolve(values['map-file']), 'utf8'))
	: values.map
		? JSON.parse(values.map)
		: {}
const collector = makeCollector({ fs, map })

// Interim (slice 3): the local route is the owner's own tooling — the
// integration graph replaces this hook with RRCP custody, whose
// authenticated transport sender is the only owner identity (§3 PR3).
/** @type {(job: { headers: Record<string, string> }) => boolean} */
const resolveOwner = () => true

console.error(`volvelle-agent: root ${root}, state ${stateDir}, engine ${engine.id}`)

/** @param {Record<string, string | number>} row */
function describe(row) {
	const status = String(row.status)
	const detail = row.profile === '' ? String(/** @type {{ reason?: string }} */ (row).reason ?? '') : `${row.profile}, ${row.margin_records_written} records, ${row.drafts_written} drafts`
	return `agent: ${String(row.run_id).slice(-8)} ${status} (${detail})`
}

/** @type {Record<string, boolean>} */
const LEDGERED = { done: true, 'budget-exceeded': true, 'unmapped-profile': true }

/**
 * @param {Record<string, string | number>} row
 * @param {string} [reason]
 */
function record(row, reason) {
	if (LEDGERED[String(row.status)]) {
		appendRow(stateFs, ledgerPath, reason === undefined ? row : { ...row, status: `${row.status}` })
		console.error(describe(row))
	} else {
		// a tombstone without a run — no ledger row; the reason is the log
		console.error(`agent: ${String(row.status).slice(-8)} (${reason ?? ''})`)
	}
	if (reason !== undefined) console.error(`agent: ${reason}`)
}

/**
 * @param {Record<string, unknown>} outcome
 * @returns {outcome is { status: string, reason?: string }}
 */
const isTombstone = (outcome) =>
	typeof /** @type {any} */ (outcome).status === 'string' &&
	/** @type {any} */ (outcome).run_id === undefined

/**
 * One drain cycle.
 *
 * @returns {Promise<{ taken: number, malformed: number, runs: number }>}
 */
async function cycle() {
	const rows = readRows(stateFs, ledgerPath)
	let runs = 0
	const drained = await drainRoute(fs, route, async (job) => {
		const schema = typeof job.value.headers.schema === 'string' ? job.value.headers.schema : ''
		const outcome = await executeRun(
			{
				fs,
				root,
				state,
				collector,
				engine,
				schemas,
				prompts,
				place: async ({ path, bytes }) => {
					// the runner interface — the DEFAULT stages into the run's own
					// scratch (SD7, interim); the VM runner consumes (slice 3)
					const staged = `${root}/scratch/${path.replace(/^[a-z]+\//, '')}`
					fs.write(staged, bytes)
					return { ok: true, output: { path: staged }, staged: { path: staged, verb: 'placement' } }
				},
				identity: 'local',
			},
			{
				file: job.file,
				id: submissionId({ schema, bytes: job.bytes, now: new Date() }),
				fingerprint: fingerprint(job.bytes),
				value: job.value,
				trigger: /** @type {'device'} */ (/** @type {unknown} */ (values.trigger)),
				owner: resolveOwner(job.value),
			},
		)
		if (isTombstone(outcome)) {
			// tombstones log host-side; statuses with a ledger reason append
			const reason = outcome.reason === undefined ? undefined : outcome.reason
			record(
				{
					run_id: job.id,
					parent_run_id: '',
					trigger: values.trigger,
					profile: '',
					exposed: 0,
					start_iso: '',
					end_iso: new Date().toISOString(),
					engine: engine.id,
					tokens_in: 0,
					tokens_out: 0,
					margin_records_written: 0,
					drafts_written: 0,
					fetch_jobs_enqueued: 0,
					status: outcome.status,
				},
				reason,
			)
			return
		}
		runs++
		record(outcome)
	})
	return { taken: drained.taken, malformed: drained.malformed.length, runs }
}

if (values.once) {
	const { taken, malformed, runs } = await cycle()
	console.error(`agent: took ${taken} job(s), ${malformed} malformed, ${runs} run(s)`)
} else {
	const interval = Number.parseInt(values['interval-ms'], 10) || 2000
	console.error(`agent: draining ${route} on ${interval} ms`)
	for (;;) {
		await cycle()
		await new Promise((resolve) => setTimeout(resolve, interval))
	}
}
