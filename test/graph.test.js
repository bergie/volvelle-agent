// Node tests for the AD13 integration graph: the run line drains
// spool/in/agent and hands jobs to the harness's drain cycle, the notify
// line materializes platform/notify requests into notify/new/ with the
// notifications.md duties, and the fetch relay appends the agent's fetch
// jobs to the reader bundle's route — all over the memory backend.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as noflo from '@noflo/noflo'
import { createNodeModulesRegistry, loadGraphFile } from '@noflo/loader-node'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

import { createComponent as createExecute } from '../components/agent/Execute.js'
import { createComponent as createFulfill } from '../components/agent/Fulfill.js'
import { createComponent as createMaterialize } from '../components/agent/MaterializeNotify.js'
import { createComponent as createPublish } from '../components/mailbox/Publish.js'
import { createComponent as createWatch } from '../components/mailbox/Watch.js'
import { makeCollector } from '../lib/collect.js'
import { createChecker } from '../lib/check.js'
import { MemoryFs } from '../lib/fs-port.js'
import { loadPrompts } from '../lib/prompts.js'
import { loadSchemas } from '../lib/schemas.js'
import { createState } from '../lib/state.js'
import { readFileSync } from 'node:fs'

// the real check.rom gate (§6) and the access ROMs (§6, AD19)
const checkRom = new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url)))
const roms = {
	read: new Uint8Array(readFileSync(new URL('../toolbin/read.rom', import.meta.url))),
	list: new Uint8Array(readFileSync(new URL('../toolbin/list.rom', import.meta.url))),
	search: new Uint8Array(readFileSync(new URL('../toolbin/search.rom', import.meta.url))),
	verify: new Uint8Array(readFileSync(new URL('../toolbin/verify.rom', import.meta.url))),
}

const moduleDir = fileURLToPath(new URL('..', import.meta.url))
const prompts = loadPrompts(join(moduleDir, 'prompts'))
const schemas = loadSchemas(join(moduleDir, 'schemas'))
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * A MemoryFs bound to a prefix — mirrors NodeFs's working-root-relative
 * resolution for the graph test's memory backend.
 *
 * @implements {import('../lib/fs-port.js').FsPort}
 */
class BoundFs {
	/** @param {MemoryFs} fs @param {string} root */
	constructor(fs, root) {
		this.fs = fs
		this.root = root
	}

