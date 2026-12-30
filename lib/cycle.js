// SPDX-License-Identifier: EUPL-1.2
// The drain cycle (§7.2): one pass over the agent spool route — take a
// job, run it, record the outcome. Shared by the CLI daemon (bin/agent.js)
// and the integration graph's Execute component (AD13), so both entries
// execute identical lifecycle code and the ledger is written exactly once
// per job by whoever drains.

// @ts-check

import { fingerprint, submissionId } from './ids.js'
import { appendRow } from './ledger.js'
import { executeRun } from './runs.js'
import { drainRoute } from './spool.js'

/**
 * @typedef {Object} CycleDeps
 * @property {import('./fs-port.js').FsPort} fs bound to the agent working root
 * @property {string} route the full drain route, e.g. <root>/spool/in/agent
 * @property {import('./state.js').State} state
 * @property {import('./fs-port.js').FsPort} stateFs the durable-state adapter
 * @property {string} ledgerPath
 * @property {Record<string, unknown>} harnessDeps the executeRun deps:
 *   fs, root, state, collector, engine, schemas, prompts, place, check, identity
 * @property {string} trigger the drain's trigger label (§9)
 * @property {(job: { headers: Record<string, string> }) => boolean} resolveOwner
 *   the ownership hook — RRCP custody in the graph, local-tooling true in the CLI
 * @property {string} [origin] the authenticated origin identity (§7.1,
 *   PR3) stamped on every job this drain takes — the transport layer's
 *   vouch; interim: the local route's own tooling
 * @property {(line: string) => void} log
 */

/**
 * The statuses that earn a ledger row; other tombstones log only.
 */
const LEDGERED = { done: true, 'budget-exceeded': true, 'unmapped-profile': true }

/**
 * One drain cycle.
 *
 * @param {CycleDeps} deps
 * @returns {Promise<{ taken: number, malformed: number, runs: number, rows: Record<string, string | number>[] }>}
 */
export async function cycle(deps) {
	const { fs, route, state, stateFs, ledgerPath, harnessDeps, trigger, resolveOwner, log } = deps
	// the authenticated origin identity (§7.1, PR3): the transport layer
	// stamps it; interim, the local route's own tooling shares one window
	const origin = deps.origin ?? 'local'
	/** @type {Record<string, string | number>[]} */
	const recorded = []
	let runs = 0
	const drained = await drainRoute(fs, route, async (job) => {
		const schema = typeof job.value.headers.schema === 'string' ? job.value.headers.schema : ''
		const outcome = await executeRun(
			/** @type {any} */ (harnessDeps),
			{
				file: job.file,
				id: submissionId({ schema, bytes: job.bytes, now: new Date() }),
				fingerprint: fingerprint(job.bytes),
				value: job.value,
				trigger: /** @type {'device'} */ (/** @type {unknown} */ (trigger)),
				owner: resolveOwner(job.value),
				origin,
			},
		)
		const isTombstone =
			typeof /** @type {any} */ (outcome).status === 'string' &&
			/** @type {any} */ (outcome).run_id === undefined
		if (isTombstone) {
			const reason = /** @type {{ reason?: string }} */ (outcome).reason
			const row = {
				run_id: job.id,
				parent_run_id: '',
				trigger,
				profile: '',
				exposed: 0,
				start_iso: '',
				end_iso: new Date().toISOString(),
				engine: String(/** @type {any} */ (harnessDeps).engine?.id ?? ''),
				tokens_in: 0,
				tokens_out: 0,
				margin_records_written: 0,
				drafts_written: 0,
				fetch_jobs_enqueued: 0,
				status: /** @type {any} */ (outcome).status,
			}
			record(row, reason)
			return
		}
		runs++
		record(/** @type {Record<string, string | number>} */ (outcome))
	})

	/**
	 * Ledger the row when it earns one; tombstones log their reason.
	 *
	 * @param {Record<string, string | number>} row
	 * @param {string} [reason]
	 */
	function record(row, reason) {
		if (LEDGERED[String(row.status)]) {
			appendRow(stateFs, ledgerPath, row)
			recorded.push(row)
			log(describe(row))
		} else {
			// a tombstone without a run — no ledger row; the reason is the log
			log(`agent: ${String(row.status).slice(-8)} (${reason ?? ''})`)
		}
		if (reason !== undefined) log(`agent: ${reason}`)
	}

	return { taken: drained.taken, malformed: drained.malformed.length, runs, recorded }
}

/**
 * The one-line run description (§9): ledger facts, never engine prose.
 *
 * @param {Record<string, string | number>} row
 * @returns {string}
 */
export function describe(row) {
	const status = String(row.status)
	const detail =
		row.profile === ''
			? String(/** @type {{ reason?: string }} */ (row).reason ?? '')
			: `${row.profile}, ${row.margin_records_written} records, ${row.drafts_written} drafts`
	return `agent: ${String(row.run_id).slice(-8)} ${status} (${detail})`
}
