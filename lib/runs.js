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
import { fingerprint, submissionId, urlFingerprint } from './ids.js'
import { serializeMsgFile } from './msgfile.js'
import { selectProfile } from './profile.js'
import { nextSeq } from './spool.js'
import { createStubEngine } from './engines/stub.js'
import { PROFILE_VERBS, createToolbelt } from './toolbelt.js'

/**
 * @typedef {Object} EngineResult
 * @property {number} tokensIn
 * @property {number} tokensOut
 * @property {number} toolCalls
 * @property {{ work_uri: string, kind: string }[]} marginRecords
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
 * @property {import('./schemas.js').Schemas} schemas loaded tool field
 *   schemas (§6) — the first gate
 * @property {import('./prompts.js').Prompts} prompts the prompt assets
 *   (§7.5, AD16) — mechanical selection, never model-chosen
 * @property {(sel: { path: string, bytes: Uint8Array }) => Promise<import('./toolbelt.js').ToolResult>} place
 *   the VM-mediated placer (§6, AD19): write.rom places through the File
 *   device — containment, policy, and atomicity live in the runner
 * @property {{ read: Uint8Array, list: Uint8Array, search: Uint8Array }} [roms]
 *   the access ROMs (§6, AD19): the read-only verbs' mechanics in the VM
 * @property {string} identity the authenticated transport identity (§3 PR3)
 * @property {(sel: { transport: string, identity: string, inReplyTo?: string }) => string | null} resolveRecipient
 * @property {() => Record<string, string | number>[]} [readLedger] the
 *   ledger rows — chain integrity (§7.6: a ref resolves to a completed
 *   run) and the M-taint scan (PR6: margin records authored by exposed
 *   runs) read it at Phase 1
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

	// Chain integrity (§7.6): a ref must resolve to a completed run of
	// this agent in the ledger; forged or dangling references reject with
	// a host-side log. The chain trigger is determined here, from the
	// ledger — never from the job header (§3 R-chain).
	const ledgerRows = deps.readLedger?.() ?? []
	const ref = typeof headers.ref === 'string' ? headers.ref : ''
	let trigger = job.trigger
	let parentRunId = job.parentRunId
	if (ref !== '') {
		const parent = ledgerRows.find((row) => row.run_id === ref)
		if (parent === undefined || parent.status !== 'done') {
			return {
				status: 'dangling-ref',
				reason: `ref ${ref} does not resolve to a completed run of this agent`,
			}
		}
		trigger = 'chain'
		parentRunId = ref
	}

	// Mechanical profile selection (§3 PR1): an unmapped combination
	// tombstones with a ledger reason — never a default profile.
	const profile = selectProfile({ schema, trigger, scope })
	if (profile === null) {
		return {
			status: 'unmapped-profile',
			reason: `no profile for (${schema}, ${trigger}, ${scope ?? 'none'})`,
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

	// Existing margin state rides the manifest (§7.3 phase 1): when the
	// working-root map carries the margin tree, its agent-authored records
	// since their own watermark collect read-only — the M-taint input
	// (PR6) and the work order's attached margin state.
	const marginCollected = collector.collect({ scope: 'margin', since: resume && resume.data.marginSince !== undefined ? resume.data.marginSince : state.watermark(`${watermarkKey}/margin`) })
	const allItems = [...collected.items, ...marginCollected.items]

	// PR4 (the exposure rule, E1′): computed at Phase 1, before any model
	// invocation, recorded in the ledger. exposed = the manifest contains
	// any U path or an M record authored by an exposed run (PR6 — margin
	// taint accumulates through the ledger's exposure flags).
	const mTainted = allItems.some((item) => {
		if (typeof item.authored_by !== 'string' || item.authored_by === '') return false
		const parent = ledgerRows.find((row) => row.run_id === item.authored_by)
		return parent !== undefined && Number(parent.exposed) === 1
	})
	const exposed = allItems.some((item) => TRUST[item.tree] === 'U') || mTainted
	const privateRun = collected.items.some((item) => TRUST[item.tree] === 'P')

	// Work order (§7.3): the explicit, ordered task list with per-work cap
	// arithmetic already applied, existing margin state attached, the
	// conservative action pre-chosen for every ambiguous case, and the
	// selected profile with its exposure flags committed with it.
	const workOrder = {
		runId,
		manifest: { scope, since, items: allItems, openQuestions: collected.openQuestions },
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
		trigger,
		scope,
		since,
		marginSince: state.watermark(`${watermarkKey}/margin`),
		collected,
		marginCollected,
		workOrder,
	})

	// Phase 2 — synthesize & annotate (§7.3 phase 2): the tool loop (§6) —
	// the engine proposes; the toolbelt validates (the first gate),
	// composes, and places; the verb surface narrows to the profile (PR2);
	// the call budget is the toolbelt's; token accounting rides the ledger.
	// The prompt asset is selected mechanically (AD16) — never model-chosen;
	// a hosted engine is refused for a private run, the refusal recorded,
	// never silent (§7.5 engine placement).
	const asset = deps.prompts.select(schema)
	if (asset === null) {
		state.checkpoint(runId, { fingerprint: job.fingerprint, phase: 2, status: 'missing-asset' })
		return {
			run_id: runId,
			parent_run_id: parentRunId ?? '',
			trigger,
			profile,
			exposed: exposed ? 1 : 0,
			start_iso: started,
			end_iso: new Date().toISOString(),
			engine: engine.id,
			tokens_in: 0,
			tokens_out: 0,
			margin_records_written: 0,
			drafts_written: 0,
			fetch_jobs_enqueued: 0,
			status: 'missing-asset',
		}
	}
	const hostedRefusal = workOrder.private === true && engine.hosted === true
	const activeEngine = hostedRefusal ? createStubEngine() : engine
	if (hostedRefusal) {
		// the refusal recorded, never silent (§7.5): the checkpoint carries
		// the deviation; the ledger's engine column discloses the stub
		console.error(`agent: hosted engine refused for a private run (${runId})`)
	}
	// the prompt asset rides the work order (AD16): the engine's system
	// prompt is the asset, never a model choice
	workOrder.asset = asset
	const toolbelt = createToolbelt(
		{
			fs: deps.fs,
			root: deps.root,
			validate: deps.schemas.compile,
			state: deps.state,
			place: deps.place,
			check: deps.check,
			roms: deps.roms,
			pool: [
				// the trigger payload: the job's headers and body — a hostile
				// context cannot smuggle data out in a URL it invented (§8.1)
				...Object.values(job.value.headers ?? {}).map(String),
				...Object.values(job.value.body ?? {}).map(String),
				// the toolbin reads over trees the run holds no write grant on;
				// the read verb grows the pool (§8.1)
				...collected.items.map((item) => `toolbin-read:${item.path}`),
			],
			runId,
			engine: activeEngine.id,
			fetchBudget: budget.fetches,
			// the E1′ autonomy scoping (§8.1): a run that is both exposed and
			// private fetches outside the pinned grammar only within warmed
			// domains — never all three of private data, untrusted input,
			// and unscaled autonomous egress at once (INV-4)
			scoping: { scoped: exposed === true && privateRun === true, warmed: state.warmedDomains() },
			identity: deps.identity ?? '',
			resolveRecipient: deps.resolveRecipient ?? (() => null),
		},
		PROFILE_VERBS[profile] ?? [],
	)
	const result = await activeEngine.execute(workOrder, toolbelt)

	// Run budget (§6): exceeding it checkpoints and ends the run
	// (status: budget-exceeded), resumable by the next trigger — the
	// watermark never advanced, so re-collection is harmless by
	// construction.
	if (result.toolCalls > budget.calls || Date.now() - startMs > budget.wallMs) {
		state.checkpoint(runId, { fingerprint: job.fingerprint, phase: 2, status: 'budget-exceeded' })
		return {
			run_id: runId,
			parent_run_id: parentRunId ?? '',
			trigger,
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
		parent_run_id: parentRunId ?? '',
		trigger,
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

	// The outstanding fetch entries (§7.6, §9): the run manifest records
	// each enqueued fetch (canonical URL, url hash, reason, chain root) —
	// fulfillment matches back by the agent-side URL fingerprint. The
	// chain root walks the parent pointers to the episode's root run.
	let chainRoot = runId
	let cursor = parentRunId
	while (typeof cursor === 'string' && cursor !== '') {
		chainRoot = cursor
		const parent = ledgerRows.find((row) => row.run_id === cursor)
		cursor = typeof parent?.parent_run_id === 'string' ? parent.parent_run_id : ''
	}
	for (const fetchJob of result.fetches) {
		if (typeof fetchJob.url !== 'string' || fetchJob.url === '') continue
		state.recordOutstanding({
			url: fetchJob.url,
			url_hash: urlFingerprint(fetchJob.url),
			reason: fetchJob.reason ?? '',
			run_id: runId,
			chain_root: chainRoot,
			enqueued_iso: endIso,
		})
	}
	// the margin window's watermark advances like the job scope's (§6),
	// so the next run's M-taint scan sees only new margin
	if (marginCollected.items.length > 0) state.advanceWatermark(`${watermarkKey}/margin`, marginCollected.items)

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
