// SPDX-License-Identifier: EUPL-1.2
// The run lifecycle (SPEC.md §7.3): three checkpointed phases — collect
// (read-only; the manifest commits before any engine invocation),
// synthesize & annotate (engine work), audit & surface (ledger row, the
// notify handoff, the watermark commit). A crash resumes the same manifest
// from the checkpoint, never a fresh scan; a replayed submission runs once
// (§6). Every limit is enforced here — none is a prompt rule (§7.6).

// @ts-check

import { BUDGETS } from './budget.js'
import { TRUST } from './collect.js'
import { fingerprint, submissionId } from './ids.js'
import { serializeMsgFile } from './msgfile.js'
import { selectProfile } from './profile.js'
import { nextSeq } from './spool.js'

/**
 * @typedef {Object} EngineResult
 * @property {number} tokensIn
 * @property {number} tokensOut
 * @property {number} toolCalls
 * @property {{ path: string, work_uri?: string, kind: string }[]} marginRecords
 *   records composed by the engine; placement is the harness's, through the
 *   toolbin (§6)
 * @property {{ slug: string }[]} drafts
 * @property {{ url?: string, citation?: string, reason: string }[]} fetches
 */

/**
 * @typedef {Object} Engine
 * @property {string} id computed-by provenance (§9)
 * @property {(workOrder: Record<string, unknown>) => Promise<EngineResult>} execute
 */

/**
 * @typedef {Object} SpoolJob
 * @property {string} file
 * @property {string} id deterministic submission id (§6)
 * @property {string} fingerprint truncated SHA-256 of the raw spool bytes
 * @property {import('./msgfile.js').MsgFile} value
 * @property {'device'|'scheduler'|'watermark'|'chain'} trigger
 * @property {boolean} owner authenticated custody (§3 PR3) — interim: the
 *   drain's resolveOwner hook; the integration graph wires RRCP custody
 *   (slice 3)
 * @property {string} [parentRunId] chain pointer (§7.6)
 */

/**
 * @typedef {Object} RunDeps
 * @property {import('./fs-port.js').FsPort} fs bound to the agent working root
 * @property {string} root agent working root (§3 DEFAULT apps/agent/)
 * @property {import('./state.js').State} state
 * @property {import('./collect.js').Collector} collector
 * @property {Engine} engine
 */

/**
 * Drain-side run execution: check the family, authenticate the owner,
 * dedup the submission, select the profile mechanically, and run the three
 * checkpointed phases. Returns the ledger row of a completed run, or a
 * tombstone — never a silent drop (§7.2).
 *
 * @param {RunDeps} deps
 * @param {SpoolJob} job
 * @returns {Promise<Record<string, string | number> | { status: string, reason?: string }>}
 */
