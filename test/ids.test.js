// Conformance for deterministic submission ids (SPEC.md §6): replay-stable
// by construction, hour-scoped for scheduled runs, byte-identical for
// redelivered jobs.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fingerprint, submissionId } from '../lib/ids.js'

const bytes = new TextEncoder().encode('schema: agent/review\n\nscope: annotations\n--end--\n')

test('fingerprint is a truncated SHA-256 of the raw spool bytes', () => {
	assert.match(fingerprint(bytes), /^[0-9a-f]{32}$/)
	assert.equal(fingerprint(bytes), fingerprint(bytes.slice(0)))
})

test('scheduled reviews use the batch form, hour-scoped', () => {
	const id = submissionId({ schema: 'agent/review', bytes, now: new Date('2026-12-10T09:07:00Z') })
	assert.match(id, /^batch-20261210-09-[0-9a-f]{32}$/)
})

test('interactive queries use the ask form', () => {
	const id = submissionId({ schema: 'agent/ask', bytes })
	assert.match(id, /^ask-[0-9a-f]{32}$/)
})

test('the same hour yields the same id; the next hour rolls it (§9)', () => {
	const nine = submissionId({ schema: 'agent/review', bytes, now: new Date('2026-12-10T09:59:00Z') })
	assert.equal(nine, submissionId({ schema: 'agent/review', bytes, now: new Date('2026-12-10T09:01:00Z') }))
	const ten = submissionId({ schema: 'agent/review', bytes, now: new Date('2026-12-10T10:00:00Z') })
	assert.notEqual(nine, ten)
})

test('different bytes yield different ids', () => {
	const other = submissionId({ schema: 'agent/review', bytes: new TextEncoder().encode('schema: agent/review\n\nscope: feed\n--end--\n') })
	assert.notEqual(submissionId({ schema: 'agent/review', bytes }), other)
})
