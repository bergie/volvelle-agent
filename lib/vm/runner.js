// SPDX-License-Identifier: EUPL-1.2
// The sandboxed headless tool-ROM runner (SPEC.md §6, AD20): mounts
// policy and access modes enforced at the device, a deterministic cycle
// budget, and hard resource caps — scratch size, file count, output
// bytes — with no transport, network, or datetime device present. The
// staged working directory holds plain files only (the FsPort adapters
// have no symlink or special-file form); containment re-verifies per
// operation (resolved-path check-and-use).
//
// Device surface: Console (page 0x10 — args in via the uxn2 CLI
// convention, output text out) and the two File devices (0xa0/0xb0 —
// the copy-then-delete mechanism; setting `name` is the open and the
// implicit close). Everything else reads zero. A ROM halting itself
// through System/state ends the run with that code.

// @ts-check

import { createUxn, UxnFault } from './uxn.js'

/** Hard resource caps (§6): defaults; host policy may narrow. */
export const DEFAULTS = {
	cycles: 2_000_000,
	maxFiles: 64,
	maxBytes: 262_144, // File-device traffic budget
	maxOutput: 8192,
}

/**
 * @typedef {Object} ToolRun
 * @property {Uint8Array} rom the tool ROM's program image
 * @property {string} dir the staged working directory, relative to the
 *   runner's fs — the sandbox root; paths cannot escape it
 * @property {string[]} [args] console arguments (the uxn2 CLI convention:
 *   argument characters, newline separators, a final newline)
 * @property {number} [cycles] the deterministic cycle budget override
 */

/**
 * @typedef {Object} ToolRunResult
 * @property {boolean} ok false on a fault, a budget, or a cap refusal —
 *   the harness treats every !ok as a failed tool call (fail closed)
 * @property {string} output the ROM's console text
 * @property {number} [exit] the System/state halt code when self-halted
 * @property {string} [error] the fault or cap-refusal reason
 */

/**
 * @param {{ fs: import('../fs-port.js').FsPort, cycles?: number, maxFiles?: number, maxBytes?: number, maxOutput?: number }} env
 * @returns {{ run: (sel: ToolRun) => ToolRunResult }}
 */