export async function executeRun(deps, job) {
	const { fs, root, state, collector, engine } = deps
	const { headers, body } = job.value
	const schema = typeof headers.schema === 'string' ? headers.schema : ''
	const scope = typeof body.scope === 'string' ? body.scope : undefined

	// Family check (AD8): the agent families are exactly agent/review,
	// agent/ask, and agent/briefing in this revision — new families are
	// amendments of SPEC.md, never runtime extensions. Anything else
	// tombstones with a host-side log.
	if (schema !== 'agent/review' && schema !== 'agent/ask' && schema !== 'agent/briefing') {
		return {
			status: 'unknown-family',
			reason: schema === '' ? 'job carries no schema header' : `unknown family: ${schema}`,
		}
	}

	// Owner authentication (§3 PR3): an ask from an identity other than the
	// owner's drops with a host-side log — never downgraded.
	if (schema === 'agent/ask' && !job.owner) {
		return { status: 'dropped-non-owner' }
	}

	// Submission deduplication (§6): a redelivered job or replayed
	// submission runs once. Keyed on the fingerprint — stable across an
	// id's hour boundary.
	if (state.seen(job.fingerprint)) {
		return { status: 'replay-skipped' }
	}

	// Mechanical profile selection (§3 PR1): an unmapped combination
	// tombstones with a ledger reason — never a default profile.
	const profile = selectProfile({ schema, trigger: job.trigger, scope })
	if (profile === null) {
		return {
			status: 'unmapped-profile',
			reason: `no profile for (${schema}, ${job.trigger}, ${scope ?? 'none'})`,
		}
	}

	const runId = job.id
	const budget = BUDGETS[schema]
	const started = new Date().toISOString()
	const startMs = Date.now()

	// Phase 1 — collect (read-only). Commit the manifest to the checkpoint
	// before any engine invocation — materialized as the work order.
	const resume = state.readCheckpointByFingerprint(job.fingerprint)
	const watermarkKey = `${schema}/${scope ?? '-'}`
	const since = resume ? resume.data.since : state.watermark(watermarkKey)
	const collected = resume
		? /** @type {import('./collect.js').Collected} */ (resume.data.collected)
		: collector.collect({ scope, since })

	// PR4 (the exposure rule, E1′): computed at Phase 1, before any model
	// invocation, recorded in the ledger. M-taint (PR6) rides the ledger in
	// slice 4.
	const exposed = collected.items.some((item) => TRUST[item.tree] === 'U')
	const privateRun = collected.items.some((item) => TRUST[item.tree] === 'P')

	// Work order (§7.3): the explicit, ordered task list with per-work cap
	// arithmetic already applied, existing margin state attached, the
	// conservative action pre-chosen for every ambiguous case, and the
	// selected profile with its exposure flags committed with it.
	const workOrder = {
		runId,
		manifest: { scope, since, items: collected.items, openQuestions: collected.openQuestions },
		items: collected.items.map((item) => ({ ...item, action: 'skip' })),
		caps: { perWork: 3, perRun: 25 },
		profile,
		exposed,
		private: privateRun,
		budget,
	}
	state.checkpoint(runId, {
		fingerprint: job.fingerprint,
		phase: 1,
		schema,
		trigger: job.trigger,
		scope,
		since,
		collected,
		workOrder,
	})

	// Phase 2 — synthesize & annotate (§7.3 phase 2): engine work.
	const result = await engine.execute(workOrder)

	// Run budget (§6): exceeding it checkpoints and ends the run
	// (status: budget-exceeded), resumable by the next trigger — the
	// watermark never advanced, so re-collection is harmless by
	// construction.
	if (result.toolCalls > budget.calls || Date.now() - startMs > budget.wallMs) {
		state.checkpoint(runId, { fingerprint: job.fingerprint, phase: 2, status: 'budget-exceeded' })
		return {
			run_id: runId,
			parent_run_id: job.parentRunId ?? '',
			trigger: job.trigger,
			profile,
			exposed: exposed ? 1 : 0,
			start_iso: started,
			end_iso: new Date().toISOString(),
			engine: engine.id,
			tokens_in: result.tokensIn,
			tokens_out: result.tokensOut,
			margin_records_written: 0,
			drafts_written: 0,
			fetch_jobs_enqueued: 0,
			status: 'budget-exceeded',
		}
	}

	// Phase 3 — audit & surface (§7.3 phase 3): append the run ledger row
	// (§9); request the completion notification through the notify handoff;
	// commit the watermark. Notification bodies compose from ledger facts —
	// counts, ages, paths — never engine prose (§7.3).
	const endIso = new Date().toISOString()
	const row = {
		run_id: runId,
		parent_run_id: job.parentRunId ?? '',
		trigger: job.trigger,
		profile,
		exposed: exposed ? 1 : 0,
		start_iso: started,
		end_iso: endIso,
		engine: engine.id,
		tokens_in: result.tokensIn,
		tokens_out: result.tokensOut,
		margin_records_written: result.marginRecords.length,
		drafts_written: result.drafts.length,
		fetch_jobs_enqueued: result.fetches.length,
		status: 'done',
	}
	state.markSeen(job.fingerprint)
	state.advanceWatermark(watermarkKey, collected.items)

	const dir = `${root}/spool/out/notify`
	const pad = (n) => String(n).padStart(2, '0')
	const seq = nextSeq(deps.fs, dir)
	const now = new Date(endIso)
	const id = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}-${fingerprint(new TextEncoder().encode(runId)).slice(0, 4)}`
	const notify = {
		schema: 'platform/notify',
		id,
		level: 'info',
		source: 'agent',
		ts: endIso,
		title: notifyTitle(row),
	}
	const serialized = serializeMsgFile(notify)
	if (!serialized.ok) {
		// composition refused — the ledger row stands, the notify request
		// stays queued; honest absence, never a fabricated alert (AA4)
		return { ...row, status: 'notify-error' }
	}
	deps.fs.write(`${dir}/${seq}.msg`, new TextEncoder().encode(serialized.value))
	state.checkpoint(runId, { fingerprint: job.fingerprint, phase: 3, status: 'done' })
	return row
}

/**
 * One-line subject composed from ledger facts (§7.3) — counts and ages,
 * never engine prose.
 *
 * @param {Record<string, string | number>} row
 * @returns {string}
 */
function notifyTitle(row) {
	const parts = []
	if (Number(row.margin_records_written) > 0) {
		parts.push(`${row.margin_records_written} marginalia`)
	}
	if (Number(row.drafts_written) > 0) {
		parts.push(`${row.drafts_written} draft${Number(row.drafts_written) === 1 ? '' : 's'}`)
	}
	if (Number(row.fetch_jobs_enqueued) > 0) {
		parts.push(`${row.fetch_jobs_enqueued} fetch${Number(row.fetch_jobs_enqueued) === 1 ? '' : 'es'} queued`)
	}
	const counts = parts.length === 0 ? 'no output' : parts.join(', ')
	const subject = row.trigger === 'chain' ? 'Research chain' : row.profile === 'A-ask' ? 'Answer ready' : 'Review complete'
	return `${subject}: ${counts}`
}
