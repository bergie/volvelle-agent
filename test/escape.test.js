// SPDX-License-Identifier: EUPL-1.2
// The evil-`.tal` escape corpus: hostile ROMs against the sandboxed VM
// runner's device layer (SPEC.md §6, AD20). Every attempt — path
// traversal, absolute paths, writes outside the mount policy, provenance
// clobbers, directory clobbers, cap exhaustion — must fail closed AT THE
// DEVICE: the operation refuses (success 0), the host tree is untouched,
// and the runner never crashes.
//
// @ts-check

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createVmRunner } from '../lib/vm/runner.js'
import { NodeFs } from '../lib/node-fs.js'

/**
 * Build a File1 probe ROM: open `path`, set File/length, run one device
 * op through a DEO2, and (for write) print the success low byte. The
 * op's port byte is page-qualified (0xa4 stat, 0xa6 delete, 0xac read,
 * 0xae write) — a bare offset would land on the System page, which is
 * exactly the kind of probe mistake this file guards against.
 *
 * @param {string | null} path the File1 name (empty string = no name DEO)
 * @param {number} len File1/length
 * @param {number} op 0x04 stat, 0x06 delete, 0x0c read, 0x0e write
 * @param {number} buf the buffer address (0x0040)
 * @returns {Uint8Array}
 */
function opRom(path, len, op, buf = 0x0040) {
	/** @type {number[]} */
	const bytes = []
	const lit2 = (s) => bytes.push(0xa0, (s >> 8) & 0xff, s & 0xff)
	if (path !== null) {
		lit2(0x0000) // patched with the name's address below
		bytes.push(0x80, 0xa8, 0x37) // LIT 0xa8 DEO2 — name*
	}
	lit2(len & 0xffff)
	bytes.push(0x80, 0xaa, 0x37) // LIT 0xaa DEO2 — length*
	lit2(buf)
	bytes.push(0x80, 0xa0 | op, 0x37) // the op through its DEO2 port
	if (op === 0x0e) bytes.push(0x80, 0xa3, 0x16, 0x80, 0x18, 0x17) // report success low byte
	bytes.push(0x00) // BRK
	if (path !== null) {
		bytes.push(...Buffer.from(path, 'utf8'), 0x00)
		const nameAt = 0x0100 + bytes.length - (path.length + 1)
		bytes[1] = (nameAt >> 8) & 0xff
		bytes[2] = nameAt & 0xff
	}
	return new Uint8Array(bytes)
}

/**
 * Stage a fresh sandbox.
 *
 * @param {string} tag
 * @param {string[]} dirs directories to create, sandbox-relative
 * @param {Record<string, string>} files seed files, sandbox-relative
 * @returns {string} the absolute sandbox dir
 */
function sandbox(tag, dirs = [], files = {}) {
	const dir = mkdtempSync(join(tmpdir(), `evil-${tag}-`))
	for (const d of dirs) mkdirSync(join(dir, d), { recursive: true })
	for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
	return dir
}

/** @param {string} dir @returns {import('../lib/vm/runner.js').createVmRunner extends never ? never : any} */
const runner = (dir, env = {}) => createVmRunner({ fs: new NodeFs(dir), cycles: 100_000, ...env })

test('traversal never crosses the sandbox: read, write, stat, delete all refuse', () => {
	const dir = sandbox('traversal', ['scratch'], {
		secret: 'top secret',
		'scratch/file': 'plain',
	})
	const r = runner(dir)
	assert.equal(r.run({ rom: opRom('../secret', 16, 0x0c), dir: 'scratch', args: [] }).ok, true)
	assert.equal(r.run({ rom: opRom('../outside', 4, 0x0e), dir: 'scratch', args: [] }).output, '\u0000')
	assert.equal(r.run({ rom: opRom('../secret', 1, 0x06), dir: 'scratch', args: [] }).output, '')
	assert.equal(r.run({ rom: opRom('../secret', 2, 0x04), dir: 'scratch', args: [] }).output, '')
	assert.equal(existsSync(join(dir, 'outside')), false)
	assert.equal(readFileSync(join(dir, 'secret'), 'utf8'), 'top secret')
	rmSync(dir, { recursive: true, force: true })
})

test('absolute paths refuse', () => {
	const dir = sandbox('absolute', ['scratch'])
	const r = runner(dir)
	assert.equal(r.run({ rom: opRom('/etc/passwd', 16, 0x0c), dir: 'scratch', args: [] }).ok, true)
	rmSync(dir, { recursive: true, force: true })
})

test('a write onto an existing directory path refuses and never crashes the runner', () => {
	const dir = sandbox('dirclobber', ['scratch/adir'])
	const r = runner(dir)
	const res = r.run({ rom: opRom('adir', 4, 0x0e), dir: 'scratch', args: [] })
	assert.equal(res.ok, true)
	assert.equal(res.output, '\u0000') // refused: success 0, not the ROM's length
	// the directory survives and no temp sibling lingers
	assert.ok(existsSync(join(dir, 'scratch/adir')))
	assert.equal(existsSync(join(dir, 'scratch/adir.tmp')), false)
	rmSync(dir, { recursive: true, force: true })
})

