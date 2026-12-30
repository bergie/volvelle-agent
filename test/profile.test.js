// Conformance for mechanical profile selection (SPEC.md §3 PR1): every
// mapped combination maps to exactly one profile; an unmapped combination
// has no default.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { selectProfile } from '../lib/profile.js'

test('review scopes map to R-own and R-inbound', () => {
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'device', scope: 'notes' }), 'R-own')
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'watermark', scope: 'annotations' }), 'R-own')
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'device', scope: 'feed' }), 'R-inbound')
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'device', scope: 'read-later' }), 'R-inbound')
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'device', scope: 'shared' }), 'R-inbound')
})

test('chain runs take R-chain from the trigger, never the scope', () => {
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'chain', scope: 'notes' }), 'R-chain')
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'chain', scope: 'feed' }), 'R-chain')
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'chain', scope: undefined }), 'R-chain')
})

test('ask scopes map to A-ask and A-comms', () => {
	assert.equal(selectProfile({ schema: 'agent/ask', trigger: 'device', scope: undefined }), 'A-ask')
	assert.equal(selectProfile({ schema: 'agent/ask', trigger: 'device', scope: 'notes' }), 'A-ask')
	assert.equal(selectProfile({ schema: 'agent/ask', trigger: 'device', scope: 'annotations' }), 'A-ask')
	assert.equal(selectProfile({ schema: 'agent/ask', trigger: 'device', scope: 'mail' }), 'A-comms')
	assert.equal(selectProfile({ schema: 'agent/ask', trigger: 'device', scope: 'chat' }), 'A-comms')
	assert.equal(selectProfile({ schema: 'agent/ask', trigger: 'device', scope: 'contacts' }), 'A-comms')
	assert.equal(selectProfile({ schema: 'agent/ask', trigger: 'device', scope: 'cal' }), 'A-comms')
	assert.equal(selectProfile({ schema: 'agent/ask', trigger: 'device', scope: 'tasks' }), 'A-comms')
})

test('today jobs map to T-today on the scheduler trigger only (AD22)', () => {
	assert.equal(selectProfile({ schema: 'agent/today', trigger: 'scheduler' }), 'T-today')
	assert.equal(selectProfile({ schema: 'agent/today', trigger: 'device' }), null)
	assert.equal(selectProfile({ schema: 'agent/today', trigger: 'chain' }), null)
})

// the former briefing family folded into agent/today (AD22) — a stale
// briefing job tombstones as an unknown family, never a fallback profile
test('the folded briefing family has no profile (AD8: three families)', () => {
	assert.equal(selectProfile({ schema: 'agent/briefing', trigger: 'scheduler' }), null)
})

test('an unmapped combination has no default profile (PR1)', () => {
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'device', scope: 'mail' }), null)
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'device', scope: 'books' }), null)
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'device', scope: 'sys/annotations' }), null)
	assert.equal(selectProfile({ schema: 'agent/ask', trigger: 'device', scope: 'feed' }), null)
	assert.equal(selectProfile({ schema: 'agent/review', trigger: 'watermark', scope: 'mail' }), null)
	assert.equal(selectProfile({ schema: 'agent/other', trigger: 'device', scope: 'notes' }), null)
})
