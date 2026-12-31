// SPDX-License-Identifier: EUPL-1.2
// The sandboxed headless tool-ROM runner (SPEC.md §6, AD20): every
// sandbox boundary lives HERE, in the runner's device layer — never in
// the ROMs. Mount policy and access modes are enforced at the device
// (per-operation, resolved-path check-and-use), writes place atomically
// through a temp sibling and a rename (utility.md §7.6), and the hard
// resource caps — scratch size, file count, file bytes, output bytes —
// bound the damage any ROM can do. A hostile ROM's escape attempts all
// fail closed: its own logic cannot widen what the device allows. There
// is no transport, network, or datetime device; the staged working
// directory holds plain files only (the FsPort adapters have no symlink
// or special-file form).
//
// Device surface: Console (page 0x10 — args in via the uxn2 CLI
// convention, output text out) and the two File devices (0xa0/0xb0 —
// the copy-then-delete mechanism; setting `name` is the open and the
// implicit close). Everything else reads zero. A ROM halting itself
// through System/state ends the run with that code.
//
// The mount policy (optional): a policy-less runner treats the whole
// sandbox as writable — the right posture for the harness's own staged
// scratch runs. A run-mediated execution passes a policy: the granted
// write trees (everything else is read-only at the device), and the
// agent-own provenance mode (AD3) — an overwrite of an existing file
// without `author: agent` in its head refuses at the device.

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
 * The mount policy (§6, AD3): the write-granted trees, everything else
 * read-only at the device; `provenance` turns the agent-own access mode
 * on — an overwrite of an existing file without `author: agent` in its
 * head refuses at the device, never a silent clobber.
 *
 * @typedef {Object} MountPolicy
 * @property {string[]} [write] working-root-relative tree prefixes the
 *   ROM may write or delete under; DEFAULT: the whole sandbox
 * @property {boolean} [provenance] the agent-own access mode for the
 *   write-granted trees
 */

/**
 * @typedef {Object} ToolRun
 * @property {Uint8Array} rom the tool ROM's program image
 * @property {string} dir the staged working directory, relative to the
 *   runner's fs — the sandbox root; paths cannot escape it
 * @property {string[]} [args] console arguments (the uxn2 CLI convention:
 *   argument characters, newline separators, a final newline)
 * @property {number} [cycles] the deterministic cycle budget override
 * @property {{ onStep?: (pc: number, opcode: number, wst: number[], rst: number[]) => void }} [trace]
 *   optional per-instruction debug hook — diagnostic plumbing, never a
 *   semantic input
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
 * @param {{ fs: import('../fs-port.js').FsPort, cycles?: number, maxFiles?: number, maxBytes?: number, maxOutput?: number, policy?: MountPolicy }} env
 * @returns {{ run: (sel: ToolRun) => ToolRunResult }}
 */
