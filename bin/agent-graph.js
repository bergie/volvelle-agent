#!/usr/bin/env node

// volvelle-agent - the AD13 integration runtime
// SPDX-License-Identifier: EUPL-1.2
//
// Boots the agent integration graph (graphs/agent-runs.fbp) over NoFlo
// 2.x: the run line drains spool/in/agent and hands jobs to the harness's
// drain cycle; the notify line materializes the agent's platform/notify
// requests into the host's notify/new/; the fetch relay appends the
// agent's fetch jobs to the reader bundle's spool/out/fetch. Polls on an
// interval, like the gateway's intake line.
//
// The working roots are supplied configuration, never discovery (§3):
// --root (agent working root, DEFAULT apps/agent/), --reader-root (the
// reader bundle's working root, for the fetch relay), --notify-root (the
// host's notify area). The durable state lives under --state-dir.
//
// Usage:
//   node bin/agent-graph.js [--root <agent root>] [--reader-root <dir>]
//       [--notify-root <dir>] [--state-dir <dir>] [--map <json>]
//       [--map-file <path>] [--engine <id>] [--hosted <true|false>] [--hosted-private]
//       [--trigger <t>] [--interval-ms <ms>] [--ledger <path>]

// @ts-check

import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNodeModulesRegistry, loadGraphFile } from '@noflo/loader-node'
import * as noflo from '@noflo/noflo'

import { createComponent as createExecute } from '../components/agent/Execute.js'
import { createComponent as createFulfill } from '../components/agent/Fulfill.js'
import { createComponent as createMaterialize } from '../components/agent/MaterializeNotify.js'
import { createComponent as createWatch } from '../components/mailbox/Watch.js'
import { createComponent as createPublish } from '../components/mailbox/Publish.js'
import { makeCollector } from '../lib/collect.js'
import { createChecker } from '../lib/check.js'
import { createGlmEngine } from '../lib/engines/glm.js'
import { createPiEngine } from '../lib/engines/pi.js'
import { createStubEngine } from '../lib/engines/stub.js'
import { NodeFs } from '../lib/node-fs.js'
import { loadPrompts } from '../lib/prompts.js'
import { createRecipientResolver } from '../lib/recipients.js'
import { loadSchemas } from '../lib/schemas.js'
import { readRows } from '../lib/ledger.js'
import { createState } from '../lib/state.js'
import { createPlacer } from '../lib/write.js'

const moduleDir = fileURLToPath(new URL('..', import.meta.url))

const { values } = parseArgs({
	options: {
		root: { type: 'string', default: 'apps/agent' },
		'reader-root': { type: 'string', default: 'apps/reader' },
		'notify-root': { type: 'string', default: 'apps/reader' },
		'state-dir': { type: 'string', default: '/var/lib/volvelle/agent' },
		map: { type: 'string' },
		'map-file': { type: 'string' },
		engine: { type: 'string', default: 'stub' },
		// §7.5 engine placement: the pi CLI is an egress sink by default
		// (its provider may be hosted); a host running a local model
		// records the narrower surface with --hosted=false, which unlocks
		// the private-tree profiles (R-own, A-ask, T-today) for that engine
		// string-typed: parseArgs booleans reject `--hosted=false` — the
		// documented form
		hosted: { type: 'string', default: 'true' },
		// the recorded deviation (§7.5, INV-5): a hosted engine may serve
		// private-tree runs — never silent, the doctor discloses it and
		// every ledger row names the engine that ran
		'hosted-private': { type: 'boolean', default: false },
		trigger: { type: 'string', default: 'device' },
		'interval-ms': { type: 'string', default: '2000' },
		ledger: { type: 'string' },
	},
})

const root = resolve(values.root)
const readerRoot = resolve(values['reader-root'])
const notifyRoot = resolve(values['notify-root'])
const stateDir = resolve(values['state-dir'])
const ledgerPath = values.ledger ? resolve(values.ledger) : join(stateDir, 'ledger.tsv')

const fs = new NodeFs(root)
const readerFs = new NodeFs(readerRoot)
const notifyFs = new NodeFs(notifyRoot)
const stateFs = new NodeFs(stateDir)
const state = createState(stateFs)
// the prompt assets and schemas ship with the agent, not the store —
// resolved from the module, the same way the tests load them
const assets = new URL('../', import.meta.url).pathname
const prompts = loadPrompts(join(assets, 'prompts'))
const schemas = loadSchemas(join(assets, 'schemas'))
const engine = values.engine === 'pi'
		? createPiEngine({ hosted: values.hosted })
		: values.engine === 'glm'
			? createGlmEngine()
			: createStubEngine()
/** @type {Record<string, string>} */
const map = values['map-file']
	? JSON.parse(readFileSync(resolve(values['map-file']), 'utf8'))
	: values.map
		? JSON.parse(values.map)
		: {}
const collector = makeCollector({ fs, map })
// The recipient resolver (§7.3, §8.2): reply drafts pre-address through
// the contacts/ routes keyed on the authenticated transport identity —
// never from the job's own fields. Interim: the single-root map carries
// contacts like every other tree.
const resolveRecipient = createRecipientResolver({ fs, map })
// the check-before-place gate (§6): check.rom runs inside the VM runner
// over the agent working root; the tool ROM is the module's asset
const checker = createChecker({ fs, rom: new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url))) })

// The VM-mediated placer (§6, AD19): write.rom places through the File
// device — containment, policy, and atomicity live in the runner's device
// layer, never in the harness.
const placer = createPlacer({ fs, rom: new Uint8Array(readFileSync(new URL('../toolbin/write.rom', import.meta.url))) })

