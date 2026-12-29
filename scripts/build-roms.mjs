#!/usr/bin/env node
// SPDX-License-Identifier: EUPL-1.2
// Assemble the toolbin ROMs from their .tal sources (SPEC.md §6: tool-ROMs
// assemble through the uxn toolchain). Run after any toolbin source change;
// the committed .rom artifacts are the runner's and the tests' runtime
// surface, and test/toolbin.test.js fails on drift.

// @ts-check

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { assemble } from '@meri-imperiumi/pi-uxn/src/assembler.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const toolbin = join(root, 'toolbin')

/** @type {string[]} */
const roms = ['check', 'probe-copy', 'purge', 'verify', 'write', 'read', 'list', 'search']
let failed = false
for (const name of roms) {
	/** @type {any} */
	const result = await assemble(join(toolbin, `${name}.tal`))
	if (!result.ok) {
		failed = true
		for (const error of result.errors) console.error(`${error.file}:${error.line} ${error.message}`)
		continue
	}
	const rom = readFileSync(result.romPath)
	writeFileSync(join(toolbin, `${name}.rom`), rom)
	console.log(`${name}.rom: ${rom.length} bytes`)
}
process.exit(failed ? 1 : 0)
