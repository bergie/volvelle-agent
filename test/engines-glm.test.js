// Node tests for the Z.ai GLM engine (AA1/AA6): the tool loop over the
// OpenAI-compatible envelope — same wire contract as the pi engine, one
// HTTPS call per turn through an injected transport (INV-1: the engine's
// own transport is the only egress), token accounting from the usage
// envelope, and the §7.5 deviation semantics around the harness's
// hosted-engine refusal.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGlmEngine } from '../lib/engines/glm.js'
import { executeRun } from '../lib/runs.js'
import { createStubEngine } from '../lib/engines/stub.js'
import { loadPrompts } from '../lib/prompts.js'
import { loadSchemas } from '../lib/schemas.js'
import { createState } from '../lib/state.js'
import { makeCollector } from '../lib/collect.js'
import { MemoryFs } from '../lib/fs-port.js'
import { fingerprint } from '../lib/ids.js'
import { createChecker } from '../lib/check.js'
import { createPlacer } from '../lib/write.js'
import { readFileSync } from 'node:fs'

const checkRom = new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url)))
const writeRom = new Uint8Array(readFileSync(new URL('../toolbin/write.rom', import.meta.url)))
const encoder = new TextEncoder()

/** A fake OpenAI-compatible streaming transport: one canned assistant
 * content per call, carried as SSE deltas with a usage chunk.
 *
 * @param {string[]} script one assistant content per call
 * @param {{ url?: string[], body?: any[], usage?: { prompt_tokens?: number, completion_tokens?: number }[] }} sink captured calls
 */
function fakeFetch(script, sink) {
	let calls = 0
	return /** @type {any} */ (async (_url, init) => {
		const index = calls++
		sink.url?.push(String(_url))
		sink.body?.push(init !== undefined ? JSON.parse(String(init.body)) : undefined)
		const usage = sink.usage?.[Math.min(index, (sink.usage?.length ?? 1) - 1)]
		const content = index < script.length ? script[index] : ''
		const lines = []
		for (const piece of content.match(/[\s\S]{1,80}/g) ?? []) {
			lines.push('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }))
		}
		lines.push('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: usage?.prompt_tokens ?? 7, completion_tokens: usage?.completion_tokens ?? 3 } }))
		lines.push('data: [DONE]')
		const sse = lines.join('\n') + '\n'
		return {
			ok: true,
			status: 200,
			body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(sse)); controller.close() } }),
			text: async () => '',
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

test('the GLM engine drives the tool loop over the OpenAI-compatible envelope (§6)', async () => {
	/** @type {{ url: string[], body: any[] }} */
	const sink = { url: [], body: [] }
	const engine = createGlmEngine({
		fetch: fakeFetch([
			'{"verb":"margin_write","fields":{"target_vfs_path":"notes/rfc.md","work_uri":"urn:ietf:rfc:4838","kind":"comment","body":"one inline line","anchor":"custody transfer"}}',
			'',
		], sink),
		apiKey: 'test-key',
	})
	const calls = []
	const toolbelt = {
		marginWrite: async (fields) => {
			calls.push(fields)
			return { ok: true, output: { path: 'sys/margin/notes/rfc.md.rec' } }
		},
	}
	const result = await engine.execute(workOrder, toolbelt)
	assert.equal(calls.length, 1, 'the proposed margin_write ran once')
	assert.equal(result.tokensIn, 14, 'usage accumulates across the turns')
	assert.equal(result.tokensOut, 6)
	assert.equal(result.toolCalls, 1)
	assert.deepEqual(result.marginRecords, [{ work_uri: 'urn:ietf:rfc:4838', kind: 'comment' }])
	// the request shape: the asset is the system prompt, the work order
	// rides as the first user message
	assert.equal(sink.body?.[0]?.model, 'glm-5.3-flash')
	assert.equal(sink.body?.[0]?.messages?.[0]?.role, 'system')
	assert.match(sink.body?.[0]?.messages?.[0]?.content, /operating procedure/)
	assert.match(sink.body?.[0]?.messages?.[1]?.content, /Work order:/)
	// the endpoint: Z.ai's OpenAI-compatible v4 path
	assert.match(sink.url?.[0] ?? '', /\/chat\/completions$/)
})

test('a refused turn throws — the run fails honestly, never silently (§7.2)', async () => {
	const engine = createGlmEngine({
		fetch: /** @type {any} */ (async () => ({ ok: false, status: 401, text: async () => 'bad key' })),
	})
	await assert.rejects(() => engine.execute(workOrder, {}), /401/)
})

test('the missing prompt asset fails the run before any network call (§6)', async () => {
	let called = false
	const engine = createGlmEngine({ fetch: /** @type {any} */ (async () => { called = true; return { ok: true, json: async () => ({}) } }) })
	await assert.rejects(() => engine.execute({}, {}), /no prompt asset/)
	assert.equal(called, false, 'no egress without the asset')
})

test('the hosted refusal stands without the recorded deviation; the deviation unlocks it (§7.5, INV-5)', async () => {
	/** A runs harness with a hosted private run. */
	function harness(allowHostedPrivate) {
		const fs = new MemoryFs()
		fs.write('notes/vault.md', encoder.encode('# vault\n'))
		fs.write('sys/annotations/rfc.rec', encoder.encode('id: h-0123456789abcdef\n\nkind: question\n'))
		const roms = Object.fromEntries(
			['read', 'list', 'search', 'verify'].map((name) => [
				name,
				new Uint8Array(readFileSync(new URL(`../toolbin/${name}.rom`, import.meta.url))),
			]),
		)
		return {
			fs,
			root: 'apps/agent',
			state: createState(new MemoryFs()),
			// the real collector: the notes fixture is P-class, so the run
			// computes private and the §7.5 placement rule applies
			collector: makeCollector({ fs, map: { annotations: 'sys/annotations', notes: 'notes' } }),
			engine: createGlmEngine({ fetch: fakeFetch([''], {}) }),
			prompts: loadPrompts(new URL('../prompts', import.meta.url).pathname),
			schemas: loadSchemas(new URL('../schemas', import.meta.url).pathname),
			place: createPlacer({ fs, rom: writeRom }).place,
			check: createChecker({ fs, rom: checkRom }).check,
			roms,
			identity: 'local',
			resolveRecipient: () => null,
			...(allowHostedPrivate === undefined ? {} : { allowHostedPrivate }),
		}
	}
	const bytes = encoder.encode('schema: agent/review\n\nscope: annotations\n--end--\n')
	const job = {
		file: '00000001.msg',
		id: 'j1',
		fingerprint: fingerprint(bytes),
		value: { headers: { schema: 'agent/review' }, body: { scope: 'annotations' } },
		trigger: 'device',
		owner: true,
	}
	// DEFAULT: the hosted engine runs the stub for a private run, disclosed
	const refused = await executeRun(harness(), job)
	assert.equal(refused.status, 'done')
	assert.equal(refused.engine, 'stub/0', 'the ledger discloses the stub')
	// the recorded deviation: the hosted engine serves the run
	const allowed = await executeRun(harness(true), job)
	assert.equal(allowed.status, 'done')
	assert.match(allowed.engine, /^glm\//, 'the ledger names the engine that ran')
	// the stub control, for contrast
	const stubbed = await executeRun({ ...harness(), engine: createStubEngine() }, job)
	assert.equal(stubbed.engine, 'stub/0')
})
