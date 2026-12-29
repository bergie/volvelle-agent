// SPDX-License-Identifier: EUPL-1.2
// The uxn core (SPEC.md AD20): the in-repo uxn5-class interpreter the VM
// runner binds. The supplied toolbin and run-authored tools alike run
// here, never as host-side code, so neither can escalate privilege:
// authority lives in mounts and policy, not in code (INV-7).
//
// Memory is 64 KiB with the zero page at 0x0000 and the program image
// loaded at 0x0100; the working and return stacks hold 256 bytes each;
// the device page is its own 256-byte space, never RAM. Shorts are
// big-endian in RAM and in the code stream; short values ride the stack
// high-byte-first with the low byte on top. DEI reads the first port as
// the high byte; DEO2 writes the high byte to the port, the low byte to
// port+1. The core runs one-shot: BRK halts, a fault reports the program
// counter and opcode at fault with both stacks dumped.

// @ts-check

export const MEMORY_SIZE = 0x100000
/** One bank: ordinary opcodes address bank 0; the System/expansion
 * device addresses all sixteen (the Varvara 80K+ model, matching the
 * reference core's 16 × 64 KB). */
export const BANK_SIZE = 0x10000
export const BANK_COUNT = 16
export const STACK_SIZE = 0x100
export const DEFAULT_CYCLE_BUDGET = 10_000_000

/** A fault: the program counter and opcode at fault, stacks dumped. */
export class UxnFault extends Error {
	/**
	 * @param {string} message
	 * @param {{ pc: number, opcode: number, wst: number[], rst: number[] }} state
	 */
	constructor(message, state) {
		super(message)
		this.name = 'UxnFault'
		this.pc = state.pc
		this.opcode = state.opcode
		this.wst = [...state.wst]
		this.rst = [...state.rst]
	}
}

/**
 * @param {Uint8Array} rom
 * `deo` receives one call per DEO instruction: in byte mode the single
 * byte value, in short mode (DEO2) the full 16-bit value to split
 * big-endian across the port pair by the handler. `onStep`, when
 * present, observes every instruction before it executes (a debug
 * affordance for tool-ROM bring-up, not a hot-path feature).
 *
 * @param {{ cycles?: number, dei?: (port: number, value: number) => number, deo?: (port: number, value: number, bs: boolean) => void, onStep?: (pc: number, opcode: number, wst: number[], rst: number[]) => void }} [options]
 * @returns {{ run: () => void, wst: number[], rst: number[] }}
 */
