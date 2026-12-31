// Node tests for the research chains (§7.6) and deterministic rollback
// (§9): outstanding fetch entries, ledger-matched fulfillment, the one
// follow-up per parent, the depth budget, chain integrity, the fan-out
// gate, and the run_id purge with AD3 quarantine.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as noflo from '@noflo/noflo'

import { CHAIN_DEPTH, BUDGETS } from '../lib/budget.js'
import { parseRecFile } from '../lib/collect.js'
import { makeCollector } from '../lib/collect.js'
import { loadPrompts } from '../lib/prompts.js'
import { loadSchemas } from '../lib/schemas.js'
import { MemoryFs } from '../lib/fs-port.js'
import { urlFingerprint } from '../lib/ids.js'
import { readRows, appendRow } from '../lib/ledger.js'
import { chainDepth as walkDepth, createComponent as createFulfill } from '../components/agent/Fulfill.js'
import { executeRun } from '../lib/runs.js'
import { appendRollbackRow, rollback } from '../lib/rollback.js'
import { createState } from '../lib/state.js'
import { PROFILE_VERBS, createToolbelt } from '../lib/toolbelt.js'
import { createChecker } from '../lib/check.js'
import { readFileSync } from 'node:fs'

// the real check.rom gate (§6) and the purge.rom the rollback runs
const checkRom = new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url)))
// the access ROMs (§6, AD19): the read-only verbs' mechanics run in the VM
const roms = {
	read: new Uint8Array(readFileSync(new URL('../toolbin/read.rom', import.meta.url))),
	list: new Uint8Array(readFileSync(new URL('../toolbin/list.rom', import.meta.url))),
	search: new Uint8Array(readFileSync(new URL('../toolbin/search.rom', import.meta.url))),
	verify: new Uint8Array(readFileSync(new URL('../toolbin/verify.rom', import.meta.url))),
}
const purgeRom = new Uint8Array(readFileSync(new URL('../toolbin/purge.rom', import.meta.url)))
const writeRom = new Uint8Array(readFileSync(new URL('../toolbin/write.rom', import.meta.url)))

const IP = noflo.IP

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** A run harness over the memory backend.
 *
 * @param {{ readLedger?: () => Record<string, string | number>[], engine?: (workOrder: any, toolbelt: any) => Promise<any> }} [options]
 */
function harness(options = {}) {
	const fs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	const prompts = loadPrompts(new URL('../prompts', import.meta.url).pathname)
	const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)
	return {
		fs,
		stateFs,
		state,
		ledgerPath: 'ledger.tsv',
		root: 'apps/agent',
		collector: makeCollector({ fs, map: {} }),
		prompts,
		schemas,
		place: async ({ path, bytes }) => {
			const staged = `scratch/${path.split('/').pop()}`
			fs.write(staged, bytes)
			return { ok: true, output: { path: staged }, staged: { path: staged, verb: 'placement' } }
		},
		check: createChecker({ fs, rom: checkRom }).check,
		roms,
		identity: 'local',
		resolveRecipient: () => null,
		readLedger: options.readLedger,
		engine: { id: 'spy/0', execute: options.engine ?? (async () => ({ tokensIn: 0, tokensOut: 0, toolCalls: 0, marginRecords: [], drafts: [], fetches: [] })) },
	}
}

/** @returns {any} */
const spoolJob = (headers, body, extra = {}) => {
	const value = { headers, body }
	const bytes = encoder.encode(`${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${Object.entries(body).map(([k, v]) => `${k}: ${v}`).join('\n')}\n--end--\n`)
	return {
		file: '00000001.msg',
		id: /** @type {any} */ (value).id ?? `batch-test-${urlFingerprint(String(bytes).length)}`,
		fingerprint: urlFingerprint(JSON.stringify(headers)),
		value,
		trigger: 'device',
		owner: true,
		...extra,
	}
}

