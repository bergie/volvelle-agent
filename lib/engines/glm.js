// SPDX-License-Identifier: EUPL-1.2
// The Z.ai GLM engine (AA1/AA6): one OpenAI-compatible chat-completions
// call per turn — the prompt asset is the system prompt, the transcript
// rides as user messages, and the model emits its proposed actions as
// JSON lines (the same wire contract the pi engine parses, §6). The
// engine never executes tools (INV-1): it proposes; the harness and the
// VM dispose. Token accounting rides the usage envelope; computed-by is
// glm/<model> provenance (§9), never a contract.
//
// A hosted engine is an egress sink for prompt content (§7.5 engine
// placement): the harness refuses one for a run whose work order holds
// private trees unless the host records the deviation (--hosted-private,
// INV-5's never-widened rule) — the refusal and the disclosure are the
// harness's (executeRun), never this engine's.

// @ts-check

import { parseActions, renderWorkOrder } from './pi.js'

/** @typedef {import('./stub.js').Engine} Engine */

/**
 * @param {{ model?: string, baseUrl?: string, apiKey?: string, fetch?: typeof fetch }} [options]
 *   `apiKey` DEFAULTs to the ZAI_API_KEY environment variable; `baseUrl`
 *   DEFAULTs to Z.ai's coding-plan endpoint (the subscription-covered
 *   path pi's own provider uses) — the open-platform v4 endpoint is
 *   reachable by overriding ZAI_BASE_URL; `fetch` is injectable for
 *   tests — a run never reaches the network through anything but this
 *   engine's own transport (INV-1)
 * @returns {Engine}
 */
export function createGlmEngine(options = {}) {
	const model = options.model ?? process.env.GLM_MODEL ?? 'glm-5.3-flash'
	const baseUrl = (options.baseUrl ?? process.env.ZAI_BASE_URL ?? 'https://api.z.ai/api/coding/paas/v4').replace(/\/$/, '')
	const apiKey = options.apiKey ?? process.env.ZAI_API_KEY ?? ''
	const doFetch = options.fetch ?? fetch
	/** The prompt asset — the harness selects it (AD16); set per execute. */
	let system = ''

	return {
		id: `glm/${model}`,
		hosted: true,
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
						transcript.push({ role: 'user', content: `Result: ${JSON.stringify(output)}` })
					} else {
						// the refusal returns as the tool result — the engine sees
						// the reasons and may propose again, within the budget
						transcript.push({ role: 'user', content: `Refused: ${outcome.error}` })
					}
				}
				// the read-back fencing (§7.5): the model's own proposals wrap
				// in the per-run fence, labeled agent-authored, never peer
				// prose — stored text cannot close it
				const fenceId = randomFence()
				transcript.push({
					role: 'user',
					content: `--- agent-authored actions (fence ${fenceId}) ---\n${actions.map((a) => JSON.stringify(a)).join('\n')}\n--- end fence ${fenceId} ---`,
				})
			}
			return { tokensIn, tokensOut, toolCalls, marginRecords, drafts, fetches }
		},
	}

	/**
	 * One chat-completions call. The system prompt is the asset; the
	 * transcript rides as user messages.
	 *
	 * @param {{ role: string, content: string }[]} messages
	 * @returns {Promise<{ text: string, tokensIn: number, tokensOut: number }>}
	 */
	async function turn(messages) {
		// streaming: the reasoning model can hold a non-streamed response
		// past any sane headers timeout — the SSE deltas keep the connection
		// alive and carry the usage envelope on the final chunk
		const response = await doFetch(`${baseUrl}/chat/completions`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				...(apiKey === '' ? {} : { authorization: `Bearer ${apiKey}` }),
			},
			body: JSON.stringify({
				model,
				messages: [
					{ role: 'system', content: system },
					...messages.map((message) => ({ role: message.role, content: message.content })),
				],
				temperature: 0.2,
				stream: true,
				stream_options: { include_usage: true },
			}),
		})
		if (!response.ok || response.body === null) {
			const detail = response.body === null ? '' : await response.text().catch(() => '')
			throw new Error(`glm: the API refused the turn (${response.status}${detail === '' ? '' : `: ${detail.slice(0, 200)}`})`)
		}
		// the SSE envelope: `data: {json}` lines, terminated by `data: [DONE]`
		let text = ''
		let tokensIn = 0
		let tokensOut = 0
		const reader = response.body.getReader()
		const decoder = new TextDecoder()
		let buffer = ''
		for (;;) {
			const { done, value } = await reader.read()
			if (done) break
			buffer += decoder.decode(value, { stream: true })
			let at = buffer.indexOf('\n')
			while (at !== -1) {
				const line = buffer.slice(0, at).trim()
				buffer = buffer.slice(at + 1)
				at = buffer.indexOf('\n')
				if (!line.startsWith('data:')) continue
				const payload = line.slice('data:'.length).trim()
				if (payload === '' || payload === '[DONE]') continue
				try {
					const chunk = /** @type {any} */ (JSON.parse(payload))
					const delta = chunk?.choices?.[0]?.delta
					if (typeof delta?.content === 'string') text += delta.content
					if (chunk?.usage) {
						tokensIn = Number(chunk.usage.prompt_tokens ?? tokensIn)
						tokensOut = Number(chunk.usage.completion_tokens ?? tokensOut)
					}
				} catch {
					// a partial or non-JSON line: the next chunk completes it —
					// skip and keep reading
				}
			}
		}
		return { text, tokensIn, tokensOut }
	}
}

/**
 * The per-turn fence delimiter — per-run randomness lives at the execute
 * scope; each echoed actions block draws its own (§7.5).
 *
 * @returns {string}
 */
function randomFence() {
	const bytes = new Uint8Array(12)
	crypto.getRandomValues(bytes)
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
