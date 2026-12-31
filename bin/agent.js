#!/usr/bin/env node

// volvelle-agent - the background agent harness (SPEC.md §6, §7)
// SPDX-License-Identifier: EUPL-1.2
//
// Drains the agent spool route (DEFAULT <root>/spool/in/agent/) and
// executes each job as a checkpointed run (§7.3), one drain cycle per
// invocation by DEFAULT; --interval-ms keeps draining. Durable state lives
// under --state-dir (DEFAULT /var/lib/volvelle/agent/ per AA2) —
// host-internal, outside every ROM-visible tree and outside spool/, never
// synced (INV-6). The working-root map is supplied configuration (--map),
// never discovery (§3).
//
// This is the harness's direct runner: the same drain cycle the AD13
// integration graph's Execute component binds (lib/cycle.js), usable
// without the NoFlo packages for tests and one-shot invocations. The
// integration runtime DEFAULT is bin/agent-graph.js.
//
// Usage:
//   node bin/agent.js [--root <agent working root>] [--map <json>]
//       [--map-file <path>] [--state-dir <dir>] [--once]
//       [--interval-ms <ms>] [--trigger <t>] [--engine <id>]
//       [--hosted <true|false>] [--hosted-private] [--ledger <path>] [--rollback <run_id>]
//       [--doctor]

// @ts-check

import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cycle } from '../lib/cycle.js'
import { makeCollector } from '../lib/collect.js'
import { createChecker } from '../lib/check.js'
import { runDoctor } from '../lib/doctor.js'
import { createGlmEngine } from '../lib/engines/glm.js'
import { createPiEngine } from '../lib/engines/pi.js'
import { createStubEngine } from '../lib/engines/stub.js'
import { NodeFs } from '../lib/node-fs.js'
import { loadPrompts } from '../lib/prompts.js'
import { createRecipientResolver } from '../lib/recipients.js'
import { appendRollbackRow, rollback } from '../lib/rollback.js'
import { loadSchemas } from '../lib/schemas.js'
import { readRows } from '../lib/ledger.js'
import { createState } from '../lib/state.js'
import { createPlacer } from '../lib/write.js'

const { values } = parseArgs({
	options: {
		root: { type: 'string', default: 'apps/agent' },
		map: { type: 'string' },
		'map-file': { type: 'string' },
		'state-dir': { type: 'string', default: '/var/lib/volvelle/agent' },
		once: { type: 'boolean', default: false },
		'interval-ms': { type: 'string', default: '2000' },
		trigger: { type: 'string', default: 'device' },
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
		ledger: { type: 'string' },
		rollback: { type: 'string' },
		// the deployment preflight: structural checks, honest-absence
		// warnings, exit 1 when the boot cannot start
		doctor: { type: 'boolean', default: false },
	},
})

const root = resolve(values.root)
const stateDir = resolve(values['state-dir'])
const route = `${root}/spool/in/agent`
const ledgerPath = values.ledger ? resolve(values.ledger) : join(stateDir, 'ledger.tsv')

const fs = new NodeFs(root)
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

// Interim (slice 3): the local route is the owner's own tooling — the
// integration graph replaces this hook with RRCP custody, whose
// authenticated transport sender is the only owner identity (§3 PR3).
/** @type {(job: { headers: Record<string, string> }) => boolean} */
const resolveOwner = () => true

console.error(`volvelle-agent: root ${root}, state ${stateDir}, engine ${engine.id}`)


// The check-before-place gate (§6): check.rom runs inside the VM runner
// over the agent working root; the tool ROM itself is the module's asset.
const checker = createChecker({ fs, rom: new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url))) })
// the access ROMs for the doctor's toolbin check — loaded once, reused
// by the rollback below
const purgeRom = new Uint8Array(readFileSync(new URL('../toolbin/purge.rom', import.meta.url)))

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

if (values.doctor) {
	const report = runDoctor({
		allowHostedPrivate: values['hosted-private'],
		fs,
		stateFs,
		route: 'spool/in/agent',
		map,
		engine,
		prompts,
		schemas,
		toolbin: {
			check: new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url))),
			purge: new Uint8Array(readFileSync(new URL('../toolbin/purge.rom', import.meta.url))),
			write: new Uint8Array(readFileSync(new URL('../toolbin/write.rom', import.meta.url))),
			...roms,
		},
	})
	for (const check of report.checks) {
		const verdict = check.ok ? (check.warn ? 'warn' : 'ok  ') : 'FAIL'
		console.error(`doctor: ${verdict} ${check.name}: ${check.detail}`)
	}
	console.error(`doctor: ${report.ok ? 'boot-ready' : 'not bootable'}, ${report.warnings} warning(s)`)
	process.exit(report.ok ? 0 : 1)
}

/** The shared drain cycle over this boot's configuration. */
const runCycle = () =>
	cycle({
		fs,
		route,
		state,
		stateFs,
		ledgerPath,
		trigger: values.trigger,
		resolveOwner,
		log: (line) => console.error(line),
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
	})

if (values.rollback !== undefined) {
	// Deterministic rollback (§9): purge the run's chain by run_id. The
	// deletion runs inside the VM runner through the toolbin's purge.rom;
	// the ledger row records it either way.
	const report = rollback({
		fs,
		state,
		stateFs,
		ledgerPath,
		runId: values.rollback,
		rom: purgeRom,
		writeRom: new Uint8Array(readFileSync(new URL('../toolbin/write.rom', import.meta.url))),
		log: (line) => console.error(line),
	})
	appendRollbackRow(stateFs, ledgerPath, values.rollback, report)
	console.error(`agent: rolled back ${values.rollback}: ${report.purged.length} purged, ${report.quarantined.length} quarantined`)
	process.exit(0)
}

if (values.once) {
	const { taken, malformed, runs } = await runCycle()
	console.error(`agent: took ${taken} job(s), ${malformed} malformed, ${runs} run(s)`)
} else {
	const interval = Number.parseInt(values['interval-ms'], 10) || 2000
	console.error(`agent: draining ${route} on ${interval} ms`)
	for (;;) {
		await runCycle()
		await new Promise((resolve) => setTimeout(resolve, interval))
	}
}
