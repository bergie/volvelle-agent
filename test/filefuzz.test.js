// Node tests for the File-device fuzz corpus (§10): hostile and
// edge-case names through the harness's own File device — the TAP ROM
// pins the per-operation verdicts, this driver pins the sandbox
// containment harness-side: exactly the expected files land, nothing
// escapes the sandbox root.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'

import { assemble } from '@meri-imperiumi/pi-uxn/src/assembler.js'
import { NodeFs } from '../lib/node-fs.js'
import { createVmRunner } from '../lib/vm/runner.js'

/**
 * Depth-first listing under a root, relative paths.
 *
 * @param {string} base
 * @param {string} [rel]
 * @returns {string[]}
 */
function listDeep(base, rel = '') {
	/** @type {string[]} */
	const out = []
	const dir = rel === '' ? base : `${base}/${rel}`
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = rel === '' ? entry.name : `${rel}/${entry.name}`
		if (entry.isDirectory()) out.push(...listDeep(base, path))
		else out.push(path)
	}
	return out.sort()
}

test('the File device holds the fuzz corpus (§10)', async () => {
	const parent = mkdtempSync(join(tmpdir(), 'volvelle-fuzz-'))
	const sandbox = join(parent, 'sandbox')
	mkdirSync(sandbox)
	try {
		// the harness's own File device (§6, AD20) is the conformance
		// surface — the ROM rides it through the repo's VM runner
		const assembled = await assemble(new URL('../test/roms/filefuzz.tal', import.meta.url).pathname)
		if (!assembled.ok) {
			for (const error of assembled.errors) throw new Error(`${error.file}:${error.line} ${error.message}`)
		}
		const rom = new Uint8Array(readFileSync(assembled.romPath))
		const runner = createVmRunner({ fs: new NodeFs(sandbox) })
		const result = runner.run({ rom, dir: '' })
		assert.equal(result.ok, true, `the corpus ROM faults: ${result.error ?? ''}`)
		// every TAP line is ok — the 13 per-operation verdicts hold
		const lines = result.output.split('\n').filter((line) => line.startsWith('ok ') || line.startsWith('not ok '))
		assert.equal(lines.length, 13, `13 corpus verdicts, got ${lines.length}`)
		assert.equal(lines.filter((line) => line.startsWith('not ok ')).length, 0, lines.join('\n'))

		// the sandbox holds exactly the three expected files: the
		// NUL-truncated `a`, the canonicalized dot name, and the legal
		// space-bearing name — no tab/newline names, no overlong name
		const inside = listDeep(sandbox)
		assert.deepEqual(inside, ['a', 'dot.txt', 'sp ace.txt'])
		// nothing escaped the sandbox into its parent
		for (const escaped of ['escape.txt', 'escape2.txt', 'escape3.txt']) {
			assert.equal(existsSync(join(parent, escaped)), false, `${escaped} stayed in the sandbox`)
		}
	} finally {
		rmSync(parent, { recursive: true, force: true })
	}
})
