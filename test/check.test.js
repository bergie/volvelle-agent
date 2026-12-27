// SPDX-License-Identifier: EUPL-1.2
// The check-before-place gate (SPEC.md §6): check.rom runs inside the VM
// runner over the composed bytes; the gate refuses placement on any
// non-pass. The ROM assembles fresh from toolbin/check.tal and the
// committed check.rom artifact must stay byte-identical (build:roms).

// @ts-check

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assemble } from '@meri-imperiumi/pi-uxn/src/assembler.js'
import { createChecker } from '../lib/check.js'
import { MemoryFs } from '../lib/fs-port.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

/** @type {Uint8Array} */
let checkRom

before(async () => {
	/** @type {any} */
	const result = await assemble(join(root, 'toolbin', 'check.tal'))
	assert.ok(result.ok, JSON.stringify(result.errors ?? []))
	checkRom = new Uint8Array(readFileSync(result.romPath))
	// the committed artifact never drifts from the sources
	assert.deepEqual(Buffer.from(checkRom), readFileSync(join(root, 'toolbin', 'check.rom')))
})

test('a well-formed spool message passes the gate', () => {
	const fs = new MemoryFs()
	const checker = createChecker({ fs, rom: checkRom })
	const bytes = new TextEncoder().encode('schema: agent/review\nid: 00000001\n\nnote: hello world\n--end--\n')
	assert.deepEqual(checker.check('msg', bytes), { ok: true })
	// the gate's sandbox is removed after the run
	assert.deepEqual(fs.listEntries('scratch/check'), [])
})

test('each grammar failure refuses with the ROM reason', () => {
	const fs = new MemoryFs()
	const checker = createChecker({ fs, rom: checkRom })
	const missingTerminator = new TextEncoder().encode('schema: agent/review\nid: 00000001\n\nnote: hello world\n')
	const res = checker.check('msg', missingTerminator)
	assert.equal(res.ok, false)
	assert.equal(/** @type {{ reason: string }} */ (res).reason, 'missing-end-terminator')
	// the sandbox is removed even on a refusal
	assert.deepEqual(fs.listEntries('scratch/check'), [])
})

test('rec and md modes gate their own grammars', () => {
	const fs = new MemoryFs()
	const checker = createChecker({ fs, rom: checkRom })
	// a recfile sidecar: single-line fields
	const rec = new TextEncoder().encode('author: agent\nrun_id: batch-1\n\nid: m-abc\nkind: gloss\nbody: a note\n')
	assert.deepEqual(checker.check('rec', rec), { ok: true })
	// a recfile with a bare prose line refuses
	const badRec = new TextEncoder().encode('author: agent\n\nid: m-abc\nthis line has no separator\n')
	assert.equal(checker.check('rec', badRec).ok, false)
	// a draft with the mandated frontmatter passes
	const front = '---\nauthor: agent\nrun_id: batch-1\nstatus: draft\ncomputed-by: stub/0\nsources: \n---\n\n# Title\n\nBody.\n'
	assert.deepEqual(checker.check('md', new TextEncoder().encode(front)), { ok: true })
	// a draft missing a frontmatter key refuses
	const noKeys = new TextEncoder().encode('---\nauthor: agent\n---\n\nBody.\n')
	assert.equal(checker.check('md', noKeys).ok, false)
})

test('a runner fault or cap refusal fails the gate closed', () => {
	const fs = new MemoryFs()
	const checker = createChecker({ fs, rom: checkRom })
	// bytes the ROM faults on are hard to force from composed output; the
	// cap path is exercised through the runner's own suite — here: an
	// unknown mode refuses without running anything
	assert.deepEqual(checker.check(/** @type {any} */ ('exe'), new Uint8Array(0)), {
		ok: false,
		reason: 'unknown check mode: exe',
	})
})
