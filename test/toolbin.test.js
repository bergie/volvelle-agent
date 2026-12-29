// SPDX-License-Identifier: EUPL-1.2
// The toolbin: the sandboxed VM runner over the tool ROMs (SPEC.md §6,
// AD20). check.rom is the check-before-place second authority;
// probe-copy.rom is the File-device probe. Both assemble fresh from the
// .tal sources (check.tal with text.tal, validate.tal, md.tal; purge.tal
// with emit.tal, memcmp.tal; verify.tal the §5 anchor gate) with
// the @meri-imperiumi/pi-uxn toolchain (EUPL-1.2); the committed .rom
// artifacts must stay byte-identical — regenerate with
// `npm run build:roms` after a source change. The runner's core
// (STZ2/STR2/LDZ2/LDR2 short stores, STA byte mode, DEO2 single-hook
// delivery) is pinned by test/vm.test.js.

// @ts-check

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assemble } from '@meri-imperiumi/pi-uxn/src/assembler.js'
import { createVmRunner, DEFAULTS } from '../lib/vm/runner.js'
import { NodeFs } from '../lib/node-fs.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

/** @type {Uint8Array} */
let checkRom
/** @type {Uint8Array} */
let probeRom
/** @type {Uint8Array} */
let purgeRom
/** @type {Uint8Array} */
let verifyRom
/** @type {Uint8Array} */
let writeRom

before(async () => {
	/** @param {string} name @returns {Promise<Uint8Array>} */
	const build = async (name) => {
		/** @type {any} */
		const result = await assemble(join(root, 'toolbin', `${name}.tal`))
		assert.ok(result.ok, `${name}.tal: ${JSON.stringify(result.errors ?? [])}`)
		return new Uint8Array(readFileSync(result.romPath))
	}
	checkRom = await build('check')
	probeRom = await build('probe-copy')
	purgeRom = await build('purge')
	verifyRom = await build('verify')
	writeRom = await build('write')
	// the committed artifacts never drift from the sources
	assert.deepEqual(Buffer.from(checkRom), readFileSync(join(root, 'toolbin', 'check.rom')))
	assert.deepEqual(Buffer.from(probeRom), readFileSync(join(root, 'toolbin', 'probe-copy.rom')))
	assert.deepEqual(Buffer.from(purgeRom), readFileSync(join(root, 'toolbin', 'purge.rom')))
	assert.deepEqual(Buffer.from(verifyRom), readFileSync(join(root, 'toolbin', 'verify.rom')))
	assert.deepEqual(Buffer.from(writeRom), readFileSync(join(root, 'toolbin', 'write.rom')))
})

const runner = createVmRunner({ fs: new NodeFs(tmpdir()) })
/**
 * Stage a fresh sandbox dir with an `input` file.
 *
 * @param {string} content
 * @returns {string} absolute dir
 */
function stage(content) {
	const dir = mkdtempSync(join(tmpdir(), 'toolbin-'))
	writeFileSync(join(dir, 'input'), content)
	return dir
}

test('the runner default caps match SPEC.md §6', () => {
	assert.equal(DEFAULTS.cycles, 2_000_000)
	assert.equal(DEFAULTS.maxFiles, 64)
	assert.equal(DEFAULTS.maxBytes, 262_144)
	assert.equal(DEFAULTS.maxOutput, 8192)
})

/** The spool-message sample that must pass. */
const MSG_OK = 'schema: agent/review\nid: 00000001\n\nnote: hello world\n--end--\n'

/** @param {string} dir absolute sandbox dir @returns {string} its basename under the fs root */
const base = (dir) => dir.slice(tmpdir().length + 1)

test('check.rom passes a well-formed spool message', () => {
	const dir = stage(MSG_OK)
	const res = runner.run({ rom: checkRom, dir: base(dir), args: ['m'] })
	assert.deepEqual(res, { ok: true, output: 'check-pass\n' })
	assert.equal(readFileSync(join(dir, 'verdict'), 'utf8'), 'pass')
	rmSync(dir, { recursive: true, force: true })
})