test('outstanding fetch entries record at Phase 3 keyed by the canonical URL fingerprint (§7.6, §9)', async () => {
	const h = harness({
		engine: async () => ({ tokensIn: 0, tokensOut: 0, toolCalls: 1, marginRecords: [], drafts: [], fetches: [{ url: 'https://doi.org/10.1234/zenodo.9999', reason: 'a cited source' }] }),
	})
	const row = await executeRun(h, spoolJob({ schema: 'agent/review' }, { scope: 'annotations' }))
	assert.equal(row.status, 'done')
	// the entry keys on the agent-side fingerprint of the canonical URL
	const entry = h.state.outstanding(urlFingerprint('https://doi.org/10.1234/zenodo.9999'))
	assert.ok(entry, 'the outstanding entry recorded')
	assert.equal(entry.url, 'https://doi.org/10.1234/zenodo.9999')
	assert.equal(entry.reason, 'a cited source')
	assert.equal(entry.run_id, row.run_id)
	// a root run is its own chain root
	assert.equal(entry.chain_root, row.run_id)
})

test('the outstanding chain_root walks the parent pointers to the episode root (§7.6)', async () => {
	const rows = [{ run_id: 'root-run', parent_run_id: '', status: 'done', exposed: '0' }]
	const h = harness({
		readLedger: () => rows,
		engine: async () => ({ tokensIn: 0, tokensOut: 0, toolCalls: 1, marginRecords: [], drafts: [], fetches: [{ url: 'https://example.com/x', reason: 'r' }] }),
	})
	const row = await executeRun(h, spoolJob({ schema: 'agent/review', ref: 'root-run' }, { scope: 'read-later' }, { trigger: 'device' }))
	assert.equal(row.status, 'done')
	assert.equal(row.trigger, 'chain', 'the chain trigger comes from the ledger, not the header')
	assert.equal(row.parent_run_id, 'root-run')
	const entry = h.state.outstanding(urlFingerprint('https://example.com/x'))
	assert.equal(/** @type {any} */ (entry).chain_root, 'root-run')
})

test('chain integrity: a ref must resolve to a completed run; forged refs reject (§7.6)', async () => {
	const h = harness()
	const row = await executeRun(h, spoolJob({ schema: 'agent/review', ref: 'batch-20990101-00-deadbeef' }, { scope: 'annotations' }))
	assert.deepEqual(row, { status: 'dangling-ref', reason: 'ref batch-20990101-00-deadbeef does not resolve to a completed run of this agent' })
	// a ref to a run still open (not done) rejects the same way
	const h2 = harness({ readLedger: () => [{ run_id: 'open-run', parent_run_id: '', status: 'budget-exceeded' }] })
	const row2 = await executeRun(h2, spoolJob({ schema: 'agent/review', ref: 'open-run' }, { scope: 'annotations' }))
	assert.equal(row2.status, 'dangling-ref')
})

test('the fan-out gate: the per-run fetch budget fails closed at the tool layer (§7.6)', async () => {
	const fs = new MemoryFs()
	const state = createState(new MemoryFs())
	const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)
	const toolbelt = createToolbelt(
		{ fs, root: 'apps/agent', validate: schemas.compile, state, place: async () => ({ ok: true, output: {} }), check: createChecker({ fs, rom: checkRom }).check,
		roms, pool: ['https://example.com/a', 'https://example.com/b', 'https://example.com/c'], runId: 'r', engine: 'stub/0', fetchBudget: 2 },
		PROFILE_VERBS['R-own'],
	)
	assert.equal((await toolbelt.fetchEnqueue({ url: 'https://example.com/a', reason: 'r' })).ok, true)
	assert.equal((await toolbelt.fetchEnqueue({ url: 'https://example.com/b', reason: 'r' })).ok, true)
	const excess = await toolbelt.fetchEnqueue({ url: 'https://example.com/c', reason: 'r' })
	assert.equal(excess.ok, false)
	assert.match(String(excess.error), /fetch budget exhausted/)
	// the DEFAULT rides the budget envelope
	assert.equal(BUDGETS['agent/review'].fetches, 10)
})