export function createVmRunner(env) {
	const fs = env.fs

	/**
	 * Run one tool ROM over its staged working directory.
	 *
	 * @param {ToolRun} sel
	 * @returns {ToolRunResult}
	 */
	function run(sel) {
		const rom = sel.rom
		// '.' normalizes to the bound root itself — the staging discipline
		// (a tool verb runs in its own named scratch) belongs to the
		// harness-driven callers, never to the runner primitive
		const dir = (sel.dir === '.' ? '' : sel.dir).replace(/\/+$/, '')
		const cycles = sel.cycles ?? env.cycles ?? DEFAULTS.cycles
		const maxFiles = env.maxFiles ?? DEFAULTS.maxFiles
		const maxBytes = env.maxBytes ?? DEFAULTS.maxBytes
		const maxOutput = env.maxOutput ?? DEFAULTS.maxOutput
		if (dir.startsWith('/') || dir.split('/').includes('..')) {
			return { ok: false, output: '', error: 'the working directory must be a named scratch directory inside the sandbox root' }
		}

		/** @type {string[]} */
		const output = []
		let bytesSpent = 0
		/** @type {number | null} */
		let exitCode = null

		// Containment (per operation, check-and-use): the sandbox root is
		// the exchange surface — absolute paths, empty paths, and `..`
		// escapes resolve to null, and a null target fails the operation.
		/**
		 * @param {string | null} path
		 * @returns {string | null}
		 */
		const contain = (path) => {
			if (path === null || path === '' || path.startsWith('/')) return null
			if (path.split('/').includes('..')) return null
			return dir === '' ? path : `${dir}/${path}`
		}

		/**
		 * Read a zero-terminated path string from RAM.
		 *
		 * @param {number} addr
		 * @param {Uint8Array} ram
		 * @returns {string}
		 */
		const pathAt = (addr, ram) => {
			/** @type {string[]} */
			const chars = []
			for (let at = addr & 0xffff; at < 0x10000; at++) {
				const byte = ram[at]
				if (byte === 0) break
				chars.push(String.fromCharCode(byte))
				if (chars.length > 512) break
			}
			return chars.join('')
		}

		/**
		 * One File device's state: the open name is the position anchor —
		 * setting it (the open) resets the position; the append flag
		 * survives across opens (it is a device-level mode).
		 *
		 * @typedef {{ name: string | null, pos: number, append: boolean, length: number, success: number }} FileState
		 */

		/** @type {FileState} */
		const makeFileState = () => ({ name: null, pos: 0, append: false, length: 0, success: 0 })

		/**
		 * @param {FileState} state
		 * @returns {FileState}
		 */
		const fileDei = (state, port) => {
			switch (port) {
				case 0x02: // success, high byte
					return (state.success >> 8) & 0xff
				case 0x03: // success, low byte
					return state.success & 0xff
				default:
					return 0
			}
		}

		/**
		 * @param {FileState} state
		 * @param {number} port the port offset 0x00-0x0f
		 * @param {number} value the full 16-bit value for DEO2, the byte
		 *   value for a byte DEO
		 * @param {Uint8Array} ram
		 * @param {boolean} bs short mode (DEO2)
		 */
		const fileDeo = (state, port, value, ram, bs) => {
			// the 16-bit ports' pointers ride whole on a DEO2; a byte DEO to
			// one of them addresses the low byte alone (not a real pattern,
			// but bounded)
			const addr = bs ? value & 0xffff : value & 0xff
			switch (port) {
				case 0x04: {
					// stat: write the four detail characters (the size as
					// 4 hex chars, ???? when missing) into RAM
					const target = contain(state.name)
					const bytes = target === null ? null : fs.read(target)
					const detail = bytes === null ? '????' : bytes.length.toString(16).padStart(4, '0')
					for (let i = 0; i < 4; i++) ram[(addr + i) & 0xffff] = detail.charCodeAt(i)
					state.success = 4
					return
				}
				case 0x06: {
					// delete: any write removes the named file
					const target = contain(state.name)
					const existed = target !== null && fs.read(target) !== null
					if (existed) fs.remove(/** @type {string} */ (target))
					state.success = existed ? 1 : 0
					return
				}
				case 0x07:
					state.append = value === 0x01
					return
				case 0x08: {
					// name: the open (and the implicit close)
					state.name = pathAt(addr, ram)
					state.pos = 0
					state.success = state.name === '' ? 0 : 1
					return
				}
				case 0x0a:
					state.length = addr
					return
				case 0x0c: {
					// read: pull up to length bytes from the open name
					const target = contain(state.name)
					if (target === null || state.length === 0 || !fs.exists(target)) {
						state.success = 0
						return
					}
					const bytes = fs.read(target)
					if (bytes !== null) {
						// a file: the chunk continues from the last position
						const chunk = bytes.slice(state.pos, state.pos + state.length)
						ram.set(chunk, addr)
						state.success = chunk.length
						state.pos += chunk.length
						return
					}
					// a directory: the platform's own listing
					const text = fs
						.listEntries(target)
						.map((entry) => {
							const size = entry.dir ? '----' : (fs.read(`${target}/${entry.name}`)?.length ?? 0).toString(16).padStart(4, '0')
							return `${size}\t${entry.name}${entry.dir ? '/' : ''}\n`
						})
						.join('')
					const encoded = new TextEncoder().encode(text)
					const chunk = encoded.slice(state.pos, state.pos + state.length)
					ram.set(chunk, addr)
					state.success = chunk.length
					state.pos += chunk.length
					return
				}
				case 0x0e: {
					// write: push up to length bytes into the open name
					const target = contain(state.name)
					if (target === null || state.length === 0) {
						state.success = 0
						return
					}
					if (bytesSpent + state.length > maxBytes) {
						throw new UxnFault(`File-device byte cap exceeded (${maxBytes})`, { pc: 0, opcode: 0, wst: [], rst: [] })
					}
					const data = ram.slice(addr, addr + state.length)
					const existing = state.append || state.pos > 0 ? fs.read(target) : null
					const merged = existing === null ? data : concat(existing, data)
					fs.write(target, merged)
					bytesSpent += state.length
					state.pos += state.length
					state.success = state.length
					return
				}
				default:
					return
			}
		}

		// Console args, pre-queued (the runner's uxn2 CLI convention): each
		// argument's characters (type 2), a newline separator per argument
		// (type 3), and a final newline (type 4). Console/read pops the
		// queue — 0 when empty — and Console/type peeks the next byte's
		// type. A tool ROM reads until the 0 or newline.
		/** @type {{ byte: number, type: number }[]} */
		const consoleIn = []
		const args = sel.args ?? []
		for (const arg of args) {
			for (const char of arg) consoleIn.push({ byte: char.charCodeAt(0) & 0xff, type: 0x02 })
			consoleIn.push({ byte: 0x0a, type: 0x03 })
		}
		if (args.length > 0) consoleIn.push({ byte: 0x0a, type: 0x04 })

		/** @type {Map<number, FileState>} */
		const files = new Map([
			[0xa0, makeFileState()],
			[0xb0, makeFileState()],
		])

		const dei = (port) => {
			const page = port & 0xf0
			const off = port & 0x0f
			if (page === 0x10) {
				if (off >= 0x02 && off <= 0x06) {
					// Console/read: pop the queue; 0 when empty
					const next = consoleIn.shift()
					return next === undefined ? 0 : next.byte
				}
				if (off === 0x07) return consoleIn[0]?.type ?? 0
				return 0
			}
			const state = files.get(page)
			if (state !== undefined) return fileDei(state, off)
			return 0
		}

		const deo = (port, value, bs) => {
			const page = port & 0xf0
			const off = port & 0x0f
			if (page === 0x00) {
				if (off === 0x0f) {
					// System/state: the port byte (a DEO2's high byte)
					const code = (bs ? (value >> 8) & 0xff : value) & 0x7f
					if (code !== 0) exitCode = code
				}
				return
			}
			if (page === 0x10) {
				if (off === 0x08 || off === 0x09) {
					// Console/write and Console/error: the port byte (a
					// DEO2's high byte lands on write, its low on error)
					const byte = bs ? (value >> 8) & 0xff : value & 0xff
					if (byte !== 0 || off === 0x08) {
						output.push(String.fromCharCode(byte))
						if (output.join('').length > maxOutput) {
							throw new UxnFault(`Console output cap exceeded (${maxOutput})`, { pc: 0, opcode: 0, wst: [], rst: [] })
						}
					}
				}
				return
			}
			const state = files.get(page)
			if (state !== undefined) fileDeo(state, off, value, uxn.ram, bs)
		}

		const uxn = createUxn(rom, { cycles, dei, deo })
		try {
			uxn.run()
		} catch (error) {
			if (error instanceof UxnFault) {
				return { ok: false, output: output.join(''), error: error.message }
			}
			throw error
		}
		// resource caps checked after the run: the scratch file count
		if (countFiles(dir) > maxFiles) {
			return { ok: false, output: output.join(''), error: `scratch file cap exceeded (${maxFiles})` }
		}
		if (exitCode !== null && exitCode !== 0) {
			return { ok: false, output: output.join(''), exit: exitCode, error: `tool exited ${exitCode}` }
		}
		return { ok: true, output: output.join(''), ...(exitCode !== null ? { exit: exitCode } : {}) }
	}

	/**
	 * @param {Uint8Array} a
	 * @param {Uint8Array} b
	 * @returns {Uint8Array}
	 */
	function concat(a, b) {
		const out = new Uint8Array(a.length + b.length)
		out.set(a)
		out.set(b, a.length)
		return out
	}

	/**
	 * @param {string} dir
	 * @returns {number}
	 */
	function countFiles(dir) {
		/** @type {string[]} */
		const out = []
		const walk = (base) => {
			for (const entry of fs.listEntries(base)) {
				const path = base === '' ? entry.name : `${base}/${entry.name}`
				if (entry.dir) {
					walk(path)
					continue
				}
				out.push(path)
			}
		}
		walk(dir)
		return out.length
	}

	return { run }
}