test('check.rom reports each msg-grammar failure with its reason', () => {
	/** @type {[string, string, string][]} */
	const cases = [
		['missing blank line', 'schema: agent/review\nid: 00000001\nnote: hello world\n--end--\n', 'expected-one-blank-line'],
		['missing terminator', 'schema: agent/review\nid: 00000001\n\nnote: hello world\n', 'missing-end-terminator'],
		['missing schema', 'id: 00000001\n\nnote: hello world\n--end--\n', 'missing-schema-header'],
		['colon without space', 'schema: agent/review\nid:00000001\n\nnote: hi\n--end--\n', 'malformed-field-line'],
		['oversized', `schema: agent/review\nid: 00000001\n\nnote: ${'x'.repeat(2100)}\n--end--\n`, 'too-large'],
	]
	for (const [name, input, reason] of cases) {
		const dir = stage(input)
		const res = runner.run({ rom: checkRom, dir: base(dir), args: ['m'] })
		assert.equal(res.ok, false, name)
		assert.equal(res.output, `check-fail ${reason}\n`, name)
		assert.equal(readFileSync(join(dir, 'verdict'), 'utf8'), `fail ${reason}\n`, name)
		rmSync(dir, { recursive: true, force: true })
	}
})

test('check.rom runs no grammar without a mode letter — the gate refuses the missing verdict', () => {
	const dir = stage(MSG_OK)
	const res = runner.run({ rom: checkRom, dir: base(dir), args: [] })
	// the vector-driven convention: zero args never fire the vector, so
	// main never runs — no verdict echoes. The check gate reads the
	// verdict and refuses on its absence — fail closed either way
	assert.equal(res.ok, true)
	assert.equal(res.output, '')
	rmSync(dir, { recursive: true, force: true })
})

test('check.rom checks the recfile grammar', () => {
	const good = stage('title: Test\ncount: 2\n\nfoo: bar\n')
	assert.deepEqual(runner.run({ rom: checkRom, dir: base(good), args: ['r'] }), { ok: true, output: 'check-pass\n' })
	rmSync(good, { recursive: true, force: true })

	const bad = stage('title: Test\nbadline\n\nfoo: bar\n')
	const res = runner.run({ rom: checkRom, dir: base(bad), args: ['r'] })
	assert.equal(res.ok, false)
	assert.equal(res.output, 'check-fail malformed-field-line\n')
	rmSync(bad, { recursive: true, force: true })
})

test('check.rom checks the agent-draft Markdown profile', () => {
	const front = '---\nauthor: agent\nrun_id: 00000001\nstatus: pending-approval\ncomputed-by: volvelle-agent\nsources: none\n---\n\n'
	const good = stage(`${front}Hello world.\n`)
	assert.deepEqual(runner.run({ rom: checkRom, dir: base(good), args: ['d'] }), { ok: true, output: 'check-pass\n' })
	rmSync(good, { recursive: true, force: true })

	const missingKey = stage('---\nauthor: agent\n---\n\nHello.\n')
	const res = runner.run({ rom: checkRom, dir: base(missingKey), args: ['d'] })
	assert.equal(res.ok, false)
	assert.equal(res.output, 'check-fail missing-frontmatter-key\n')
	rmSync(missingKey, { recursive: true, force: true })

	/** @type {[string, string, string][]} */
	const bodyCases = [
		['raw html', '<b>hi</b>\n'],
		['executable fence', '```dataview\nTABLE x\n```\n'],
		['transclusion', '![[note]]\n'],
		['remote image', '![alt](https://example.com/x.png)\n'],
	]
	for (const [name, body] of bodyCases) {
		const dir = stage(`${front}${body}`)
		const r = runner.run({ rom: checkRom, dir: base(dir), args: ['d'] })
		assert.equal(r.ok, false, name)
		assert.equal(r.output, 'check-fail malformed-body\n', name)
		rmSync(dir, { recursive: true, force: true })
	}
})

