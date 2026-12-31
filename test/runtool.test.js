// Node tests for run-authored tools (§6, INV-7): scratch-only grants at
// the device, the cycle budget and the resource caps reporting failure
// like any tool call, the include refusal (assembly is harness-side), the
// complete scratch purge, and the toolbin/sys-app immutability.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadSchemas } from '../lib/schemas.js'
import { PROFILE_VERBS, createToolbelt } from '../lib/toolbelt.js'
import { createChecker } from '../lib/check.js'
import { createPlacer } from '../lib/write.js'
import { createState } from '../lib/state.js'
import { MemoryFs } from '../lib/fs-port.js'
import { readFileSync } from 'node:fs'

const checkRom = new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url)))
const writeRom = new Uint8Array(readFileSync(new URL('../toolbin/write.rom', import.meta.url)))
const roms = Object.fromEntries(
	['read', 'list', 'search', 'verify'].map((name) => [
		name,
		new Uint8Array(readFileSync(new URL(`../toolbin/${name}.rom`, import.meta.url))),
	]),
)
const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** A toolbelt with the run-authored surface. */
function harness({ profile = 'R-own' } = {}) {
	const fs = new MemoryFs()
	const toolbelt = createToolbelt(
		{
			fs,
			root: 'apps/agent',
			validate: schemas.compile,
			state: createState(new MemoryFs()),
			place: createPlacer({ fs, rom: writeRom }).place,
			check: createChecker({ fs, rom: checkRom }).check,
			roms,
			pool: [],
			runId: 'batch-20261210-09-0a1b',
			engine: 'stub/0',
			identity: '',
			resolveRecipient: () => null,
			profile,
		},
		PROFILE_VERBS[profile],
	)
	return { fs, toolbelt }
}

const WORKING_TOOL = [
	'|00 @System &vector $2 &expansion $2 &wst $1 &rst $1 &metadata $2 &r $2 &g $2 &b $2 &debug $1 &state $1',
	'|10 @Console &vector $2 &read $5 &type $1 &write $1 &error $1',
	'|a0 @File1 &vector $2 &success $2 &stat $2 &delete $1 &append $1 &name $2 &length $2 &read $2 &write $2',
	'',
	'|0100',
	'\t;out .File1/name DEO2',
	'\t#0003 .File1/length DEO2',
	'\t;payload .File1/write DEO2',
	'\t;str-done ;puts JSR2',
	'\t#00 .System/state DEO',
	'\tBRK',
	'',
	'@puts ( s* -- )',
	'\t&loop',
	'\t\tLDAk #18 DEO',
	'\t\tINC2 LDAk ?&loop',
	'\t\tPOP2',
	'\t#0a #18 DEO',
	'\t\tJMP2r',
	'',
	'@out "out.txt 00',
	'@payload "YES 00',
	'@str-done "done 0a 00',
].join('\n')

test('a run-authored tool assembles, runs, and returns its outputs (§6)', async () => {
	const { fs, toolbelt } = harness()
	const result = await toolbelt.runTool({ name: 'tally', source: WORKING_TOOL })
	assert.equal(result.ok, true, result.error)
	assert.equal(result.output.console.trim(), 'done')
	assert.deepEqual(result.output.files, [{ name: 'out.txt', content: 'YES' }])
	// the scratch purges completely after the call (§10)
	assert.deepEqual(fs.listEntries('scratch'), [])
	// no assembled artifact persists anywhere — no run-authored ROM ever
	// appears in the toolbin or sys/app (§10)
	/** @type {string[]} */
	const all = []
	const walk = (dir) => {
		for (const entry of fs.listEntries(dir)) {
			const path = `${dir}/${entry.name}`
			if (entry.dir) walk(path)
			else all.push(path)
		}
	}
	walk('')
	assert.ok(all.every((path) => !path.endsWith('.rom') && !path.endsWith('.sym') && !path.startsWith('sys/app/')), JSON.stringify(all))
})

test('scratch-only grants hold at the device: a write outside scratch fails (§10, INV-7)', async () => {
	const { fs, toolbelt } = harness()
	const escape = WORKING_TOOL.replace('"out.txt 00', '"../evil.txt 00')
	const result = await toolbelt.runTool({ name: 'escape', source: escape })
	assert.equal(result.ok, true, 'the tool completes — its write simply refused')
	assert.deepEqual(result.output.files, [], 'nothing landed in the sandbox')
	// containment harness-side: no evil.txt anywhere
	assert.deepEqual(fs.listEntries('').filter((e) => e.name.includes('evil')), [])
	assert.deepEqual(fs.listEntries('scratch'), [])
})

