#!/usr/bin/env node

// volvelle-agent scheduler (SPEC.md §7.1, AD22): enqueues the day's
// `agent/today` job. The host's cron drives this at the configured
// pre-wake hour; the enqueue is idempotent — a completed run for the
// deterministic request id, or a pending job already in the route,
// skips the day. The run itself dedups again at the ledger (§7.1).
//
// Usage:
//   node bin/schedule.js [--root <agent working root>]
//       [--state-dir <dir>] [--ledger <path>] [--date <YYYY-MM-DD>]

// @ts-check

import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { createChecker } from '../lib/check.js'
import { NodeFs } from '../lib/node-fs.js'
import { scheduleToday } from '../lib/schedule.js'

const { values } = parseArgs({
	options: {
		root: { type: 'string', default: 'apps/agent' },
		'state-dir': { type: 'string', default: '/var/lib/volvelle/agent' },
		ledger: { type: 'string' },
		date: { type: 'string' },
	},
})

const root = resolve(values.root)
const stateDir = resolve(values['state-dir'])
const ledgerPath = values.ledger ? resolve(values.ledger) : join(stateDir, 'ledger.tsv')
const fs = new NodeFs(root)
const stateFs = new NodeFs(stateDir)
const checker = createChecker({ fs, rom: new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url))) })

const outcome = scheduleToday({ fs, stateFs, ledgerPath, root, check: checker.check, date: values.date })
switch (outcome.status) {
	case 'enqueued':
		console.error(`schedule: enqueued agent/today as ${outcome.seq}.msg (${outcome.runId})`)
		break
	case 'done':
		console.error(`schedule: ${outcome.runId} already completed — nothing to enqueue`)
		break
	case 'pending':
		console.error(`schedule: an agent/today job is already pending (${outcome.seq}.msg) — nothing to enqueue`)
		break
	default:
		console.error(`schedule: refused: ${outcome.reason}`)
		process.exit(1)
}
