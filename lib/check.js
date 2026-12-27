// SPDX-License-Identifier: EUPL-1.2
// The check-before-place gate (SPEC.md §6, normative): every placement —
// margin_write, draft_write, outbound_stage, and fetch drops — requires a
// passing check.rom result before anything lands. The harness runs the
// toolbin's check.rom inside the sandboxed VM runner (AD20) over the
// composed bytes: the bytes stage as `input` in their own scratch
// directory, the ROM validates them against the consumer's own grammar,
// and the gate reads the ROM's verdict — `pass`, or `fail <reason>` with
// the reason surfaced to the caller. A runner fault or budget refusal is
// a failed check, never a bypass (fail closed).
//
// Checking is harness-driven, never a model verb: nothing to remember,
// nothing to skip.

// @ts-check

import { createVmRunner } from './vm/runner.js'

/** The check modes' console-arg letters (check.tal's dispatch). */
const MODES = /** @type {const} */ ({ msg: 'm', rec: 'r', md: 'd' })

/**
 * @typedef {Object} Checker
 * @property {(mode: keyof typeof MODES, bytes: Uint8Array) => { ok: true } | { ok: false, reason: string }} check
 *   validate composed bytes against the consumer's grammar; the gate
 *   refuses placement on !ok
 */

/**
 * @param {{ fs: import('./fs-port.js').FsPort, rom: Uint8Array, root?: string, sandboxDir?: string }} env
 *   fs bound to the agent working root; rom the assembled check.rom;
 *   root the sandbox parent (DEFAULT `scratch/check`)
 * @returns {Checker}
 */
export function createChecker(env) {
	const runner = createVmRunner({ fs: env.fs })
	const base = env.sandboxDir ?? 'scratch/check'
	let seq = 0
	return {
		/**
		 * @param {keyof typeof MODES} mode
		 * @param {Uint8Array} bytes
		 * @returns {{ ok: true } | { ok: false, reason: string }}
		 */
		check(mode, bytes) {
			const letter = MODES[mode]
			if (letter === undefined) return { ok: false, reason: `unknown check mode: ${String(mode)}` }
			seq += 1
			const dir = `${base}/${mode}-${seq}`
			env.fs.write(`${dir}/input`, bytes)
			/** @type {{ ok: boolean, output: string, error?: string }} */
			let result
			try {
				result = runner.run({ rom: env.rom, dir, args: [letter] })
			} finally {
				removeDeep(env.fs, dir)
			}
			// the sandbox is removed; the runner's console echo is the
			// verdict surface: "check-pass\n" or "check-fail <reason>\n".
			// The echo outranks the exit code — a `fail` verdict halts with
			// System/state 01, a legitimate refusal, never a fault
			if (result.output === 'check-pass\n') return { ok: true }
			if (result.output.startsWith('check-fail ')) {
				return { ok: false, reason: result.output.slice('check-fail '.length).trim() }
			}
			// no verdict echo: a fault, a budget, or a cap refusal — the
			// gate refuses, fail closed
			return { ok: false, reason: result.error ?? 'check.rom produced no verdict' }
		},
	}
}

/**
 * Depth-first removal of a sandbox directory (the runner's File-device
 * writes are plain files; the adapter's remove takes one path).
 *
 * @param {import('./fs-port.js').FsPort} fs
 * @param {string} dir
 */
function removeDeep(fs, dir) {
	for (const entry of fs.listEntries(dir)) {
		const path = `${dir}/${entry.name}`
		if (entry.dir) removeDeep(fs, path)
		else fs.remove(path)
	}
	fs.remove(dir)
}