// The access ROMs (§6, AD19): the read-only verbs' mechanics run in the VM.
const roms = {
	read: new Uint8Array(readFileSync(new URL('../toolbin/read.rom', import.meta.url))),
	list: new Uint8Array(readFileSync(new URL('../toolbin/list.rom', import.meta.url))),
	search: new Uint8Array(readFileSync(new URL('../toolbin/search.rom', import.meta.url))),
	verify: new Uint8Array(readFileSync(new URL('../toolbin/verify.rom', import.meta.url))),
}

// Interim (slice 4): the local route is the owner's own tooling — RRCP
// custody replaces this hook, whose authenticated transport sender is the
// only owner identity (§3 PR3).
/** @type {(job: { headers: Record<string, string> }) => boolean} */
const resolveOwner = () => true

console.log(`volvelle-agent: root ${root}, reader ${readerRoot}, notify ${notifyRoot}, engine ${engine.id}`)
console.log(`volvelle-agent: polling spool/in/agent every ${values['interval-ms']}ms`)

const registry = await createNodeModulesRegistry(moduleDir, {})
const loader = new noflo.ComponentLoader({ registry })
loader.registerComponent('volvelle-agent', 'Execute', {
	getComponent: () =>
		createExecute({
			fs,
			route: `${root}/spool/in/agent`,
			state,
			stateFs,
			ledgerPath,
			trigger: values.trigger,
			resolveOwner,
			log: (line) => console.log(line),
			readLedger: () => readRows(stateFs, ledgerPath),

			harnessDeps: {
				fs,
				root,
				state,
				collector,
				engine,
				schemas,
				prompts,
				place: placer.place,
				check: checker.check,
				roms,
				identity: 'local',
				resolveRecipient,
				allowHostedPrivate: values['hosted-private'],
			},
		}),
})
loader.registerComponent('volvelle-agent', 'Watch', {
	getComponent: () => createWatch({ fs }),
})
loader.registerComponent('volvelle-agent', 'Fulfill', {
	getComponent: () =>
		createFulfill({
			fs: readerFs,
			agentFs: fs,
			state,
			readLedger: () => readRows(stateFs, ledgerPath),
			log: (line) => console.log(line),
		}),
})
loader.registerComponent('volvelle-agent', 'MaterializeNotify', {
	getComponent: () => createMaterialize({ fs: notifyFs }),
})
loader.registerComponent('volvelle-agent', 'Publish', {
	getComponent: () => createPublish({ fs: readerFs }),
})

const graph = await loadGraphFile(join(moduleDir, 'graphs/agent-runs.fbp'))

/**
 * Boot one graph and return its exported in/out sockets.
 *
 * @param {import('@noflo/graph').GraphModel} graphModel
 * @param {string} inPort
 * @param {Record<string, (msg: Record<string, any>) => void>} outHandlers
 * @returns {Promise<{ poll: import('@noflo/noflo').internalSocket.InternalSocket, network: any }>}
 */
async function bootGraph(graphModel, inPort, outHandlers) {
	const network_ = await noflo.createNetwork(graphModel, {
		componentLoader: loader,
		delay: true,
	})
	/** @type {Map<string, { node: string, port: string }>} */
	const inExports = new Map()
	/** @type {Map<string, { node: string, port: string }>} */
	const outExports = new Map()
	for (const exp of graphModel.exports()) {
		if (exp.direction === 'inport') inExports.set(exp.public, exp.internal)
		if (exp.direction === 'outport') outExports.set(exp.public, exp.internal)
	}
	await network_.connect()
	await network_.start()
	/**
	 * @param {Map<string, { node: string, port: string }>} exports
	 * @param {"in" | "out"} direction
	 * @param {string} publicName
	 * @returns {import('@noflo/noflo').internalSocket.InternalSocket}
	 */
	const attach = (exports, direction, publicName) => {
		const internal = /** @type {{ node: string, port: string }} */ (exports.get(publicName))
		if (internal === undefined) throw new Error(`no export for ${publicName}`)
		const process = /** @type {any} */ (network_.getNode(internal.node))
		const ports = direction === 'in' ? process.component.inPorts.ports : process.component.outPorts.ports
		const socket = noflo.internalSocket.createSocket()
		ports[internal.port].attach(socket)
		return socket
	}
	for (const [name, handler] of Object.entries(outHandlers)) {
		const out = attach(outExports, 'out', name)
		out.addEventListener('ip', /** @param {CustomEvent} event */ (event) => {
			const ip = /** @type {import('@noflo/noflo').IP} */ (event.detail)
			if (ip.type === 'data') handler(ip.data)
		})
	}
	return { poll: attach(inExports, 'in', inPort), network: network_ }
}

const runs = await bootGraph(graph, 'poll', {
	count: (msg) => {
		if (msg.runs > 0 || msg.taken > 0) {
			console.log(`agent: took ${msg.taken} job(s), ${msg.malformed} malformed, ${msg.runs} run(s)`)
		}
	},
	// rows are logged by the Execute component itself; the ROW socket
	// stays attached for tests and flowtrace tooling
	row: () => {},
	error: (error) => console.error(`agent: cycle failed: ${/** @type {Error} */ (error).message}`),
})

const interval = Number.parseInt(values['interval-ms'], 10) || 2000
const timer = setInterval(() => {
	runs.poll.post(new noflo.IP('data', null))
}, interval)
// poll once at startup so a queued job is served without a full interval
runs.poll.post(new noflo.IP('data', null))

const shutdown = () => {
	clearInterval(timer)
	runs.network.stop().finally(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
