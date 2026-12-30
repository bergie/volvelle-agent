// Node tests for the engine channel (AA1/AA6): the pi engine's tool loop,
// the output contract, token accounting, and the private-run refusal —
// driven by a fake pi binary; plus the stub engine's honest absence.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createStubEngine } from '../lib/engines/stub.js'
import { createPiEngine } from '../lib/engines/pi.js'

/** A fake pi: emits the canned stdout per invocation.
 *
 * @param {string[]} script one canned stdout per turn
 * @param {{ usage?: { input_tokens?: number, output_tokens?: number }[] }} [options]
 * @returns {typeof import('node:child_process').spawn}
 */
function fakeSpawn(script, options = {}) {
	let turns = 0
	return /** @type {any} */ (() => {
		// the script is one canned stdout per turn; once exhausted the fake
		// emits nothing — the loop sees a no-action turn and stops
		const stdout = turns < script.length ? script[turns] : ''
		turns++
		const usage = options.usage?.[Math.min(turns - 1, (options.usage?.length ?? 1) - 1)]
		const lines = [
			JSON.stringify({ type: 'session', version: 3 }),
			// the real envelope: the assistant content is a typed-part array,
			// the usage keys are input/output (pi 1.10's shape)
			...(usage === undefined ? [] : [JSON.stringify({ type: 'turn_end', usage: { input: usage.input_tokens, output: usage.output_tokens } })]),
			JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: stdout }] } }),
		].join('\n')
		return {
			stdout: { on(_event, handler) { handler(Buffer.from(lines)) } },
			on(event, handler) {
				if (event === 'close') handler(0)
			},
		}
	})
}

const asset = 'operating procedure'
const workOrder = {
	asset,
	exposed: true,
	private: false,
	budget: { calls: 200 },
	manifest: { scope: 'annotations', since: 0, items: [], openQuestions: [] },
}
const noop = async () => ({ ok: true, output: {} })
const marginPath = 'sys/margin/notes/rfc.md.rec'
const draftPath = 'notes/drafts/x.md.staged'
const fakePath = (path) => ({ ok: true, output: { path: `${path}.staged` } })

test('the pi engine drives the tool loop: proposals → results → proposals (§6)', async () => {
	const engine = createPiEngine({
		spawn: fakeSpawn([
			'{"verb":"read","fields":{"path":"notes/rfc.md","byte_offset":0,"max_bytes":64}}',
			'{"verb":"margin_write","fields":{"target_vfs_path":"notes/rfc.md","work_uri":"urn:ietf:rfc:4838","kind":"comment","body":"one inline line","anchor":"custody transfer"}}',
		]),
		usage: [{ input_tokens: 10, output_tokens: 5 }, { input_tokens: 20, output_tokens: 8 }],
	})
	/** @type {string[]} */
	const reads = []
	const toolbelt = {
		read: async (fields) => {
			reads.push(String(fields.path))
			return { ok: true, output: { chunk: 'custody transfer matters', doc_hash: '0a1b' } }
		},
		marginWrite: noop,
		list: noop,
		search: noop,
		draftWrite: noop,
		fetchEnqueue: noop,
		outboundStage: noop,
	}
	const result = await engine.execute(workOrder, toolbelt)
	// the read ran before the margin proposal; the loop returned after the
	// second turn emitted no actions
	assert.deepEqual(reads, ['notes/rfc.md'])
	assert.equal(result.toolCalls, 2)
	assert.equal(result.marginRecords.length, 1)
	assert.equal(result.marginRecords[0].kind, 'comment')
	assert.equal(result.marginRecords[0].work_uri, 'urn:ietf:rfc:4838')
})

test('token accounting rides the ledger (§9): the engine column discloses computed-by', async () => {
	const engine = createPiEngine({
		// the version pinned: the probe would call the real pi binary
		version: 'unknown',
		spawn: fakeSpawn(['no actions'], { usage: [{ input_tokens: 100, output_tokens: 40 }] }),
	})
	const result = await engine.execute(workOrder, stubToolbelt())
	assert.deepEqual(result, { tokensIn: 100, tokensOut: 40, toolCalls: 0, marginRecords: [], drafts: [], fetches: [] })
	assert.equal(engine.id, 'pi/unknown')
})

test('the output contract: fenced blocks and non-JSON lines are skipped, the read-back fences (§7.5)', async () => {
	const engine = createPiEngine({
		spawn: fakeSpawn([
			'```json\n{"verb":"margin_write","fields":{}}\n```\nnot json at all\n{"verb":"read","fields":{"path":"notes/rfc.md"}}\n',
		]),
	})
	const reads = []
	const toolbelt = {
		read: async (fields) => {
			reads.push(String(fields.path))
			return { ok: true, output: { chunk: 'x', doc_hash: 'h' } }
		},
		marginWrite: noop,
		list: noop,
		search: noop,
		draftWrite: noop,
		fetchEnqueue: noop,
		outboundStage: noop,
	}
	const result = await engine.execute(workOrder, toolbelt)
	// the fenced proposal was skipped; the non-JSON line fenced, not fatal;
	// the bare read proposed and ran
	assert.deepEqual(reads, ['notes/rfc.md'])
	assert.equal(result.toolCalls, 1)
})