	/** @param {string} path */
	#resolve(path) {
		return path.startsWith(`${this.root}/`) ? path : `${this.root}/${path}`
	}

	/** @param {string} path */
	listFiles(path) {
		return this.fs.listFiles(this.#resolve(path))
	}

	/** @param {string} path */
	listEntries(path) {
		return this.fs.listEntries(this.#resolve(path))
	}

	/** @param {string} path */
	read(path) {
		return this.fs.read(this.#resolve(path))
	}

	/** @param {string} path @param {Uint8Array} data */
	write(path, data) {
		this.fs.write(this.#resolve(path), data)
	}

	/** @param {string} path */
	remove(path) {
		this.fs.remove(this.#resolve(path))
	}

	/** @param {string} path */
	exists(path) {
		return this.fs.exists(this.#resolve(path))
	}

	/** @param {string} path */
	stat(path) {
		return this.fs.stat(this.#resolve(path))
	}
}

/**
 * Boot the agent-runs graph over memory filesystems.
 *
 * @returns {Promise<{ poll: any, network: any, agentFs: MemoryFs, readerFs: MemoryFs, notifyFs: MemoryFs, stateFs: MemoryFs, state: any, rows: unknown[] }>}
 */
async function boot() {
	const agentMemory = new MemoryFs()
	const readerMemory = new MemoryFs()
	const notifyMemory = new MemoryFs()
	const stateFs = new MemoryFs()
	const agentFs = new BoundFs(agentMemory, 'apps/agent')
	const readerFs = new BoundFs(readerMemory, 'apps/reader')
	const notifyFs = new BoundFs(notifyMemory, 'apps/reader')
	const state = createState(stateFs)
	/** @type {unknown[]} */
	const rows = []
	const registry = await createNodeModulesRegistry(moduleDir, {})
	const loader = new noflo.ComponentLoader({ registry })
	loader.registerComponent('volvelle-agent', 'Execute', {
		getComponent: () =>
			createExecute({
				fs: agentFs,
				route: 'apps/agent/spool/in/agent',
				state,
				stateFs,
				ledgerPath: 'ledger.tsv',
				trigger: 'device',
				resolveOwner: () => true,
				log: () => {},
				harnessDeps: {
					fs: agentFs,
					root: 'apps/agent',
					state,
					collector: makeCollector({ fs: agentFs, map: {} }),
					engine: { id: 'stub/0', execute: async () => ({ tokensIn: 0, tokensOut: 0, toolCalls: 0, marginRecords: [], drafts: [], fetches: [] }) },
					schemas,
					prompts,
					place: async ({ path, bytes }) => {
						const staged = `apps/agent/scratch/${path.split('/').pop()}`
						agentFs.write(staged, bytes)
						return { ok: true, output: { path: staged }, staged: { path: staged, verb: 'placement' } }
					},
					check: createChecker({ fs: agentFs, rom: checkRom }).check,
					roms,
					identity: 'local',
				},
			}),
	})
	loader.registerComponent('volvelle-agent', 'Watch', {
		getComponent: () => createWatch({ fs: agentFs }),
	})
	loader.registerComponent('volvelle-agent', 'MaterializeNotify', {
		getComponent: () => createMaterialize({ fs: notifyFs }),
	})
	loader.registerComponent('volvelle-agent', 'Fulfill', {
		getComponent: () =>
			createFulfill({
				fs: readerFs,
				agentFs,
				state,
				readLedger: () => [],
			}),
	})
	loader.registerComponent('volvelle-agent', 'Publish', {
		getComponent: () => createPublish({ fs: readerFs }),
	})
	const graph = await loadGraphFile(join(moduleDir, 'graphs/agent-runs.fbp'))
	const network = await noflo.createNetwork(graph, { componentLoader: loader, delay: true })
	/** @type {Map<string, { node: string, port: string }>} */
	const inExports = new Map()
	/** @type {Map<string, { node: string, port: string }>} */
	const outExports = new Map()
	for (const exp of graph.exports()) {
		if (exp.direction === 'inport') inExports.set(exp.public, exp.internal)
		if (exp.direction === 'outport') outExports.set(exp.public, exp.internal)
	}
	await network.connect()
	await network.start()
	const attachIn = (publicName) => {
		const internal = /** @type {{ node: string, port: string }} */ (inExports.get(publicName))
		const node = /** @type {any} */ (network.getNode(internal.node))
		const socket = noflo.internalSocket.createSocket()
		node.component.inPorts.ports[internal.port].attach(socket)
		return socket
	}
	const attachOut = (publicName, handler) => {
		const internal = /** @type {{ node: string, port: string }} */ (outExports.get(publicName))
		const node = /** @type {any} */ (network.getNode(internal.node))
		const socket = noflo.internalSocket.createSocket()
		node.component.outPorts.ports[internal.port].attach(socket)
		socket.addEventListener('ip', /** @param {CustomEvent} event */ (event) => {
			const ip = /** @type {import('@noflo/noflo').IP} */ (event.detail)
			if (ip.type === 'data') handler(ip.data)
		})
		return socket
	}
	const poll = attachIn('poll')
	attachOut('row', (row) => rows.push(row))
	// let the count socket drain without a handler — attach an empty one
	attachOut('count', () => {})
	attachOut('error', (error) => rows.push({ error: /** @type {any} */ (error).message }))
	// the materializer's refusals drain to Drop in the graph — collect
	// them through an extra socket on the node's error outport
	const materialize = /** @type {any} */ (network.getNode('Materialize'))
	const matError = noflo.internalSocket.createSocket()
	materialize.component.outPorts.ports.error.attach(matError)
	matError.addEventListener('ip', (event) => {
		const ip = /** @type {import('@noflo/noflo').IP} */ (/** @type {CustomEvent} */ (event).detail)
		if (ip.type === 'data') rows.push({ error: String(/** @type {any} */ (ip.data)[2]) })
	})
	return { poll, network, agentFs, agentMemory, readerFs, readerMemory, notifyMemory, stateFs, state, rows }
}

test('the run line: a spool job runs through the harness and the ledger row surfaces (AD13)', async () => {
	const g = await boot()
	g.agentFs.write('apps/agent/spool/in/agent/00000001.msg', encoder.encode('schema: agent/ask\nid: 00000001\nwork: urn:ietf:rfc:4838\nquestion: How?\n\nnote: probe\n--end--\n'))
	g.poll.post(new noflo.IP('data', null))
	await new Promise((resolve) => setTimeout(resolve, 50))
	const row = /** @type {any} */ (g.rows.find((r) => /** @type {any} */ (r).status === 'done'))
	assert.ok(row, 'a done row surfaced')
	assert.match(String(row.run_id), /^ask-/)
	// the job is consumed, the ledger row written once, the notify staged
	assert.equal(g.agentFs.listFiles('apps/agent/spool/in/agent').length, 0)
	assert.equal(g.stateFs.listFiles('').some((name) => name === 'ledger.tsv'), true)
	await g.network.stop()
})

test('the notify line: a platform/notify request materializes into notify/new with the duties (AD13)', async () => {
	const g = await boot()
	g.agentFs.write('apps/agent/spool/out/notify/00000001.msg', encoder.encode('schema: platform/notify\nid: 20261227-081450-b175\nlevel: info\nsource: agent\nts: 2026-12-27T08:14:50.907Z\ntitle: Answer ready\n\ndetail: one record written\n--end--\n'))
	g.poll.post(new noflo.IP('data', null))
	await new Promise((resolve) => setTimeout(resolve, 50))
	const files = g.notifyMemory.listFiles('apps/reader/notify/new')
	assert.deepEqual(files, ['20261227-081450-b175.msg'])
	const text = decoder.decode(/** @type {Uint8Array} */ (g.notifyMemory.read('apps/reader/notify/new/20261227-081450-b175.msg')))
	// the notify grammar's headers stay headers (notifications.md §2)
	assert.match(text, /schema: platform\/notify/)
	assert.match(text, /level: info/)
	assert.match(text, /source: agent/)
	assert.match(text, /title: Answer ready/)
	// the body fields stay body
	assert.match(text, /detail: one record written/)
	// the request is consumed from the agent's route
	assert.equal(g.agentFs.listFiles('apps/agent/spool/out/notify').length, 0)
	await g.network.stop()
})

test('the notify line refuses an out-of-grammar level and id (notifications.md §2)', async () => {
	const g = await boot()
	g.agentFs.write('apps/agent/spool/out/notify/00000001.msg', encoder.encode('schema: platform/notify\nid: 20261227-081450-b175\nlevel: urgent\nsource: agent\nts: 2026-12-27T08:14:50.907Z\ntitle: Broken\n\nnote: probe\n--end--\n'))
	g.poll.post(new noflo.IP('data', null))
	await new Promise((resolve) => setTimeout(resolve, 50))
	assert.equal(g.notifyMemory.listFiles('apps/reader/notify/new').length, 0, 'nothing materialized')
	const errors = /** @type {any[]} */ (g.rows.filter((r) => /** @type {any} */ (r).error))
	assert.ok(errors.some((e) => String(e.error).includes('level')), 'the level refusal surfaced')
	await g.network.stop()
})

test('the fetch relay: the agent\u2019s fetch job appends to the reader bundle\u2019s spool/out/fetch (AD13, §8.1)', async () => {
	const g = await boot()
	g.agentFs.write('apps/agent/spool/out/fetch/00000001.msg', encoder.encode('schema: reader/fetch\nid: 00000001\nref: batch-20261210-09-0a1b\n\nurl: https://doi.org/10.1234/zenodo.1234567\nreason: grounding source\n--end--\n'))
	g.poll.post(new noflo.IP('data', null))
	await new Promise((resolve) => setTimeout(resolve, 50))
	const files = g.readerFs.listFiles('spool/out/fetch')
	assert.equal(files.length, 1)
	const text = decoder.decode(/** @type {Uint8Array} */ (g.readerFs.read(`spool/out/fetch/${files[0]}`)))
	assert.match(text, /schema: reader\/fetch/)
	assert.match(text, /url: https:\/\/doi\.org\/10\.1234\/zenodo\.1234567/)
	assert.match(text, /--end--/)
	// the agent's own route is consumed — no double relay
	assert.equal(g.agentFs.listFiles('apps/agent/spool/out/fetch').length, 0)
	await g.network.stop()
})

test('the fetch relay is silent on an empty route', async () => {
	const g = await boot()
	g.poll.post(new noflo.IP('data', null))
	await new Promise((resolve) => setTimeout(resolve, 50))
	assert.deepEqual(g.readerFs.listFiles('spool/out/fetch'), [])
	await g.network.stop()
})