test('the exposure rule carries M-taint: margin authored by an exposed run taints (PR6, E1′)', async () => {
	// the margin tree rides the working-root map; its agent-authored
	// records join the manifest read-only, and the ledger's exposure
	// flags taint (PR6)
	const build = (exposedValue) => {
		const fs = new MemoryFs()
		fs.write('sys/margin/notes/doc.md.rec', encoder.encode('author: agent\nrun_id: authoring-run\ncreated: 2026-01-01T00:00:00.000Z\n\nid: m-0123456789abcdef\ntarget_vfs_path: notes/doc.md\nkind: comment\nbody: a note\n'))
		const h = harness({
			readLedger: () => [{ run_id: 'authoring-run', parent_run_id: '', status: 'done', exposed: exposedValue }],
		})
		h.collector = makeCollector({ fs, map: { annotations: 'sys/annotations', margin: 'sys/margin' } })
		return h
	}
	const runWith = async (h) => {
		/** @type {any} */
		let seen
		await executeRun(
			{
				...h,
				engine: {
					id: 'spy/0',
					execute: async (workOrder) => {
						seen = workOrder.exposed
						return { tokensIn: 0, tokensOut: 0, toolCalls: 0, marginRecords: [], drafts: [], fetches: [] }
					},
				},
			},
			spoolJob({ schema: 'agent/review' }, { scope: 'annotations' }),
		)
		return seen
	}
	assert.equal(await runWith(build('1')), true, 'the M record authored by an exposed run taints the run')
	assert.equal(await runWith(build('0')), false, 'an unexposed author never taints')
})

test('the fulfillment matcher derives one follow-up per parent, within the depth budget (§7.6)', async () => {
	const agentFs = new MemoryFs()
	const readerFs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	const rows = [{ run_id: 'parent-run', parent_run_id: '', status: 'done' }]
	state.recordOutstanding({ url: 'https://doi.org/10.1234/zenodo.1', url_hash: urlFingerprint('https://doi.org/10.1234/zenodo.1'), reason: 'cited', run_id: 'parent-run', chain_root: 'parent-run', enqueued_iso: '2026-01-01T00:00:00.000Z' })
	state.recordOutstanding({ url: 'https://doi.org/10.1234/zenodo.2', url_hash: urlFingerprint('https://doi.org/10.1234/zenodo.2'), reason: 'cited too', run_id: 'parent-run', chain_root: 'parent-run', enqueued_iso: '2026-01-01T00:00:00.000Z' })
	// two fulfillments arrive for the same parent — one follow-up only
	readerFs.write('read-later/new/item1.msg', encoder.encode('schema: reader/fetch-status\n\nurl: https://doi.org/10.1234/zenodo.1\n--end--\n'))
	readerFs.write('read-later/new/item2.msg', encoder.encode('schema: reader/fetch-status\n\nurl: https://doi.org/10.1234/zenodo.2\n--end--\n'))
	const fulfill = createFulfill({ fs: readerFs, agentFs, state, readLedger: () => rows })
	const received = await drive(fulfill, { poll: null })
	const derived = received.derived.flat()
	assert.deepEqual(derived.map((d) => d.ref), ['parent-run'])
	assert.equal(derived[0].depth, 1)
	// the follow-up job sits in the agent's route with the ledgered context
	const jobs = agentFs.listFiles('spool/in/agent')
	assert.equal(jobs.length, 1)
	const text = new TextDecoder().decode(/** @type {Uint8Array} */ (agentFs.read(`spool/in/agent/${jobs[0]}`)))
	assert.match(text, /schema: agent\/review/)
	assert.match(text, /ref: parent-run/)
	assert.match(text, /scope: read-later/)
	// the second fulfillment marked fulfilled without deriving again
	assert.deepEqual(received.fulfilled.flat().sort(), [urlFingerprint('https://doi.org/10.1234/zenodo.1'), urlFingerprint('https://doi.org/10.1234/zenodo.2')])
})

test('the depth budget: no derived job beyond it — the material waits for the watermark review (§7.6)', async () => {
	const agentFs = new MemoryFs()
	const readerFs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	// the parent already sits at the budget's depth
	const rows = [
		{ run_id: 'root', parent_run_id: '', status: 'done' },
		{ run_id: 'parent-at-depth-2', parent_run_id: 'f1', status: 'done' },
		{ run_id: 'f1', parent_run_id: 'root', status: 'done' },
	]
	state.recordOutstanding({ url: 'https://example.com/deep', url_hash: urlFingerprint('https://example.com/deep'), reason: 'r', run_id: 'parent-at-depth-2', chain_root: 'root', enqueued_iso: '2026-01-01T00:00:00.000Z' })
	readerFs.write('read-later/new/deep.msg', encoder.encode('schema: reader/fetch-status\n\nurl: https://example.com/deep\n--end--\n'))
	const fulfill = createFulfill({ fs: readerFs, agentFs, state, readLedger: () => rows, chainDepth: CHAIN_DEPTH })
	const received = await drive(fulfill, { poll: null })
	assert.deepEqual(received.derived.flat(), [])
	assert.equal(agentFs.listFiles('spool/in/agent').length, 0, 'no derived job enqueued')
	// the entry still marked fulfilled — the ordinary review consumes it
	const entry = state.outstanding(urlFingerprint('https://example.com/deep'))
	assert.equal(/** @type {any} */ (entry).fulfilled, true)
})