export function createUxn(rom, options = {}) {
	const ram = new Uint8Array(MEMORY_SIZE)
	ram.set(rom, 0x0100)
	const budget = options.cycles ?? DEFAULT_CYCLE_BUDGET
	// the device page is its own address space, never RAM — DEO must not
	// stomp the program image; DEI reads back the last DEO by default
	const dev = new Uint8Array(0x100)
	const dei = options.dei ?? ((port) => dev[port & 0xff])
	const deo = options.deo ?? (() => {})
	const onStep = options.onStep

	/** @type {number[]} */
	const wst = []
	/** @type {number[]} */
	const rst = []

	let pc = 0x0100
	let opcode = 0
	let cycles = 0

	/**
	 * @param {string} message
	 * @param {number} at
	 */
	function fault(message, at = (pc - 1) & 0xffff) {
		throw new UxnFault(message, { pc: at, opcode, wst, rst })
	}

	/**
	 * The instruction stream's big-endian short at an address.
	 *
	 * @param {number} addr
	 */
	function read16at(addr) {
		return (ram[addr & 0xffff] << 8) | ram[(addr + 1) & 0xffff]
	}

	/**
	 * @param {number} addr
	 * @param {boolean} bs
	 */
	function jump(addr, bs) {
		pc = bs ? addr & 0xffff : (pc + ((addr << 24) >> 24)) & 0xffff
	}

	/**
	 * @param {number} value
	 * @param {boolean} bs
	 * @param {number[]} stack
	 */
	function push(value, bs, stack = wst) {
		const size = bs ? 2 : 1
		if (stack.length + size > STACK_SIZE) fault('stack overflow')
		if (bs) {
			stack.push((value >> 8) & 0xff)
			stack.push(value & 0xff)
			return
		}
		stack.push(value & 0xff)
	}

	/**
	 * @param {number[]} stack
	 * @param {string} which
	 * @param {boolean} bs
	 */
	function pop(stack, which, bs) {
		const size = bs ? 2 : 1
		if (stack.length < size) fault(`${which} underflow`)
		if (bs) {
			const lo = stack.pop() ?? fault(`${which} underflow`)
			const hi = stack.pop() ?? fault(`${which} underflow`)
			return (hi << 8) | lo
		}
		return stack.pop() ?? fault(`${which} underflow`)
	}

	/**
	 * Run from an address until BRK: the boot vector, or a device
	 * vector's handler re-entered per delivered byte (the uxn2 CLI
	 * convention's vector-driven input).
	 *
	 * @param {number} from
	 */
	function runFrom(from) {
		// each eval owns its program counter: a nested eval (a device
		// vector fired mid-instruction) must never disturb the outer eval's
		// resume point — the reference core's per-eval local pc
		const savedPc = pc
		pc = from
		// vectors are stack-balanced by construction (the reference core's
		// semantic): the entry depths restore at a clean BRK, absorbing a
		// handler's residue instead of letting it accumulate across evals
		const entryWst = wst.length
		const entryRst = rst.length
		try {
		for(;;) {
			if (cycles++ > budget) fault('cycle budget exceeded')
			opcode = ram[pc]
			if (onStep) onStep(pc, opcode, wst, rst)
			const base = opcode & 0x1f
			const bs = (opcode & 0x20) !== 0
			const keep = (opcode & 0x80) !== 0
			const returnMode = (opcode & 0x40) !== 0
			pc = (pc + 1) & 0xffff
			if (base === 0) {
				// specials: BRK, JCI, JMI, JSI, LIT, LIT2, LITr, LIT2r
				switch (opcode & 0xe0) {
					case 0x00:
						// BRK halts the eval: the entry depths restore (the
						// vector's residue absorbed, the reference semantic)
						wst.length = entryWst
						rst.length = entryRst
						return
					case 0x20: {
						// JCI
						const cond = pop(wst, 'working', 0)
						const offset = read16at(pc)
						pc = (pc + (cond !== 0 ? offset : 0) + 2) & 0xffff
						break
					}
					case 0x40: {
						// JMI
						pc = (pc + read16at(pc) + 2) & 0xffff
						break
					}
					case 0x60: {
						// JSI
						if (rst.length + 2 > STACK_SIZE) fault('return stack overflow')
						rst.push(((pc + 2) >> 8) & 0xff, (pc + 2) & 0xff)
						pc = (pc + read16at(pc) + 2) & 0xffff
						break
					}
					case 0x80: {
						// LIT
						if (wst.length >= STACK_SIZE) fault('working stack overflow')
						wst.push(ram[pc])
						pc = (pc + 1) & 0xffff
						break
					}
					case 0xa0: {
						// LIT2
						push(read16at(pc), 1)
						pc = (pc + 2) & 0xffff
						break
					}
					case 0xc0: {
						// LITr
						if (rst.length >= STACK_SIZE) fault('return stack overflow')
						rst.push(ram[pc])
						pc = (pc + 1) & 0xffff
						break
					}
					case 0xe0: {
						// LIT2r
						push(read16at(pc), 1, rst)
						pc = (pc + 2) & 0xffff
						break
					}
				}
				continue
			}
			// keep mode reads the copy; pushes go to the active stack either way
			const active = returnMode ? rst : wst
			const other = returnMode ? wst : rst
			const work = keep ? [...active] : active
			const mask = bs ? 0xffff : 0xff
			switch (base) {
				case 0x01: {
					// INC
					const a = pop(work, 'active', bs)
					push((a + 1) & mask, bs, active)
					break
				}
				case 0x02:
					// POP
					pop(work, 'active', bs)
					break
				case 0x03: {
					// NIP: [x, y] → [y] — keeps the top, discards the one below
					const a = pop(work, 'active', bs)
					pop(work, 'active', bs)
					push(a, bs, active)
					break
				}
				case 0x04: {
					// SWP: [x, y] → [y, x] — the new bottom is the popped top
					const a = pop(work, 'active', bs)
					const b = pop(work, 'active', bs)
					push(a, bs, active)
					push(b, bs, active)
					break
				}
				case 0x05: {
					// ROT
					const a = pop(work, 'active', bs)
					const b = pop(work, 'active', bs)
					const c = pop(work, 'active', bs)
					push(b, bs, active)
					push(a, bs, active)
					push(c, bs, active)
					break
				}
				case 0x06: {
					// DUP
					const a = pop(work, 'active', bs)
					push(a, bs, active)
					push(a, bs, active)
					break
				}
				case 0x07: {
					// OVR
					const a = pop(work, 'active', bs)
					const b = pop(work, 'active', bs)
					push(b, bs, active)
					push(a, bs, active)
					push(b, bs, active)
					break
				}
				case 0x08: {
					// EQU
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push(a === b ? 1 : 0, 0, active)
					break
				}
				case 0x09: {
					// NEQ
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push(a !== b ? 1 : 0, 0, active)
					break
				}
				case 0x0a: {
					// GTH
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push(a > b ? 1 : 0, 0, active)
					break
				}
				case 0x0b: {
					// LTH
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push(a < b ? 1 : 0, 0, active)
					break
				}
				case 0x0c: {
					// JMP
					const addr = pop(work, 'active', bs)
					jump(addr, bs)
					break
				}
				case 0x0d: {
					// JCN
					const cond = pop(work, 'active', 0)
					const addr = pop(work, 'active', bs)
					if (cond !== 0) jump(addr, bs)
					break
				}
				case 0x0e: {
					// JSR
					const addr = pop(work, 'active', bs)
					if (rst.length + 2 > STACK_SIZE) fault('return stack overflow')
					rst.push((pc >> 8) & 0xff, pc & 0xff)
					jump(addr, bs)
					break
				}
				case 0x0f: {
					// STH: to the other stack, per the mode widths
					const a = pop(work, 'active', bs)
					if (other.length + (bs ? 2 : 1) > STACK_SIZE) fault('stack overflow')
					if (bs) other.push((a >> 8) & 0xff, a & 0xff)
					else other.push(a & 0xff)
					break
				}
				case 0x10: {
					// LDZ: address always a zero-page byte; LDZ2 reads the
					// addr/addr+1 pair big-endian
					const addr = pop(work, 'active', 0)
					if (bs) {
						push((ram[addr & 0xff] << 8) | ram[(addr + 1) & 0xff], true, active)
					} else {
						push(ram[addr & 0xff], false, active)
					}
					break
				}
				case 0x11: {
					// STZ: value per mode, address always a zero-page byte;
					// STZ2 stores the short big-endian across addr, addr+1
					const addr = pop(work, 'active', 0)
					const value = pop(work, 'active', bs)
					if (bs) {
						ram[addr & 0xff] = (value >> 8) & 0xff
						ram[(addr + 1) & 0xff] = value & 0xff
					} else {
						ram[addr & 0xff] = value & 0xff
					}
					break
				}
				case 0x12: {
					// LDR: address a signed relative byte; LDR2 reads the
					// pair big-endian
					const rel = pop(work, 'active', 0)
					const target = (pc + ((rel << 24) >> 24)) & 0xffff
					if (bs) {
						push((ram[target] << 8) | ram[(target + 1) & 0xffff], true, active)
					} else {
						push(ram[target], false, active)
					}
					break
				}
				case 0x13: {
					// STR: value per mode, address a signed relative byte;
					// STR2 stores the short big-endian across two bytes
					const rel = pop(work, 'active', 0)
					const value = pop(work, 'active', bs)
					const target = (pc + ((rel << 24) >> 24)) & 0xffff
					if (bs) {
						ram[target] = (value >> 8) & 0xff
						ram[(target + 1) & 0xffff] = value & 0xff
					} else {
						ram[target] = value & 0xff
					}
					break
				}
				case 0x14: {
					// LDA: the address is always a short; the read is one byte
					// in byte mode, a short in short mode
					const addr = pop(work, 'active', 2)
					push(bs ? read16at(addr) : ram[addr & 0xffff], bs, active)
					break
				}
				case 0x15: {
					// STA: value per mode, address always a short; STA2
					// stores big-endian, byte STA writes the single byte
					const addr = pop(work, 'active', 2)
					const value = pop(work, 'active', bs)
					if (bs) {
						ram[addr & 0xffff] = (value >> 8) & 0xff
						ram[(addr + 1) & 0xffff] = value & 0xff
					} else {
						ram[addr & 0xffff] = value & 0xff
					}
					break
				}
				case 0x16: {
					// DEI: the first port read is the high byte
					const port = pop(work, 'active', 0)
					const hi = dei(port & 0xff)
					const value = bs ? (hi << 8) | dei((port + 1) & 0xff) : hi & 0xff
					push(value, bs, active)
					break
				}
				case 0x17: {
					// DEO: the port rides the top, the value below — one hook
					// call per instruction; DEO2 hands the handler the full
					// short. The device-page shadow mirrors the reference
					// core: the written bytes land in dev (a DEO2's high byte
					// on the port, its low on port+1) before the hook, so
					// device reads fall back to the last written value
					const port = pop(work, 'active', 0)
					const value = pop(work, 'active', bs)
					const at = port & 0xff
					if (bs) {
						dev[at] = (value >> 8) & 0xff
						dev[(at + 1) & 0xff] = value & 0xff
					} else {
						dev[at] = value & 0xff
					}
					deo(at, bs ? value & 0xffff : value & 0xff, bs)
					break
				}
				case 0x18: {
					// ADD
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push((a + b) & mask, bs, active)
					break
				}
				case 0x19: {
					// SUB
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push((a - b) & mask, bs, active)
					break
				}
				case 0x1a: {
					// MUL
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push((a * b) & mask, bs, active)
					break
				}
				case 0x1b: {
					// DIV: dividing by zero yields 0, never a fault (the
					// reference behavior); trunc toward zero
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push((b === 0 ? 0 : Math.trunc(a / b)) & mask, bs, active)
					break
				}
				case 0x1c: {
					// AND
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push(a & b, bs, active)
					break
				}
				case 0x1d: {
					// ORA
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push(a | b, bs, active)
					break
				}
				case 0x1e: {
					// EOR
					const b = pop(work, 'active', bs)
					const a = pop(work, 'active', bs)
					push(a ^ b, bs, active)
					break
				}
				case 0x1f: {
					// SFT: the shift byte is on top — right by the low nibble
					// first, then left by the high (the reference order)
					const shift = pop(work, 'active', 0)
					const value = pop(work, 'active', bs)
					push(((value >>> (shift & 0x0f)) << (shift >> 4)) & mask, bs, active)
					break
				}
			}
		}
		} finally {
			pc = savedPc
		}
	}

	return {
		/** Boot: run from 0x0100 until BRK. */
		run: () => runFrom(0x0100),
		/** Re-enter the CPU from a device vector until BRK. */
		evalVector: runFrom,
		/** The live device page — the harness reads the Console vector
		 * and writes the delivered input bytes here. */
		dev,
		/** The live RAM — the File-device implementation transfers buffers
		 * and path strings through it. */
		ram,
		/** The current program counter — the debug/onStep hooks resolve
		 * fault sites and differential traces against the symbol map. */
		get pc() {
			return pc
		},
		get wst() {
			return [...wst]
		},
		get rst() {
			return [...rst]
		},
	}
}