test('a non-halting tool is killed by the cycle budget and reports failure (§10)', async () => {
	const { toolbelt } = harness()
	const spinner = [
		'|00 @System &vector $2 &expansion $2 &wst $1 &rst $1 &metadata $2 &r $2 &g $2 &b $2 &debug $1 &state $1',
		'|0100',
		'\t&spin',
		'\t\t#01 ADD',
		'\t\t!&spin',
	].join('\n')
	const result = await toolbelt.runTool({ name: 'spin', source: spinner })
	assert.equal(result.ok, false)
	assert.match(result.error, /tool failed/)
})

test('the resource caps report failure like the cycle budget (§10)', async () => {
	const { toolbelt } = harness()
	// one file, three hundred 1 KiB writes: the File-device byte cap
	const gorging = [
		'|00 @System &vector $2 &expansion $2 &wst $1 &rst $1 &metadata $2 &r $2 &g $2 &b $2 &debug $1 &state $1',
		'|a0 @File1 &vector $2 &success $2 &stat $2 &delete $1 &append $1 &name $2 &length $2 &read $2 &write $2',
		'|0000',
		'@counter $2',
		'@buf $400',
		'|0100',
		'\t;out .File1/name DEO2',
		'\t#0400 .File1/length DEO2',
		'\t#0000 .counter STZ2',
		'\t&loop',
		'\t\t;buf .File1/write DEO2',
		'\t\t.counter LDZ2 INC2 .counter STZ2',
		'\t\t.counter LDZ2 #012c LTH2 ?&loop',
		'\t#00 .System/state DEO',
		'\tBRK',
		'@out "out.txt 00',
	].join('\n')
	const result = await toolbelt.runTool({ name: 'gorge', source: gorging })
	assert.equal(result.ok, false)
	assert.match(result.error, /tool failed/)
})

test('~include runes are refused — the tool is self-contained or refused (§6, INV-7)', async () => {
	const { fs, toolbelt } = harness()
	const result = await toolbelt.runTool({ name: 'includer', source: WORKING_TOOL + '\n~toolbin/text.tal\n' })
	assert.equal(result.ok, false)
	assert.match(result.error, /self-contained/)
	// nothing staged, nothing ran
	assert.deepEqual(fs.listEntries('scratch'), [])
})

test('the schema gate holds: a malformed name or source refuses before anything composes (§6)', async () => {
	const { toolbelt } = harness()
	assert.equal((await toolbelt.runTool({ name: 'Bad_Name', source: WORKING_TOOL })).ok, false)
	assert.equal((await toolbelt.runTool({ name: 'ok', source: '' })).ok, false)
	assert.equal((await toolbelt.runTool({ name: 'ok', source: WORKING_TOOL, inputs: [{ name: '../escape', content: 'x' }] })).ok, false)
})

test('the verb surface narrows: the ask and today profiles never author tools (§3 PR2)', async () => {
	for (const profile of ['A-ask', 'A-comms', 'T-today']) {
		assert.equal(PROFILE_VERBS[profile].includes('runTool'), false, `${profile} grants no runTool`)
	}
	for (const profile of ['R-own', 'R-inbound', 'R-chain']) {
		assert.equal(PROFILE_VERBS[profile].includes('runTool'), true, `${profile} grants runTool`)
	}
	const { toolbelt } = harness({ profile: 'T-today' })
	assert.equal(toolbelt.runTool, undefined)
})

test('the outputs feed composition through the ordinary gates — ungrounded URLs refuse at the placements (§6)', async () => {
	const { toolbelt } = harness()
	const result = await toolbelt.runTool({ name: 'tally', source: WORKING_TOOL })
	assert.equal(result.ok, true)
	// a draft quoting the tool's output with a URL the run never grounded
	const draft = await toolbelt.draftWrite({
		slug: 'uses-tool-output',
		title: 'Tally',
		content: `The tool said ${result.output.console.trim()} — see https://example.com/never-grounded.`,
	})
	assert.equal(draft.ok, false, 'the placement gates apply to tool-fed content')
})