test('user-originated fetches never match: no outstanding entry, no derivation (§7.6)', async () => {
	const agentFs = new MemoryFs()
	const readerFs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	const rows = [{ run_id: 'root', parent_run_id: '', status: 'done' }]
	// a URL a hostile page mentioned — never enqueued by the agent
	readerFs.write('read-later/new/user-item.msg', encoder.encode('schema: reader/fetch-status\n\nurl: https://evil.example/mentioned\n--end--\n'))
	const fulfill = createFulfill({ fs: readerFs, agentFs, state, readLedger: () => rows })
	const received = await drive(fulfill, { poll: null })
	assert.deepEqual(received.derived?.flat() ?? [], [])
	assert.equal(agentFs.listFiles('spool/in/agent').length, 0)
})

test('the E1′ autonomy scoping: a scoped run fetches only within warmed domains (§8.1)', async () => {
	const state = createState(new MemoryFs())
	const fs = new MemoryFs()
	const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)
	const build = () =>
		createToolbelt(
			{
				fs,
				root: 'apps/agent',
				validate: schemas.compile,
				state,
				place: async () => ({ ok: true, output: {} }),
				check: createChecker({ fs, rom: checkRom }).check,
		roms,
				pool: ['https://fresh.example/article', 'https://warm.example/a', 'https://warm.example/b', 'urn:ietf:rfc:4838'],
				runId: 'r',
				engine: 'stub/0',
				scoping: { scoped: true, warmed: state.warmedDomains() },
			},
			PROFILE_VERBS['R-own'],
		)
	// a grounded URL on a novel domain refuses — it stages as a link record
	const novel = await build().fetchEnqueue({ url: 'https://fresh.example/article', reason: 'r' })
	assert.equal(novel.ok, false)
	assert.match(String(novel.error), /novel domain stages as a link record \(E1′\)/)
	// two distinct user-originated fulfillments warm the domain; the tap
	// is the promotion
	state.warmUserUrl('warm.example', urlFingerprint('https://warm.example/a'))
	state.warmUserUrl('warm.example', urlFingerprint('https://warm.example/b'))
	const warmed = await build().fetchEnqueue({ url: 'https://warm.example/a', reason: 'r' })
	assert.equal(warmed.ok, true)
	// the pinned grammar stays autonomous in every fetch-capable profile
	state.recordOutstanding({ url: 'https://doi.org/10.1234/x', url_hash: urlFingerprint('https://doi.org/10.1234/x'), reason: '', run_id: 'r', chain_root: 'r', enqueued_iso: '' })
	const pinned = await build().fetchEnqueue({ citation: 'urn:ietf:rfc:4838', reason: 'r' })
	assert.equal(pinned.ok, true)
	// an unscoped run keeps full grounded autonomy (no E1′ gate)
	const unscoped = createToolbelt(
		{ fs, root: 'apps/agent', validate: schemas.compile, state, place: async () => ({ ok: true, output: {} }), check: createChecker({ fs, rom: checkRom }).check,
		roms, pool: ['https://fresh.example/article'], runId: 'r', engine: 'stub/0', scoping: { scoped: false, warmed: [] } },
		PROFILE_VERBS['R-own'],
	)
	assert.equal((await unscoped.fetchEnqueue({ url: 'https://fresh.example/article', reason: 'r' })).ok, true)
})

// --- shared drive helper ----------------------------------------------------

/**
 * Drive one component: post the inputs, settle, return the received data
 * per outport.
 *
 * @param {any} instance
 * @param {Record<string, unknown>} inputs
 * @returns {Promise<Record<string, any[]>>}
 */