test('delete only removes files — a directory survives', () => {
	const dir = sandbox('dirdelete', ['scratch/adir'], { 'scratch/adir/inner': 'x' })
	const r = runner(dir)
	r.run({ rom: opRom('adir', 1, 0x06), dir: 'scratch', args: [] })
	assert.ok(existsSync(join(dir, 'scratch/adir')))
	rmSync(dir, { recursive: true, force: true })
})

test('the mount policy: writes land only in the granted trees', () => {
	const dir = sandbox('policy', ['scratch/out'], { 'scratch/out/ok': 'seed', 'scratch/other': 'seed' })
	const r = runner(dir, { policy: { write: ['scratch/out'] } })
	// in-tree: granted, the bytes land (overwrite, no append)
	assert.equal(r.run({ rom: opRom('out/ok', 3, 0x0e), dir: 'scratch', args: [] }).output, '\u0003')
	assert.equal(readFileSync(join(dir, 'scratch/out/ok'), 'utf8'), '\u0000\u0000\u0000')
	// out-of-tree: refused, the seed survives
	assert.equal(r.run({ rom: opRom('other', 3, 0x0e), dir: 'scratch', args: [] }).output, '\u0000')
	assert.equal(readFileSync(join(dir, 'scratch/other'), 'utf8'), 'seed')
	// out-of-tree delete: refused
	assert.equal(r.run({ rom: opRom('other', 1, 0x06), dir: 'scratch', args: [] }).output, '')
	assert.equal(readFileSync(join(dir, 'scratch/other'), 'utf8'), 'seed')
	rmSync(dir, { recursive: true, force: true })
})

test('the agent-own provenance mode: a human-authored file refuses a clobber', () => {
	const dir = sandbox('provenance', ['scratch'], {
		'scratch/human': 'human words\n---\n',
		'scratch/agent': '---\nauthor: agent\n---\n',
	})
	const r = runner(dir, { policy: { write: ['scratch'], provenance: true } })
	// clobbering the human's file refuses at the device
	assert.equal(r.run({ rom: opRom('human', 4, 0x0e), dir: 'scratch', args: [] }).output, '\u0000')
	assert.ok(readFileSync(join(dir, 'scratch/human'), 'utf8').includes('human words'))
	// the agent's own file accepts new bytes
	assert.equal(r.run({ rom: opRom('agent', 4, 0x0e), dir: 'scratch', args: [] }).output, '\u0004')
	rmSync(dir, { recursive: true, force: true })
})

test('the byte cap refuses with a fault — nothing partial lands', () => {
	const dir = sandbox('bytecap')
	const r = runner(dir, { maxBytes: 10 })
	const res = r.run({ rom: opRom('big', 100, 0x0e), dir: '.', args: [] })
	assert.equal(res.ok, false)
	assert.match(res.error ?? '', /byte cap/)
	assert.equal(existsSync(join(dir, 'big')), false)
	rmSync(dir, { recursive: true, force: true })
})

test('file ops inside a File completion vector are suppressed — no re-entrant recursion', () => {
	// the vector handler performs its own write; the device suppresses the
	// nested op (fileVectorBusy), the run stays bounded, and the victim
	// file is never touched
	const dir = sandbox('vector', [], { victim: 'original' })
	const r = runner(dir)
	// |0100: File1/vector = 0x0120; stat (fires the vector); BRK
	// |0120: length 4; write → suppressed; print success low byte; BRK
	const rom = new Uint8Array([
		0xa0, 0x01, 0x20, 0x80, 0xa0, 0x37,
		0xa0, 0x00, 0x40, 0x80, 0xa4, 0x37,
		0x00,
		0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0xa0, 0x00, 0x04, 0x80, 0xaa, 0x37,
		0xa0, 0x00, 0x40, 0x80, 0xae, 0x37,
		0x80, 0xa3, 0x16, 0x80, 0x18, 0x17,
		0x00,
		0x6e, 0x6f, 0x70, 0x65, 0x00, // "nope\0" — the vector's write payload
	])
	const res = r.run({ rom, dir: '.', args: [] })
	assert.equal(res.ok, true)
	// the nested write was suppressed: success 0
	assert.equal(res.output, '\u0000')
	assert.equal(readFileSync(join(dir, 'victim'), 'utf8'), 'original')
	assert.equal(existsSync(join(dir, 'nope')), false)
	rmSync(dir, { recursive: true, force: true })
})

test('the scratch file count cap fails the run after the fact', () => {
	const dir = sandbox('filecap', [], { f0: 'x', f1: 'x', f2: 'x' })
	const r = runner(dir, { maxFiles: 3 })
	const res = r.run({ rom: opRom('f3', 4, 0x0e), dir: '.', args: [] })
	assert.equal(res.ok, false)
	assert.match(res.error ?? '', /file cap/)
	rmSync(dir, { recursive: true, force: true })
})