export function createVmRunner(env) {
	const fs = env.fs
	const policy = env.policy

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
		const trace = sel.trace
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
			const segments = path.split('/')
			// traversal never names a file — the sandbox is the exchange root
			if (segments.includes('..')) return null
			// control bytes never name a file: they poison the listing and
			// sidecar formats downstream (§10) — the tab, the newline, the DEL
			if (/[\u0000-\u001f\u007f]/.test(path)) return null
			// single-dot and empty segments normalize away — a backend key
			// like `a/./b` is the same file as `a/b` on the OS, so the device
			// pins one canonical form regardless of the adapter
			const canonical = segments.filter((segment) => segment !== '.' && segment !== '').join('/')
			// a name the host cannot carry refuses — NAME_MAX (255) is the
			// portable floor across the agent's hosts; refusing is backend-
			// independent, an OS-dependent partial write is not
			if (canonical === '' || canonical.length > 255) return null
			return dir === '' ? canonical : `${dir}/${canonical}`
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
		/**
		 * The File-completion vector (Varvara): the File page's own vector
		 * fires after each completed operation — the modern tool ROMs'
		 * assembly pipelines are stateful across these invocations.
		 * Re-entrant calls (a vector performing further file operations)
		 * are suppressed.
		 *
		 * @param {number} page the device page base (0xa0 / 0xb0)
		 */
		const fireFileVector = (page) => {
			const vector = (uxn.dev[page] << 8) | uxn.dev[page + 1]
			if (vector === 0 || fileVectorBusy) return
			fileVectorBusy = true
			try {
				uxn.evalVector(vector)
			} finally {
				fileVectorBusy = false
			}
		}

		/**
		 * The device-layer write grant (§6): a policy-less runner treats the
		 * whole sandbox as writable; a policy runner refuses any write or
		 * delete outside the granted trees, before any byte moves.
		 *
		 * @param {string | null} path the contained target
		 * @returns {boolean}
		 */
		const writable = (path) => {
			if (path === null) return false
			if (policy === undefined || policy.write === undefined) return true
			return (policy.write ?? []).some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
		}

		/**
		 * The agent-own access mode (AD3) at the device: overwriting an
		 * existing file without `author: agent` in its head refuses — the
		 * ROM's own logic cannot widen this.
		 *
		 * @param {string} target
		 * @returns {boolean}
		 */
		const provenanceOk = (target) => {
			if (policy?.provenance !== true) return true
			const existing = fs.read(target)
			if (existing === null) return true
			const head = new TextDecoder().decode(existing.slice(0, 512))
			return head.includes('author: agent')
		}

		/**
		 * The device's atomic placement (utility.md §7.6): the bytes land
		 * through a temp sibling and a rename — a reader observes either
		 * the previous content or the complete new content, never a
		 * partial file. A host refusal (a target that exists as a
		 * directory, an unwritable tree) fails closed: the temp sibling is
		 * cleaned up, nothing moves, and the caller reports success 0.
		 *
		 * @param {string} target
		 * @param {Uint8Array} data the complete file content after merge
		 * @returns {boolean} placed, or refused
		 */
		const placeAtomic = (target, data) => {
			const tmp = `${target}.tmp`
			try {
				fs.write(tmp, data)
				fs.rename(tmp, target)
			} catch {
				// the cleanup is failure-proof too — a host refusal (a name
				// too long for the OS, an unwritable tree) reports success 0,
				// never a fault escaping the device layer
				try {
					fs.remove(tmp)
				} catch {
					// nothing recoverable: the refused name's sibling may not
					// exist at all — the refusal verdict stands either way
				}
				return false
			}
			return true
		}

		const fileDeo = (state, port, value, ram, bs) => {
			// the 16-bit ports' pointers ride whole on a DEO2; a byte DEO to
			// one of them addresses the low byte alone (not a real pattern,
			// but bounded)
			const addr = bs ? value & 0xffff : value & 0xff
			switch (port) {
				case 0x04: {
					// stat: the pending length's worth of detail characters —
					// hex size padded to that width, '?' when the size exceeds
					// the width's hex digits, '-' for a directory, '!' padding
					// when the file is missing (the reference device's
					// detailChars). An empty or unresolvable name returns 0 with
					// no detail, matching the reference device's resolvePath-null
					// semantics
					const target = contain(state.name)
					if (target === null || state.name === '') {
						state.success = 0
						return
					}
					const bytes = fs.read(target)
					const len = Math.max(state.length, 1)
					if (bytes === null) {
						// missing (a path with children reads as a directory:
						// the '-' detail) — the '!' padding otherwise, success
						// still the pending length
						const pad = fs.listEntries(target).length > 0 ? 0x2d : 0x21
						for (let i = 0; i < len; i++) ram[(addr + i) & 0xffff] = pad
					} else {
						const size = bytes.length
						const detail = size >= 1 << (len * 4) ? '?'.repeat(len) : size.toString(16).padStart(len, '0')
						for (let i = 0; i < len; i++) ram[(addr + i) & 0xffff] = detail.charCodeAt(i)
					}
					// the success = the pending length (the reference device's
					// doStat returns len, not a fixed 4)
					state.success = state.length
					return
				}
				case 0x06: {
					// delete: a write removes the named file — a device-layer
					// grant, the same as a byte write
					const target = contain(state.name)
					if (!writable(target)) {
						state.success = 0
						return
					}
					const existed = target !== null && fs.read(target) !== null
					if (existed) fs.remove(/** @type {string} */ (target))
					state.success = existed ? 1 : 0
					return
				}
				case 0x07:
					state.append = value === 0x01
					return
				case 0x08: {
					// name: the open (and the implicit close) — the open clears
					// the success port (the reference device's doOpen: a probe
					// pattern reads 0 until a read or write lands)
					state.name = pathAt(addr, ram)
					state.pos = 0
					state.success = 0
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
					// write: push up to length bytes into the open name — the
					// mount grant and the agent-own provenance gate first, the
					// bytes landing through a temp sibling and a rename
					const target = contain(state.name)
					if (!writable(target)) {
						state.success = 0
						return
					}
					if (!provenanceOk(/** @type {string} */ (target))) {
						state.success = 0
						return
					}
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
					if (!placeAtomic(target, merged)) {
						// the host refused (a directory target, an unwritable
						// tree): nothing moved, the run's byte spend doesn't count
						state.success = 0
						return
					}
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
		for (let i = 0; i < args.length; i++) {
			const arg = args[i]
			const final = i === args.length - 1
			for (const char of arg) consoleIn.push({ byte: char.charCodeAt(0) & 0xff, type: 0x02 })
			// the last argument's newline is the final delimiter (type 4);
			// earlier arguments separate with type 3 — the reference's
			// console_input marks exactly one final
			consoleIn.push({ byte: 0x0a, type: final ? 0x04 : 0x03 })
		}
		let vectorDriven = false
		let cursor = 0
		let fileVectorBusy = false
		// Console/type: has_args before the boot eval (the uxn2 CLI
		// convention), the delivered byte's type after — the runner owns
		// the byte: the vector loop sets it per eval, the spin convention
		// tracks the cursor
		let typeByte = args.length > 0 ? 0x01 : 0x00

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
					// Console/read: the current byte — popped in the spin
					// convention (each read advances), static in vector
					// mode (the harness advances after each vector eval)
					const next = consoleIn[cursor]
					if (next === undefined) return 0
					if (!vectorDriven) {
						cursor++
						typeByte = consoleIn[cursor]?.type ?? 0
					}
					return next.byte
				}
				if (off === 0x07) return typeByte
				return uxn.dev[port]
			}
			const state = files.get(page)
			if (state !== undefined) return fileDei(state, off)
			return uxn.dev[port]
		}

		const deo = (port, value, bs) => {
			const page = port & 0xf0
			const off = port & 0x0f
			if (page === 0x00) {
				if (off === 0x0f) {
					// System/state: the port byte (a DEO2's high byte)
					const code = (bs ? (value >> 8) & 0xff : value) & 0x7f
					if (code !== 0) exitCode = code
					return
				}
				if (off === 0x02 && bs) {
					// System/expansion (Varvara): the value names a RAM record:
					// op byte, length*, bank*, addr*, then fill's value byte or
					// the copy's dst bank* + addr*. The core is one 64K bank —
					// every range clamps into it, fail bounded
					runExpansion(value)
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
			if (state !== undefined) {
				fileDeo(state, off, value, uxn.ram, bs)
				// the completion vector fires for stat/delete/read/write
				if (off === 0x04 || off === 0x06 || off === 0x0c || off === 0x0e) fireFileVector(page)
			}
		}

		/**
		 * The System/expansion operation (Varvara): one memory record —
		 * fill (0x00) or a byte copy forward/backward (0x01/0x02). Bounded
		 * into the runner's single 64K bank: a bank past it clamps the
		 * operation to nothing.
		 *
		 * @param {number} exp the record's RAM address
		 */
		const runExpansion = (exp) => {
			const ram = uxn.ram
			const at = exp & 0xffff
			const cmd = ram[at]
			const peek16 = (a) => (ram[a & 0xffff] << 8) | ram[(a + 1) & 0xffff]
			const length = peek16(at + 1)
			const base = (peek16(at + 3) % 16) * 0x10000
			const addr = peek16(at + 5)
			if (cmd === 0x00) {
				// fill
				const value = ram[(at + 7) & 0xffff]
				const start = base + addr
				if (start >= base + 0x10000) return
				const end = Math.min(start + length, base + 0x10000)
				ram.fill(value, start, end)
			} else if (cmd === 0x01 || cmd === 0x02) {
				// cpyl / cpyr: the copy direction only matters for overlap
				const dstBase = (peek16(at + 7) % 16) * 0x10000
				const dstAddr = peek16(at + 9)
				const src = base + addr
				const dst = dstBase + dstAddr
				const len = Math.min(length, base + 0x10000 - src, dstBase + 0x10000 - dst)
				if (len <= 0) return
				if (cmd === 0x01) {
					for (let i = 0; i < len; i++) ram[dst + i] = ram[src + i]
				} else {
					for (let i = len - 1; i >= 0; i--) ram[dst + i] = ram[src + i]
				}
			}
		}

		const uxn = createUxn(rom, { cycles, dei, deo, onStep: trace?.onStep })
		try {
			uxn.run()
			// the vector-driven convention: a ROM that registered a Console
			// vector during boot receives its input one byte per eval; the
			// cycle budget spans every eval of the run
			const vector = () => (uxn.dev[0x10] << 8) | uxn.dev[0x11]
			if (vector() !== 0) {
				vectorDriven = true
				while (cursor < consoleIn.length) {
					typeByte = consoleIn[cursor].type
					uxn.evalVector(vector())
					if (exitCode !== null) break
					if (vector() === 0) break
					cursor++
				}
			}
		} catch (error) {
			if (error instanceof UxnFault) {
				const site = Number.isInteger(error.pc) ? ` at 0x${error.pc.toString(16)} (${error.opcode.toString(16)})` : ''
				return { ok: false, output: output.join(''), error: `${error.message}${site}` }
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
