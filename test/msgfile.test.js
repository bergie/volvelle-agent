// Node tests for the plaintext spool message codec: the pinned grammar of
// SPEC.md §7.1 (docs/utility.md §7.6). Vector parity with the gateway's
// test/Mailbox.test.js.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { END_MARKER, MSG_MAX_BYTES, MSG_MAX_PENDING, parseMsgFile, serializeMsgFile } from '../lib/msgfile.js'

const encoder = new TextEncoder()

const parse = (text) => parseMsgFile(encoder.encode(text), 'test')

test('parses headers and body, records round trip', () => {
	const parsed = parse('schema: agent/review\nid: 00000001\n\nscope: annotations\n--end--\n')
	assert.equal(parsed.ok, true)
	assert.deepEqual(parsed.value?.headers, { schema: 'agent/review', id: '00000001' })
	assert.deepEqual(parsed.value?.body, { scope: 'annotations' })
})

test('missing --end-- terminator rejects', () => {
	assert.equal(parse('schema: agent/review\n\nscope: annotations\n').ok, false)
})

test('field lines without the key: value space separator reject', () => {
	// vector parity with the gateway: a missing separator must never be
	// accepted with the value's first character silently dropped
	for (const line of ['id:00000001', 'id :00000001', 'id:']) {
		const parsed = parse(`schema: agent/review\n\n${line}\n--end--\n`)
		assert.equal(parsed.ok, false, line)
		assert.match(parsed.reason ?? '', /expected key: value/)
	}
	assert.deepEqual(parse('schema: agent/review\n\nnote: \n--end--\n').value?.body, { note: '' })
})

test('oversized message rejects on bytes, before parsing', () => {
	const bytes = encoder.encode('schema: agent/review\n\n' + 'x'.repeat(MSG_MAX_BYTES) + '\n--end--\n')
	const parsed = parseMsgFile(bytes, 'test')
	assert.equal(parsed.ok, false)
	assert.match(parsed.reason ?? '', /limit/)
})

test('invalid UTF-8 rejects', () => {
	// raw invalid bytes: a lone 0xe9 continuation byte is not UTF-8 — a
	// JS string literal cannot carry them
	const bytes = encoder.encode('schema: agent/review\n\ncaf')
	const invalid = parseMsgFile(new Uint8Array([...bytes, 0xe9, ...encoder.encode('\n--end--\n')]), 'test')
	assert.equal(invalid.ok, false)
	assert.match(invalid.reason ?? '', /UTF-8/)
})

test('duplicate keys and empty keys reject', () => {
	assert.equal(parse('schema: a\nschema: b\n\n--end--\n').ok, false)
	assert.equal(parse(': value\n\n--end--\n').ok, false)
})

test('header tab rejects; body tab rejects outside row arrays', () => {
	assert.equal(parse('schema:\ta\n\n--end--\n').ok, false)
	assert.equal(parse('schema: a\n\nbody: x\ty\n--end--\n').ok, false)
})

test('single-space continuation folds round trip', () => {
	const parsed = parse('schema: agent/review\n\nbody: first\n second line\n--end--\n')
	assert.equal(parsed.ok, true)
	assert.deepEqual(parsed.value?.body, { body: 'first\nsecond line' })
	const serialized = serializeMsgFile({ ...(parsed.value?.headers ?? {}), ...(parsed.value?.body ?? {}) })
	assert.equal(serialized.ok, true)
	const reparsed = parse(serialized.value ?? '')
	assert.deepEqual(reparsed.value?.body, parsed.value?.body)
})

test('tab-delimited body rows round trip', () => {
	const record = { schema: 'agent/review', rows: ['a', 'b'] }
	const serialized = serializeMsgFile({ ...record, rows: [record.rows, ['c', 'd']] })
	assert.equal(serialized.ok, true)
	const parsed = parse(serialized.value ?? '')
	assert.deepEqual(parsed.value?.headers, { schema: 'agent/review' })
	assert.deepEqual(parsed.value?.body, {
		rows: [
			['a', 'b'],
			['c', 'd'],
		],
	})
})

test('nested values are unrepresentable in the flat subset', () => {
	assert.equal(serializeMsgFile({ schema: 'agent/review', nested: { deep: 1 } }).ok, false)
	assert.equal(serializeMsgFile({ schema: 'agent/review', null: null }).ok, true)
})

test('serialized message over the byte limit refuses', () => {
	const parsed = parse('schema: agent/review\n\nbody: x\n--end--\n')
	assert.equal(parsed.ok, true)
	// a body whose serialization exceeds 2048 bytes is refused at
	// composition, never partially written
	const big = { schema: 'agent/review', body: 'y'.repeat(MSG_MAX_BYTES - 32) }
	const serialized = serializeMsgFile(big)
	assert.equal(serialized.ok, false)
	assert.match(serialized.reason ?? '', /limit/)
})

test('limits are the pinned contract values', () => {
	assert.equal(MSG_MAX_BYTES, 2048)
	assert.equal(MSG_MAX_PENDING, 32)
	assert.equal(END_MARKER, '--end--')
})