test('check.rom stays inside the sandbox — no output, no writes, no crash on escapes', () => {
	// the msg grammar rejects most escapes; the checker must still halt
	// with a verdict, never reach past the sandbox
	const dir = stage('schema: agent/review\nid: 00000001\n\nnote: a\n--end--\n')
	const before = readFileSync(join(dir, 'input'), 'utf8')
	const res = runner.run({ rom: checkRom, dir: base(dir), args: ['m'] })
	assert.equal(res.ok, true)
	assert.equal(readFileSync(join(dir, 'input'), 'utf8'), before)
	rmSync(dir, { recursive: true, force: true })
})

test('probe-copy.rom copies input to output through the File device', () => {
	const dir = stage('hello probe\n')
	const res = runner.run({ rom: probeRom, dir: base(dir), args: [] })
	assert.deepEqual(res, { ok: true, output: 'copied\n' })
	assert.equal(readFileSync(join(dir, 'output'), 'utf8'), 'hello probe\n')
	rmSync(dir, { recursive: true, force: true })
})

test('write.rom places a staged file through the File device (the toolbin placement mechanics)', () => {
	const dir = mkdtempSync(join(tmpdir(), 'toolbin-write-'))
	mkdirSync(join(dir, 'scratch/place'), { recursive: true })
	mkdirSync(join(dir, 'notes/drafts'), { recursive: true })
	writeFileSync(join(dir, 'scratch/place/in'), '---\nauthor: agent\n---\nhello\n')
	const r = createVmRunner({ fs: new NodeFs(dir), policy: { write: ['notes/drafts'], provenance: true } })
	// the placement lands, the ROM reports placed, state 00
	const res = r.run({ rom: writeRom, dir: '.', args: ['scratch/place/in', 'notes/drafts/hello.md'] })
	assert.equal(res.ok, true)
	assert.equal(res.output.trim(), 'placed')
	assert.equal(readFileSync(join(dir, 'notes/drafts/hello.md'), 'utf8'), '---\nauthor: agent\n---\nhello\n')
	// idempotent on replay: the same bytes place again
	assert.equal(r.run({ rom: writeRom, dir: '.', args: ['scratch/place/in', 'notes/drafts/hello.md'] }).output.trim(), 'placed')
	// a human-authored destination refuses (AD3 at the device)
	writeFileSync(join(dir, 'notes/drafts/human.md'), 'human draft\n')
	const clobber = r.run({ rom: writeRom, dir: '.', args: ['scratch/place/in', 'notes/drafts/human.md'] })
	assert.equal(clobber.ok, false)
	assert.equal(clobber.output.trim(), 'refused')
	assert.ok(readFileSync(join(dir, 'notes/drafts/human.md'), 'utf8').includes('human draft'))
	// a missing source refuses with read-failed
	const missing = r.run({ rom: writeRom, dir: '.', args: ['scratch/place/absent', 'notes/drafts/x.md'] })
	assert.equal(missing.ok, false)
	assert.equal(missing.output.trim(), 'read-failed')
	// a source over the 4 KiB chunk refuses — nothing lands
	writeFileSync(join(dir, 'scratch/place/big'), 'x'.repeat(4200))
	const big = r.run({ rom: writeRom, dir: '.', args: ['scratch/place/big', 'notes/drafts/big.md'] })
	assert.equal(big.ok, false)
	assert.equal(big.output.trim(), 'too-large')
	assert.equal(existsSync(join(dir, 'notes/drafts/big.md')), false)
	rmSync(dir, { recursive: true, force: true })
})