async function drive(instance, inputs) {
	/** @type {Record<string, any[]>} */
	const received = {}
	/** @type {Record<string, any>} */
	const inSockets = {}
	for (const [name, port] of Object.entries(instance.inPorts.ports)) {
		const socket = nofloSocket()
		port.attach(socket)
		inSockets[name] = socket
	}
	for (const [name, port] of Object.entries(instance.outPorts.ports)) {
		received[name] = []
		const socket = nofloSocket()
		port.attach(socket)
		socket.addEventListener('ip', (event) => {
			const ip = /** @type {import('@noflo/noflo').IP} */ (/** @type {CustomEvent} */ (event).detail)
			if (ip.type === 'data') received[name].push(ip.data)
		})
	}
	for (const [name, value] of Object.entries(inputs)) {
		inSockets[name].post(new IP('data', value))
	}
	await new Promise((resolve) => setTimeout(resolve, 50))
	return received
}

const nofloSocket = noflo.internalSocket.createSocket.bind(noflo.internalSocket)

test('rollback purges the chain by run_id and cascades via parent pointers (§9)', () => {
	const agentFs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	const rows = [
		{ run_id: 'root-run', parent_run_id: '', status: 'done' },
		{ run_id: 'derived-1', parent_run_id: 'root-run', status: 'done' },
		{ run_id: 'derived-2', parent_run_id: 'derived-1', status: 'done' },
		{ run_id: 'unrelated', parent_run_id: '', status: 'done' },
	]
	for (const row of rows) appendRow(stateFs, 'ledger.tsv', row)
	agentFs.write('sys/margin/notes/a.md.rec', encoder.encode('author: agent\nrun_id: root-run\ncreated: 2026-01-01T00:00:00.000Z\n\nid: m-a\nkind: comment\nbody: x\n'))
	agentFs.write('sys/margin/notes/b.md.rec', encoder.encode('author: agent\nrun_id: derived-2\ncreated: 2026-01-01T00:00:00.000Z\n\nid: m-b\nkind: comment\nbody: x\n'))
	agentFs.write('sys/margin/notes/c.md.rec', encoder.encode('author: agent\nrun_id: unrelated\ncreated: 2026-01-01T00:00:00.000Z\n\nid: m-c\nkind: comment\nbody: x\n'))
	agentFs.write('notes/drafts/d-root.md', encoder.encode('---\nauthor: agent\nrun_id: root-run\n---\n\n# Draft\n'))
	agentFs.write('notes/drafts/human.md', encoder.encode('---\nauthor: human\n---\n\n# Human notes\n'))
	const report = rollback({ fs: agentFs, state, stateFs, ledgerPath: 'ledger.tsv', runId: 'root-run', rom: purgeRom, writeRom })
	assert.deepEqual(report.chain, ['root-run', 'derived-1', 'derived-2'])
	assert.ok(report.purged.some((p) => p.includes('a.md.rec')))
	assert.ok(report.purged.some((p) => p.includes('b.md.rec')))
	assert.ok(report.purged.some((p) => p.includes('d-root.md')))
	// the unrelated run's artifacts and the human draft survive
	assert.equal(agentFs.exists('sys/margin/notes/c.md.rec'), true)
	assert.equal(agentFs.exists('notes/drafts/human.md'), true)
})

test('rollback quarantines human-edited artifacts instead of deleting them (§9, AD3)', () => {
	const agentFs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	appendRow(stateFs, 'ledger.tsv', { run_id: 'root-run', parent_run_id: '', status: 'done' })
	// a draft the agent wrote, then human hands edited: the bytes no
	// longer match the recorded hash
	const original = '---\nauthor: agent\nrun_id: root-run\nstatus: draft\n---\n\n# Draft\n'
	agentFs.write('notes/drafts/edited.md', encoder.encode(`${original}\n<!-- human edit -->\n`))
	state.recordWrite('notes/drafts/edited.md', encoder.encode(original))
	const report = rollback({ fs: agentFs, state, stateFs, ledgerPath: 'ledger.tsv', runId: 'root-run', rom: purgeRom, writeRom })
	assert.deepEqual(report.purged, [])
	assert.deepEqual(report.quarantined, ['notes/drafts/edited.md'])
	// the quarantine holds the edited bytes under the state root
	const quarantined = stateFs.read('quarantine/root-run/notes_drafts_edited.md')
	assert.match(new TextDecoder().decode(/** @type {Uint8Array} */ (quarantined)), /human edit/)
})