test('the call budget is enforced in the loop — the excess fails closed (§6)', async () => {
	const engine = createPiEngine({
		spawn: fakeSpawn([
			'{"verb":"read","fields":{"path":"notes/a.md"}}\n{"verb":"read","fields":{"path":"notes/b.md"}}\n{"verb":"read","fields":{"path":"notes/c.md"}}\n{"verb":"read","fields":{"path":"notes/d.md"}}\n',
		]),
	})
	const toolbelt = {
		read: async () => ({ ok: true, output: { chunk: 'x', doc_hash: 'h' } }),
		marginWrite: async (fields) => fakePath(`sys/margin/${String(fields.target_vfs_path).split('/').pop()}.rec`),
		draftWrite: async (fields) => fakePath(`notes/drafts/${String(fields.slug)}.md`),
		list: noop,
		search: noop,
		fetchEnqueue: noop,
		outboundStage: noop,
	}
	const result = await engine.execute({ ...workOrder, budget: { calls: 3 } }, toolbelt)
	assert.equal(result.toolCalls, 3, 'the fourth call never ran')
})

test('an unknown verb refuses as the tool result — the engine proposes again (PR2)', async () => {
	const engine = createPiEngine({
		spawn: fakeSpawn([
			'{"verb":"delete_tree","fields":{"path":"notes/"}}\n{"verb":"read","fields":{"path":"notes/rfc.md"}}\n',
		]),
	})
	const reads = []
	const toolbelt = {
		read: async (fields) => {
			reads.push(String(fields.path))
			return { ok: true, output: { chunk: 'x', doc_hash: 'h' } }
		},
		marginWrite: noop,
		list: noop,
		search: noop,
		draftWrite: noop,
		fetchEnqueue: noop,
		outboundStage: noop,
	}
	const result = await engine.execute(workOrder, toolbelt)
	assert.deepEqual(reads, ['notes/rfc.md'])
})

test('the stub engine executes the work order with honest absence', async () => {
	const engine = createStubEngine()
	const result = await engine.execute(workOrder, stubToolbelt())
	assert.deepEqual(result, { tokensIn: 0, tokensOut: 0, toolCalls: 0, marginRecords: [], drafts: [], fetches: [] })
	assert.equal(engine.hosted, undefined, 'the stub is not a hosted engine')
})

/** @returns {any} */
function stubToolbelt() {
	return {
		read: async () => ({ ok: true, output: { chunk: '', doc_hash: null } }),
		list: async () => ({ ok: true, output: { entries: [] } }),
		search: async () => ({ ok: true, output: { matches: [] } }),
		marginWrite: async () => ({ ok: true, output: {} }),
		draftWrite: async () => ({ ok: true, output: {} }),
		fetchEnqueue: async () => ({ ok: true, output: {} }),
		outboundStage: async () => ({ ok: true, output: {} }),
	}
}

test('the read-back fences use per-run random delimiters (§7.5)', async () => {
	/** A capturing fake pi: records each turn's prompt, emits the canned
	 * stdout per turn.
	 *
	 * @param {string[]} script
	 * @param {string[][]} sink prompt capture
	 */
	const capturingSpawn = (script, sink) =>
		/** @type {any} */ ((_command, args) => {
			sink.push(args.map(String))
			const stdout = sink.length <= script.length ? script[sink.length - 1] : ''
			const lines = [
				JSON.stringify({ type: 'session', version: 3 }),
				JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: stdout }] } }),
			].join('\n')
			return {
				stdout: { on(_event, handler) { handler(Buffer.from(lines)) } },
				on(event, handler) {
					if (event === 'close') handler(0)
				},
			}
		})
	const toolbelt = {
		read: async () => ({ ok: true, output: { chunk: 'Custody transfer matters here', doc_hash: '0a1b' } }),
	}
	/** @returns {string} the first fence id in a prompt */
	const fenceId = (args) => {
		const prompt = args[args.length - 1]
		const match = /fence ([0-9a-f]+)/.exec(prompt)
		return match === null ? '' : match[1]
	}
	// run one: a proposal, then a stop turn
	const sinkA = []
	const engineA = createPiEngine({ spawn: capturingSpawn(['{"verb":"read","fields":{"path":"notes/rfc.md","byte_offset":0,"max_bytes":64}}', ''], sinkA), version: 'test' })
	await engineA.execute({ ...workOrder }, toolbelt)
	assert.ok(sinkA.length >= 2, 'the loop turned twice')
	const transcriptA = sinkA[1].join(' ')
	assert.match(transcriptA, /--- tool result \(fence [0-9a-f]+\) ---/)
	assert.match(transcriptA, /--- end fence [0-9a-f]+ ---/)
	assert.match(transcriptA, /--- agent-authored actions \(fence [0-9a-f]+\) ---/)
	const idA = fenceId(sinkA[1])
	assert.ok(new Set(transcriptA.match(/fence [0-9a-f]+/g) ?? []).size === 1, 'one run carries exactly one delimiter')
	// run two: a fresh delimiter — stored text carrying run one's closing
	// marker cannot break run two's fence
	const sinkB = []
	const engineB = createPiEngine({ spawn: capturingSpawn(['{"verb":"read","fields":{"path":"notes/rfc.md","byte_offset":0,"max_bytes":64}}', ''], sinkB), version: 'test' })
	await engineB.execute({ ...workOrder }, toolbelt)
	const idB = fenceId(sinkB[1])
	assert.notEqual(idA, idB, 'each run draws its own delimiter')
})