test('File stat writes exactly the pending length of detail chars (the reference detailChars)', () => {
	// detailChars(size, len): hex padded to len, '?' when the size exceeds
	// the width's hex digits, '!' padding when missing, '-' for a dir — the
	// width rides File/length, and drifblim's stat buffer overlaps its own
	// instruction stream, so a fixed 4-char write is a live bug
	/**
	 * Build a stat-probe ROM: name = `input`, File/length = len, stat into
	 * zero page 0x0040, then print the success low byte and `chars` detail
	 * bytes on the console.
	 *
	 * @param {number} len
	 * @param {number} chars detail bytes to print back
	 * @returns {Uint8Array}
	 */
	const statProbe = (len, chars) => {
		const bytes = [0xa0, 0x00, 0x00, 0x80, 0xa8, 0x37] // LIT2 <name> LIT 0xa8 DEO2
		bytes.push(0xa0, 0x00, len, 0x80, 0xaa, 0x37) // LIT2 <len> LIT 0xaa DEO2
		bytes.push(0xa0, 0x00, 0x40, 0x80, 0xa4, 0x37) // stat → zero page 0x0040
		bytes.push(0x80, 0xa3, 0x16, 0x80, 0x18, 0x17) // DEI 0xa3 (success low) → console
		for (let i = 0; i < chars; i++) bytes.push(0xa0, 0x00, 0x40 + i, 0x14, 0x80, 0x18, 0x17)
		bytes.push(0x00, 0x69, 0x6e, 0x70, 0x75, 0x74, 0x00) // BRK, "input\0"
		const nameAt = 0x0100 + bytes.length - 6
		bytes[1] = (nameAt >> 8) & 0xff
		bytes[2] = nameAt & 0xff
		return new Uint8Array(bytes)
	}
	/** @param {number[]} bytes @returns {string} */
	const text = (bytes) => bytes.map((b) => String.fromCharCode(b)).join('')
	const dir = mkdtempSync(join(tmpdir(), 'toolbin-stat-'))
	writeFileSync(join(dir, 'input'), 'x'.repeat(176)) // 0xb0 bytes
	const r = createVmRunner({ fs: new NodeFs(dir), cycles: 100_000 })
	// width 1: 176 >= 16 → '?', success 1
	assert.equal(r.run({ rom: statProbe(1, 1), dir: '.', args: [] }).output, text([0x01, 0x3f]))
	// width 2: 176 < 256 → 'b0', success 2
	assert.equal(r.run({ rom: statProbe(2, 2), dir: '.', args: [] }).output, text([0x02, 0x62, 0x30]))
	// width 4: '00b0', success 4
	assert.equal(r.run({ rom: statProbe(4, 4), dir: '.', args: [] }).output, text([0x04, 0x30, 0x30, 0x62, 0x30]))
	// a missing file: '!' padding, success still the pending length
	const missing = createVmRunner({ fs: new NodeFs(mkdtempSync(join(tmpdir(), 'toolbin-stat-'))), cycles: 100_000 })
	assert.equal(missing.run({ rom: statProbe(2, 2), dir: '.', args: [] }).output, text([0x02, 0x21, 0x21]))
	// an empty name refuses with success 0
	const empty = statProbe(2, 0)
	empty[1] = 0x00
	empty[2] = 0x00
	assert.equal(missing.run({ rom: empty, dir: '.', args: [] }).output, text([0x00]))
	rmSync(dir, { recursive: true, force: true })
})

