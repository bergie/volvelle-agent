// SPDX-License-Identifier: EUPL-1.2
// The pi engine (AA1/AA6): one pi -p invocation per turn — the prompt
// asset is the system prompt, the transcript is the user content, and the
// model emits its proposed actions as JSON lines. The engine never
// executes tools (INV-1): it proposes; the harness and the VM dispose.
// Token accounting rides the ledger's engine column (§9); computed-by is
// pi/<version> provenance, never a contract.
//
// A hosted engine is an egress sink for prompt content: the harness
// refuses to compose one for a run whose work order holds private trees
// (§7.5 engine placement) — the private-run refusal is the harness's
// (executeRun), and the run proceeds with honest absence.

// @ts-check

import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'

/**
 * @typedef {Object} ProposedAction
 * @property {string} verb
 * @property {Record<string, unknown>} fields
 */

/**
 * Parse the model's output: one JSON object per line; blank lines, fence
 * lines, and non-JSON lines are skipped — the unparsed lines come back
 * labeled, and the read-back fencing wraps them in the transcript (§7.5).
 * The wire verb is the schema name; the WIRE map resolves the toolbelt's
 * method name once, at parse time.
 */
const WIRE = {
	read: 'read',
	list: 'list',
	search: 'search',
	margin_write: 'marginWrite',
	draft_write: 'draftWrite',
	fetch_enqueue: 'fetchEnqueue',
	outbound_stage: 'outboundStage',
	edition_write: 'editionWrite',
	run_tool: 'runTool',
}

/**
 * Parse the model's output: one JSON object per line; blank lines, fence
 * lines, and non-JSON lines are skipped — the unparsed lines come back
 * labeled, and the read-back fencing wraps them in the transcript (§7.5).
 *
 * @param {string} text
 * @returns {{ actions: ProposedAction[], unparsed: string[] }}
 */
export function parseActions(text) {
	/** @type {ProposedAction[]} */
	const actions = []
	/** @type {string[]} */
	const unparsed = []
	// a fenced block is the model quoting context (the read-back fences,
	// §7.5) — never a proposal: the whole fence is skipped
	let inFence = false
	for (const line of String(text).split('\n')) {
		const trimmed = line.trim()
		if (trimmed.startsWith('```')) {
			inFence = !inFence
			continue
		}
		if (inFence || trimmed === '') continue
		try {
			const value = JSON.parse(trimmed)
			if (value && typeof value === 'object' && typeof /** @type {any} */ (value).verb === 'string') {
				// the wire verb is the schema name (margin_write); the toolbelt
				// method is its camelCase twin — mapped here, once
				const wire = /** @type {any} */ (value).verb
				actions.push({ verb: WIRE[wire] ?? wire, fields: /** @type {any} */ (value).fields ?? {} })
				continue
			}
			unparsed.push(line)
		} catch {
			unparsed.push(line)
		}
	}
	return { actions, unparsed }
}

/**
 * Render the work order into the user content — plain text,
 * deterministically rendered, the same every replay.
 *
 * @param {Record<string, unknown>} workOrder
 * @returns {string}
 */
export function renderWorkOrder(workOrder) {
	return `Work order:\n\n${JSON.stringify(workOrder, null, '\t')}\n\nPropose your tool calls as JSON lines now — one object per line, no prose, no fences. workOrder.tools carries the exact verb surface and each field's name, type, and bounds; match the field names exactly. When you have nothing more to propose, emit no JSON lines at all.`
}

/**
 * @param {{ command?: string, version?: string, spawn?: typeof spawn, hosted?: boolean }} [options]
 *   `hosted` marks the engine an egress sink (§7.5 engine placement): a
 *   hosted engine never serves a run whose mounts include private trees —
 *   DEFAULT true, the conservative reading, since the pi CLI may be
 *   configured to a hosted provider; a host running a local model
 *   explicitly records the narrower surface with `hosted: false`
 * @returns {import('./stub.js').Engine}
 */
