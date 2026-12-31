// SPDX-License-Identifier: EUPL-1.2
// The VM-mediated placer (SPEC.md §6, AD19): the harness composes bytes,
// stages them in a scratch directory, and write.rom places them through
// the File device — the same platform containment, policy-gated mounts,
// and atomic temp+rename placement every other tool call rides. The
// harness itself never writes a bundle tree. The mount policy derives
// from the destination: the first two path segments are the granted
// write tree (everything else in the run stays read-only at the device),
// and the drafts tree runs under the agent-own provenance mode (AD3) —
// a clobber of a human-authored draft refuses at the device. The scratch
// staging is removed after the run; the ROM's verdict is the result —
// `placed`, or a refusal (`refused`, `too-large`, `read-failed`, or a
// runner fault) which fails closed (§9, AD20).
//
// This retires the SD7 interim (scratch staging as the placement): the
// committed bytes land through the ROM, not the harness.

// @ts-check

import { createVmRunner } from './vm/runner.js'

/**
 * @typedef {Object} Placer
 * @property {(sel: { path: string, bytes: Uint8Array, envelope?: string[] }) => Promise<{ ok: true, output: { path: string } } | { ok: false, error: string }>} place
 *   stage the bytes and run write.rom; the verdict is the result. The
 *   `envelope` (§3) pins the run's write surfaces — the device refuses a
 *   destination outside it, so the grant never derives from the
 *   destination alone
 */

/**
 * @param {{ fs: import('./fs-port.js').FsPort, rom: Uint8Array }} env
 *   fs bound to the agent working root; rom the assembled write.rom
 * @returns {Placer}
 */
export function createPlacer(env) {
	const runner = createVmRunner({ fs: env.fs })
	let seq = 0
	return {
		/**
		 * @param {{ path: string, bytes: Uint8Array }} sel
		 * @returns {Promise<{ ok: true, output: { path: string } } | { ok: false, error: string }>}
		 */
		async place(sel) {
			const { path, bytes, envelope } = sel
			// the destination's first two segments name the write tree; the
			// ENVELOPE (§3, the run profile's write surfaces) is the authority:
			// a destination outside it refuses at the device, before any byte
			// moves — the grant never derives from the destination alone
			const segments = path.split('/')
			if (segments.length < 3) return { ok: false, error: `write.rom: destination outside a granted tree: ${path}` }
			const tree = `${segments[0]}/${segments[1]}`
			if (envelope !== undefined && !envelope.includes(tree)) {
				return { ok: false, error: `write.rom: destination outside the run's write envelope (§3): ${path}` }
			}
			// the drafts and briefings trees run under the agent-own
			// provenance mode (AD3) — a clobber of a human-authored file
			// refuses at the device; notes/briefings/ is the today family's
			// own write namespace (§7.4)
			const provenance = tree === 'notes/drafts' || tree === 'notes/briefings'
			seq += 1
			const dir = `scratch/place/${seq}`
			env.fs.write(`${dir}/in`, bytes)
			let result
			try {
				result = runner.run({
					rom: env.rom,
					dir: '.',
					args: [`${dir}/in`, path],
					policy: { write: [tree], provenance },
				})
			} finally {
				removeDeep(env.fs, dir)
			}
			const verdict = (result.output.split('\n')[0] ?? '').trim()
			if (!result.ok) {
				return { ok: false, error: `write.rom: ${verdict || result.error || 'refused'}` }
			}
			if (verdict !== 'placed') {
				return { ok: false, error: `write.rom refused: ${verdict}` }
			}
			return { ok: true, output: { path } }
		},
	}
}

/**
 * Remove a directory tree through the FsPort (the staging's cleanup):
 * entries first, then the directory itself — depth first, so the parent
 * still holds every child when they go.
 *
 * @param {import('./fs-port.js').FsPort} fs
 * @param {string} dir
 */
export function removeDeep(fs, dir) {
	for (const entry of fs.listEntries(dir)) {
		if (entry.dir) removeDeep(fs, `${dir}/${entry.name}`)
		else fs.remove(`${dir}/${entry.name}`)
	}
	fs.remove(dir)
}