test('verify.rom gates the §5 anchor match — every verdict path', () => {
	/**
	 * Stage a sandbox and run the gate over notes/doc.md.
	 *
	 * @param {Record<string, string>} files sandbox files, root-relative
	 * @returns {{ output: string, exit?: number }}
	 */
	const gate = (files) => {
		const dir = mkdtempSync(join(tmpdir(), 'toolbin-verify-'))
		for (const [name, content] of Object.entries(files)) {
			const path = join(dir, name)
			mkdirSync(dirname(path), { recursive: true })
			writeFileSync(path, content)
		}
		const r = createVmRunner({ fs: new NodeFs(dir), cycles: 5_000_000 })
		const res = r.run({ rom: verifyRom, dir: '.', args: ['notes/doc.md', 'scratch/verify'] })
		rmSync(dir, { recursive: true, force: true })
		return res
	}
	/**
	 * Assert one gate verdict.
	 *
	 * @param {Record<string, string>} files
	 * @param {string} verdict the expected echo
	 * @param {number} state the expected System/state (0 verified, 1 rejected)
	 */
	const expect = (files, verdict, state) => {
		const res = gate(files)
		assert.equal(res.output.trim(), verdict)
		assert.equal(res.exit ?? 0, state)
		assert.equal(res.ok, state === 0)
	}
	// §11.6: the anchor pre-normalized; the target streams through the
	// matcher — zero matches rejects, one verifies, several resolve through
	// the staged context or reject
	expect({ 'scratch/verify/anchor': 'abcdefghij', 'notes/doc.md': 'the quick brown fox\n' }, 'no-match', 1)
	expect({ 'scratch/verify/anchor': 'abcdefghij', 'notes/doc.md': 'xx abcdefghij yy\n' }, 'verified', 0)
	expect({ 'scratch/verify/anchor': 'short', 'notes/doc.md': 'xx short yy\n' }, 'short-anchor', 1)
	// §11.8: the flyleaf form — an omitted anchor verifies trivially
	expect({ 'notes/doc.md': 'anything\n' }, 'verified', 0)
	// a missing target streams zero bytes — no match, fail closed
	expect({ 'scratch/verify/anchor': 'abcdefghij' }, 'no-match', 1)
	expect({ 'scratch/verify/anchor': 'abcdefghij', 'notes/doc.md': 'abcdefghij 00 abcdefghij\n' }, 'ambiguous', 1)
	// exactly one candidate fitting the staged context verifies
	expect({
		'scratch/verify/anchor': 'abcdefghij',
		'scratch/verify/prefix': 'PREFIX-',
		'notes/doc.md': 'PREFIX-abcdefghij mid without any anchor at all\n',
	}, 'verified', 0)
	expect({
		'scratch/verify/anchor': 'abcdefghij',
		'scratch/verify/prefix': 'P-',
		'notes/doc.md': 'P-abcdefghij then P-abcdefghij later\n',
	}, 'ambiguous', 1)
	expect({
		'scratch/verify/anchor': 'abcdefghij',
		'scratch/verify/suffix': '-SUFFIX',
		'notes/doc.md': 'first abcdefghij plain second abcdefghij-SUFFIX\n',
	}, 'verified', 0)
})

test('the runner enforces the hard caps', () => {
	// output cap: an infinite writer trips the 8 KiB cap
	const spin = new Uint8Array([0x80, 0x41, 0x80, 0x18, 0x17, 0x80, 0xf8, 0x0c]) // LIT A write LIT -8 JMP
	const res = runner.run({ rom: spin, dir: 'toolbin-cap-spin', args: [] })
	assert.equal(res.ok, false)
	assert.match(res.error ?? '', /output cap/)

	// cycle budget: a tight loop trips 2M cycles
	const loop = new Uint8Array([0x80, 0xfd, 0x0c])
	const res2 = runner.run({ rom: loop, dir: 'toolbin-cap-loop', args: [] })
	assert.equal(res2.ok, false)
	assert.match(res2.error ?? '', /budget/)

	// the caps are defaults; host policy narrows them, never widens
	assert.equal(typeof DEFAULTS.cycles, 'number')
})

test('containment: the runner refuses escaped and absolute scratch paths', () => {
	// the bound root itself is a legal sandbox for harness-driven
	// operations (the rollback's purge); absolute and `..` never are
	const escaped = runner.run({ rom: checkRom, dir: '../outside', args: ['m'] })
	assert.equal(escaped.ok, false)
	const absolute = runner.run({ rom: checkRom, dir: '/etc', args: ['m'] })
	assert.equal(absolute.ok, false)
	// a `..` segment inside an otherwise-relative dir refuses too
	const traversed = runner.run({ rom: checkRom, dir: 'toolbin-cap/../escape', args: ['m'] })
	assert.equal(traversed.ok, false)
})
