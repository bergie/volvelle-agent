// Node tests for the uxn core (AD20): opcode semantics pinned by
// differential parity against the reference implementation — SFT's shift
// byte on top, DEO2's big-endian device writes, byte/short LDA, DIV by
// zero, the separate device page, keep mode, and fault reporting.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createUxn, UxnFault } from '../lib/vm/uxn.js'

/** The Console device's write port. */
const WRITE = 0x18

// --- the byte-level helpers -------------------------------------------------

/**
 * Hand-assemble a byte string (space-separated hex) into a program image.
 *
 * @param {string} hex bytes loaded at 0x0100
 * @returns {Uint8Array}
 */
function assembleBytes(hex) {
	const bytes = hex.replaceAll(' ', '')
	const rom = new Uint8Array(bytes.length / 2)
	for (let i = 0; i < bytes.length; i += 2) {
		rom[i / 2] = Number.parseInt(bytes.slice(i, i + 2), 16)
	}
	return rom
}

/**
 * Run a hand-assembled program and collect the Console write bytes.
 *
 * @param {string} hex
 * @param {{ deo?: (port: number, value: number, bs: boolean) => void, cycles?: number }} [options]
 */
function runProgramBytes(hex, options = {}) {
	const rom = assembleBytes(hex)
	const out = []
	const uxn = createUxn(rom, {
		...(options.cycles === undefined ? {} : { cycles: options.cycles }),
		deo: (port, value, bs) => {
			options.deo?.(port, value, bs)
			if (port === WRITE) out.push(bs ? (value >> 8) & 0xff : value & 0xff)
		},
	})
	uxn.run()
	return { out, wst: uxn.wst, rst: uxn.rst }
}

test('the SFT shift byte rides the top — right by the low nibble, then left', () => {
	// #05 #11 SFT: value 0x05, shift 0x11 → (5 >>> 1) << 1 = 4
	const { out } = runProgramBytes('8005 8011 1f 8018 17 00')
	assert.deepEqual(out, [0x04])
})

test('SFT2 shifts the short below the top byte', () => {
	// #0301 #12 SFT2: value 0x0301, shift 0x12 → (0x0301 >>> 2) << 1 = 0x0180;
	// the byte DEO then writes the low byte 0x80 to the port
	const { out } = runProgramBytes('a00301 8012 3f 8018 17 00')
	assert.deepEqual(out, [0x80])
})

test('DEO2 hands the handler one call with the full short — the big-endian split is the handler\'s business', () => {
	/** @type {string[]} */
	const calls = []
	// #0301 .Console/write DEO2 BRK — value 0x0301 as one DEO2 call
	runProgramBytes('a00301 8018 37 00', {
		deo: (port, value, bs) => calls.push(`0x${port.toString(16)}<-0x${value.toString(16)}${bs ? 's' : ''}`),
	})
	assert.deepEqual(calls, ['0x18<-0x301s'])
})

test('STZ2 stores the short big-endian across the zero-page pair', () => {
	// #0a35 #01 STZ2 BRK — then read both bytes back with LDZ/LDZ
	const { out } = runProgramBytes('a00a35 8001 31 8001 10 8018 17 8002 10 8018 17 00')
	assert.deepEqual(out, [0x0a, 0x35])
})

test('STR2 stores the short big-endian across the relative pair', () => {
	// #0b2c #0c STR2 BRK — STR2 at 0x0105, pc 0x0106, rel 0x0c: target
	// 0x0112; LDA2 reads the pair back and the write prints the low byte
	const { out } = runProgramBytes('a00b2c 800c 33 a00112 34 8018 17 00')
	assert.deepEqual(out, [0x2c])
})

test('byte-mode LDA reads one byte; short-mode LDA reads a short', () => {
	// ;self LDA — a byte read at 0x0103, the LDA opcode's own byte 0x14
	const { out } = runProgramBytes('a00103 14 8018 17 00')
	// ;self LDA2 — a short read of 0x3480, printed low byte first
	const { out: out2 } = runProgramBytes('a00103 34 8018 17 00')
	assert.deepEqual(out, [0x14])
	assert.deepEqual(out2, [0x80])
})

test('DIV by zero yields zero, never a fault', () => {
	// #0c #00 DIV #30 ADD .Console/write DEO BRK — 0 + 0x30 = 0x30
	const { out } = runProgramBytes('800c 8000 1b 8030 18 8018 17 00')
	assert.deepEqual(out, [0x30])
})

test('the device page is its own address space — DEO never stomps the program image', () => {
	// #ff .Console/write DEO ;stomped LDA #30 ADD .Console/write DEO BRK —
	// a buggy core mirrors the DEO into ram[0x0118]; the read-back would
	// then print 0x2f instead of the zero-filled 0x30
	const { out } = runProgramBytes('80ff 8018 17 a00118 b4 8030 18 8018 17 00')
	assert.deepEqual(out, [0xff, 0x30])
})

test('keep mode leaves the operands in place', () => {
	// #01 #02 ADDk — 0x01 + 0x02 with both kept, result on top; the three
	// writes print the stack top three times: the sum, then both kept
	// operands (the BRK restore wipes the stacks, so the proof rides the
	// console)
	const { out } = runProgramBytes('8001 8002 98 8018 17 8018 17 8018 17 00')
	assert.deepEqual(out, [0x03, 0x02, 0x01])
})

test('return-mode ops run on the return stack (STH/STHr roundtrip)', () => {
	// #42 STH STHr .Console/write DEO BRK
	const { out } = runProgramBytes('8042 0f 4f 8018 17 00')
	assert.deepEqual(out, [0x42])
})

test('an underflow faults with the pc and opcode at fault and both stacks', () => {
	// #01 ADD — one operand short; the ADD opcode sits at 0x0102; the
	// first operand was already consumed when the second pop faulted
	try {
		runProgramBytes('8001 18 00')
		assert.fail('expected a fault')
	} catch (e) {
		assert.ok(e instanceof UxnFault)
		assert.match(e.message, /underflow/)
		assert.equal(e.pc, 0x0102)
		assert.equal(e.opcode, 0x18)
		assert.deepEqual(e.wst, [])
	}
})

test('the cycle budget bounds a runaway loop', () => {
	// LIT -3 JMP — jumps back onto the LIT itself
	assert.throws(() => runProgramBytes('80fd 0c', { cycles: 16 }), /budget/)
})
