// SPDX-License-Identifier: EUPL-1.2
// The local scheduler (§7.1, AD22): one `agent/today` job per local day,
// enqueued at the configured pre-wake hour by the host's cron driving
// this module. The enqueue is idempotent by construction — a completed
// run for the deterministic request id, or a pending job already in the
// route, skips the day. A recomposed job for the same day runs once
// regardless (the run's own ledger dedup, §7.1).

// @ts-check

/** @typedef {import('./fs-port.js').FsPort} FsPort */

import { compactDate, localDate } from './today.js'
import { parseMsgFile, serializeMsgFile } from './msgfile.js'
import { readRows } from './ledger.js'
import { listPending, nextSeq } from './spool.js'

/**
 * Enqueue today's edition job when the day has none. The check-before-
 * place gate (§6) runs over the composed job before it enters the route,
 * the same discipline as every other placement.
 *
 * @param {{ fs: FsPort, stateFs: FsPort, ledgerPath: string, root: string, check: (mode: 'msg', bytes: Uint8Array) => { ok: true } | { ok: false, reason: string }, date?: string, now?: Date }} env
 *   `fs` is bound to the agent working root; `check` is the check.rom gate
 * @returns {{ status: 'enqueued' | 'done' | 'pending' | 'refused', seq?: string, runId: string, reason?: string }}
 */
export function scheduleToday(env) {
	const { fs, stateFs, ledgerPath, root, check } = env
	const today = env.date !== undefined && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(env.date)
		? env.date
		: localDate(env.now ?? new Date())
	const runId = `today-${compactDate(today)}`

	// the day's run already completed — the ledger is the authority (§9);
	// a completed day outranks any stale pending duplicate
	const rows = readRows(stateFs, ledgerPath)
	if (rows.some((row) => row.run_id === runId && row.status === 'done')) {
		return { status: 'done', runId }
	}

	// a pending job for the family is already in the route — cron's
	// redelivery never double-enqueues
	const route = `${root}/spool/in/agent`
	for (const name of listPending(fs, route)) {
		const bytes = fs.read(`${route}/${name}`)
		if (bytes === null) continue
		const parsed = parseMsgFile(bytes, name)
		if (parsed.ok && parsed.value.headers.schema === 'agent/today') {
			return { status: 'pending', runId, seq: name.replace(/\.msg$/, '') }
		}
	}

	// compose the day's job: the schema, the sequence id, the edition date
	const seq = nextSeq(fs, route)
	const job = { schema: 'agent/today', id: seq, date: today }
	const serialized = serializeMsgFile(job, { headerKeys: ['id', 'schema'] })
	if (!serialized.ok) {
		return { status: 'refused', runId, reason: serialized.reason }
	}
	const bytes = new TextEncoder().encode(serialized.value)
	const gate = check('msg', bytes)
	if (!gate.ok) {
		return { status: 'refused', runId, reason: `check refused the job: ${gate.reason}` }
	}
	fs.write(`${route}/${seq}.msg`, bytes)
	return { status: 'enqueued', runId, seq }
}