export function createPiEngine(options = {}) {
	const command = options.command ?? 'pi'
	const version = options.version ?? piVersion(command)
	const run = options.spawn ?? spawn
	const hosted = options.hosted ?? true
	/** The prompt asset — the harness selects it (AD16); empty until set. */
	let system = ''

	return {
		id: `pi/${version}`,
		hosted,
		/**
		 * The tool loop (§6): the engine proposes; the toolbelt validates,
		 * composes, and places; the results return as the tool result.
		 *
		 * @param {Record<string, unknown>} workOrder
		 * @param {import('./toolbelt.js').Toolbelt} toolbelt
		 * @returns {Promise<import('./stub.js').EngineResult>}
		 */
		async execute(workOrder, toolbelt) {
			if (typeof workOrder.asset !== 'string') throw new Error('work order carries no prompt asset')
			system = workOrder.asset
			// the read-back fence (§7.5): a per-run random delimiter. Stored
			// text — hostile feed items, poisoned margin records — cannot
			// carry a closing marker for a delimiter that exists only here
			// and now; the structural gates carry the weight regardless.
			// Machine-authored content is labeled as such; every other stored
			// surface is quoted material
			const fenceId = randomBytes(12).toString('hex')
			/**
			 * @param {string} label
			 * @param {string} body
			 */
			const fence = (label, body) =>
				`--- ${label} (fence ${fenceId}) ---\n${body}\n--- end fence ${fenceId} ---`
			/** @type {{ role: string, content: string }[]} */
			const transcript = [{ role: 'user', content: renderWorkOrder(workOrder) }]
			let tokensIn = 0
			let tokensOut = 0
			let toolCalls = 0
			/** @type {{ path: string, work_uri?: string, kind: string }[]} */
			const marginRecords = []
			/** @type {{ slug: string }[]} */
			const drafts = []
			/** @type {{ url?: string, citation?: string, reason: string }[]} */
			const fetches = []
			for (;;) {
				const response = await turn(transcript)
				tokensIn += response.tokensIn
				tokensOut += response.tokensOut
				const { actions } = parseActions(response.text)
				if (actions.length === 0) break
				for (const action of actions) {
					if (toolCalls + 1 > Number(workOrder.budget?.calls ?? 0)) {
						return { tokensIn, tokensOut, toolCalls, marginRecords, drafts, fetches }
					}
					toolCalls++
					const runner = /** @type {any} */ (toolbelt)[action.verb]
					if (runner === undefined) {
						transcript.push({ role: 'user', content: `Refused: unknown verb ${action.verb}` })
						continue
					}
					const outcome = await runner(action.fields)
					if (outcome.ok) {
						// the composed artifacts surface through the result (§6);
						// the accepted proposal is the record of what the run wrote
						const output = outcome.output ?? {}
						if (action.verb === 'marginWrite') {
							marginRecords.push({
								work_uri: String(action.fields.work_uri),
								kind: String(action.fields.kind),
							})
						} else if (action.verb === 'draftWrite' && typeof output.path === 'string') {
							drafts.push({ slug: String(action.fields.slug) })
						} else if (action.verb === 'fetchEnqueue' && typeof output.id === 'string') {
							// the composed canonical URL (§8.1) outranks the model's
							// claim — the outstanding entry keys on it (§7.6)
							fetches.push({
								...(typeof output.url === 'string' && output.url !== ''
									? { url: String(output.url) }
									: typeof action.fields.url === 'string'
										? { url: String(action.fields.url) }
										: {}),
								...(typeof action.fields.citation === 'string' ? { citation: String(action.fields.citation) } : {}),
								reason: String(action.fields.reason),
							})
						}
						transcript.push({ role: 'user', content: fence('tool result', JSON.stringify(output)) })
					} else {
						// the refusal returns as the tool result — the engine sees
						// the reasons and may propose again, within the budget
						transcript.push({ role: 'user', content: `Refused: ${outcome.error}` })
					}
				}
				// the read-back fencing (§7.5): the model's own proposals wrap
				// in the per-run fence, labeled agent-authored, never peer
				// prose — stored text cannot close it
				transcript.push({
					role: 'user',
					content: fence('agent-authored actions', actions.map((a) => JSON.stringify(a)).join('\n')),
				})
			}
			return { tokensIn, tokensOut, toolCalls, marginRecords, drafts, fetches }
		},
	}

/**
 * The engine's version: `pi --version` — the computed-by provenance
 * (pi/<version>), one probe at construction.
 *
 * @param {string} command
 * @returns {string}
 */
function piVersion(command) {
	const probe = spawnSync(command, ['--version'], { encoding: 'utf8' })
	const text = typeof probe.stdout === 'string' ? probe.stdout.trim() : ''
	return text === '' ? 'unknown' : text.split('\n')[0]
}

	/**
	 * One pi -p invocation. The system prompt is the asset; the transcript
	 * is the user content.
	 *
	 * @param {{ role: string, content: string }[]} messages
	 * @returns {Promise<{ text: string, tokensIn: number, tokensOut: number }>}
	 */
	async function turn(messages) {
		const prompt = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n\n')
		const child = run(command, ['-p', '--mode', 'json', '--no-tools', '--system-prompt', system, prompt], {
			stdio: ['ignore', 'pipe', 'pipe'],
		})
		/** @type {string} */
		let stdout = ''
		child.stdout?.on('data', (chunk) => {
			stdout += String(chunk)
		})
		const code = await new Promise((resolve, reject) => {
			child.on('error', reject)
			child.on('close', resolve)
		})
		if (code !== 0) throw new Error(`pi exited ${code}`)
		// the session envelope: one JSON object per line; the assistant's
		// text rides the message events; the usage rides the turn ends
		let text = ''
		let inTokens = 0
		let outTokens = 0
		for (const line of stdout.split('\n')) {
			if (line.trim() === '') continue
			try {
				const event = JSON.parse(line)
				const message = /** @type {any} */ (event).message
				if (event.type === 'message_end' && message?.role === 'assistant') {
					// the assistant content is a typed-part array: the text
					// parts carry the proposal lines, the thinking parts are
					// the model's own scratch — never proposals
					if (Array.isArray(message.content)) {
						text = message.content
							.filter((/** @type {any} */ part) => part.type === 'text')
							.map((/** @type {any} */ part) => String(part.text ?? ''))
							.join('')
					} else if (typeof message.content === 'string') {
						text = message.content
					}
				}
				const usage = /** @type {any} */ (event).usage ?? message?.usage
				if (usage && typeof usage === 'object') {
					// the envelope's usage keys: input/output (the tokens
					// count), with the legacy snake_case accepted
					inTokens = Number(usage.input ?? usage.input_tokens ?? usage.inputTokens ?? inTokens)
					outTokens = Number(usage.output ?? usage.output_tokens ?? usage.outputTokens ?? outTokens)
				}
			} catch {
				// non-JSON lines are skipped — the envelope's protocol noise
			}
		}
		return { text, tokensIn: inTokens, tokensOut: outTokens }
	}
}
