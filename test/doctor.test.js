// Node tests for the deployment preflight (§3): structural failures fail
// the boot; honest absence warns and degrades, never breaks.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runDoctor, MAP_KEYS } from '../lib/doctor.js'
import { MemoryFs } from '../lib/fs-port.js'
import { loadPrompts } from '../lib/prompts.js'
import { loadSchemas } from '../lib/schemas.js'
import { createStubEngine } from '../lib/engines/stub.js'
import { readFileSync } from 'node:fs'

const roms = Object.fromEntries(
	['check', 'purge', 'read', 'list', 'search', 'verify', 'write'].map((name) => [
		name,
		new Uint8Array(readFileSync(new URL(`../toolbin/${name}.rom`, import.meta.url))),
	]),
)

const encoder = new TextEncoder()


function doctorHarness({ map = {}, toolbin = roms, engine = createStubEngine(), stateFs = new MemoryFs() } = {}) {
	const fs = new MemoryFs()
	fs.write('notes/vault.md', encoder.encode('# vault\n'))
	fs.write('sys/context/posture', encoder.encode('mode: ashore\n'))
	return { fs, stateFs, map, toolbin, engine }
}

test('the doctor passes a bootable configuration with honest-absence warnings (§3)', () => {
	const { fs, stateFs, map, toolbin, engine } = doctorHarness({
		map: { notes: 'notes', context: 'sys/context' },
	})
	const prompts = loadPrompts(new URL('../prompts', import.meta.url).pathname)
	const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)
	const report = runDoctor({ fs, stateFs, route: 'spool/in/agent', map, engine, prompts, schemas, toolbin })
	assert.equal(report.ok, true, report.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('; '))
	const warns = report.checks.filter((c) => c.warn)
	assert.equal(warnings(report), report.warnings)
	assert.ok(warns.every((c) => c.ok), 'a warning never fails the boot')
	assert.ok(warns.some((c) => c.name === 'map/annotations'), 'unmapped keys warn honest absence')
	assert.ok(report.checks.some((c) => c.name === 'map/notes' && !c.warn), 'the mapped notes tree resolves')
	// the probe write leaves nothing behind
	assert.equal(fs.read('.doctor-probe'), null)
})

test('a structural failure fails the boot: a missing ROM, an unwritable state root (§6, §3)', () => {
	const prompts = loadPrompts(new URL('../prompts', import.meta.url).pathname)
	const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)
	const { fs, stateFs, map, toolbin, engine } = doctorHarness({ map: { notes: 'notes' } })
	const broken = { ...toolbin }
	delete broken.verify
	const report = runDoctor({ fs, stateFs: new MemoryFs(), route: 'spool/in/agent', map, engine, prompts, schemas, toolbin: broken })
	assert.equal(report.ok, false)
	assert.ok(report.checks.some((c) => c.name === 'toolbin/verify.rom' && !c.ok))
	// an unwritable state root: every write throws
	const locked = new MemoryFs()
	const failing = { ...locked, write: () => { throw new Error('read-only') }, remove: () => { throw new Error('read-only') } }
	const report2 = runDoctor({ fs, stateFs: /** @type {any} */ (failing), route: 'spool/in/agent', map, engine, prompts, schemas, toolbin })
	assert.equal(report2.ok, false)
	assert.ok(report2.checks.some((c) => c.name === 'state-root' && !c.ok))
})

test('a hosted engine warns the stub disclosure (§7.5)', () => {
	const { fs, stateFs, map, toolbin } = doctorHarness({ map: {} })
	const prompts = loadPrompts(new URL('../prompts', import.meta.url).pathname)
	const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)
	const report = runDoctor({ fs, stateFs, route: 'spool/in/agent', map, engine: { id: 'pi/1.10', hosted: true }, prompts, schemas, toolbin })
	assert.equal(report.ok, true)
	assert.ok(report.checks.some((c) => c.name === 'engine-hosted' && c.warn && c.ok))
})

test('the map-key list is the maximal envelope (§3)', () => {
	// every key the harness reads is covered; the never-mounted trees
	// (sys/ control files, keyrings, the context store) stay absent
	for (const key of ['notes', 'annotations', 'margin', 'context', 'contacts', 'cal', 'tasks']) {
		assert.ok(MAP_KEYS.includes(key), key)
	}
	assert.ok(!MAP_KEYS.includes('factotum'))
})

/** @returns {number} the warning count */
function warnings(report) {
	return report.checks.filter((check) => check.warn).length
}