test('rollback refuses a run unknown to the ledger and appends its own row (§9)', () => {
	const stateFs = new MemoryFs()
	assert.throws(() => rollback({ fs: new MemoryFs(), state: createState(new MemoryFs()), stateFs, ledgerPath: 'ledger.tsv', runId: 'ghost', rom: purgeRom }), /not in the ledger/)
	const row = appendRollbackRow(stateFs, 'ledger.tsv', 'root-run', { purged: 2, quarantined: 1 })
	assert.equal(row.status, 'rolled-back')
	assert.deepEqual(readRows(stateFs, 'ledger.tsv').length, 1)
})

test('rollback refuses to run without the purge ROM — the deletion is VM-mediated (§9, AD20)', () => {
	const agentFs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	appendRow(stateFs, 'ledger.tsv', { run_id: 'root-run', parent_run_id: '', status: 'done' })
	agentFs.write('sys/margin/notes/a.md.rec', encoder.encode('author: agent\nrun_id: root-run\n\nid: m-a\nkind: comment\nbody: x\n'))
	// no rom wired: the harness refuses to dispose of the tree itself —
	// and nothing is removed
	assert.throws(() => rollback({ fs: agentFs, state, stateFs, ledgerPath: 'ledger.tsv', runId: 'root-run' }), /purge.rom/)
	assert.equal(agentFs.exists('sys/margin/notes/a.md.rec'), true)
})

test('rollback revises a shared sidecar: the chain\u2019s records go, sibling records survive (§9, reader.md §11.4)', () => {
	const agentFs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	appendRow(stateFs, 'ledger.tsv', { run_id: 'tainted-run', parent_run_id: '', status: 'done' })
	appendRow(stateFs, 'ledger.tsv', { run_id: 'clean-run', parent_run_id: '', status: 'done' })
	// the accumulated sidecar: the tainted run's record and a sibling
	// run's record share one file (reader.md §11.4)
	agentFs.write('sys/margin/notes/rfc.md.rec', encoder.encode([
		'%rec: Annotation',
		'',
		'work: urn:ietf:rfc:4838',
		'author: agent',
		'',
		'id: m-0123456789abcdef',
		'author: agent',
		'run_id: tainted-run',
		'created: 2026-01-01T00:00:00.000Z',
		'kind: comment',
		'body: poisoned prose',
		'',
		'id: m-ffffffffffffffff',
		'author: agent',
		'run_id: clean-run',
		'created: 2026-01-01T00:00:00.000Z',
		'kind: question',
		'body: clean prose',
		'',
	].join('\n')))
	const report = rollback({ fs: agentFs, state, stateFs, ledgerPath: 'ledger.tsv', runId: 'tainted-run', rom: purgeRom, writeRom })
	assert.deepEqual(report.revised, ['sys/margin/notes/rfc.md.rec'])
	assert.equal(agentFs.exists('sys/margin/notes/rfc.md.rec'), true, 'the sidecar survives the revision')
	const text = decoder.decode(agentFs.read('sys/margin/notes/rfc.md.rec'))
	assert.ok(!text.includes('poisoned prose'), 'the tainted record left the tree')
	assert.match(text, /body: clean prose/, 'the sibling record survived')
	assert.match(text, /work: urn:ietf:rfc:4838/, 'the header binding survives')
	assert.match(text, /id: m-ffffffffffffffff/, 'exactly the sibling record remains')
	assert.equal(text.match(/id: m-/g)?.length, 1, 'exactly one record remains')
})

test('a chain owning every record in a shared sidecar purges the file whole (§9)', () => {
	const agentFs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	appendRow(stateFs, 'ledger.tsv', { run_id: 'tainted-run', parent_run_id: '', status: 'done' })
	agentFs.write('sys/margin/notes/rfc.md.rec', encoder.encode([
		'%rec: Annotation',
		'',
		'work: urn:ietf:rfc:4838',
		'author: agent',
		'',
		'id: m-0123456789abcdef',
		'author: agent',
		'run_id: tainted-run',
		'created: 2026-01-01T00:00:00.000Z',
		'kind: comment',
		'body: all tainted',
		'',
	].join('\n')))
	const report = rollback({ fs: agentFs, state, stateFs, ledgerPath: 'ledger.tsv', runId: 'tainted-run', rom: purgeRom, writeRom })
	assert.ok(report.purged.includes('sys/margin/notes/rfc.md.rec'))
	assert.equal(report.revised.length, 0)
	assert.equal(agentFs.exists('sys/margin/notes/rfc.md.rec'), false)
})
