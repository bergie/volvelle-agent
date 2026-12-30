// Node tests for the durable host-internal state store: checkpoints,
// watermarks, and submission dedup (SPEC.md §3, §6, INV-6).
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MemoryFs } from '../lib/fs-port.js'
import { createState } from '../lib/state.js'

test('a fresh store reads empty watermarks and no seen fingerprints', () => {
	const state = createState(new MemoryFs())
	assert.equal(state.watermark('agent/review/annotations'), 0)
	assert.equal(state.seen('0a1b'), false)
})

test('checkpoints round trip', () => {
	const state = createState(new MemoryFs())
	const data = { fingerprint: '0a1b2c3d', phase: 1, workOrder: { runId: 'batch-1' } }
	state.checkpoint('batch-1', data)
	assert.deepEqual(state.readCheckpoint('batch-1'), data)
})

test('resume finds the crashed run by fingerprint (§7.3)', () => {
	const state = createState(new MemoryFs())
	state.checkpoint('batch-20261210-09-0a1b2c3d', { fingerprint: '0a1b2c3d', phase: 1 })
	const resumed = state.readCheckpointByFingerprint('0a1b2c3d')
	assert.equal(resumed?.runId, 'batch-20261210-09-0a1b2c3d')
	assert.equal(resumed?.data.phase, 1)
})

test('watermarks round trip: ISO in, epoch seconds out (§6)', () => {
	const state = createState(new MemoryFs())
	state.advanceWatermark('agent/review/annotations', [{ mtimeMs: Date.parse('2026-12-10T09:04:00Z') }])
	assert.equal(state.watermark('agent/review/annotations'), Math.floor(Date.parse('2026-12-10T09:04:00Z') / 1000))
})

test('an empty collection never advances the watermark (§7.3)', () => {
	const state = createState(new MemoryFs())
	state.advanceWatermark('agent/review/annotations', [])
	assert.equal(state.watermark('agent/review/annotations'), 0)
})

test('the watermark advances only to the newest item', () => {
	const state = createState(new MemoryFs())
	const old = Date.parse('2026-12-09T09:00:00Z')
	const newer = Date.parse('2026-12-10T09:00:00Z')
	state.advanceWatermark('agent/review/annotations', [{ mtimeMs: old }, { mtimeMs: newer }])
	assert.equal(state.watermark('agent/review/annotations'), Math.floor(newer / 1000))
})

test('submission dedup keys on the fingerprint (§6)', () => {
	const state = createState(new MemoryFs())
	state.markSeen('0a1b2c3d')
	assert.equal(state.seen('0a1b2c3d'), true)
	assert.equal(state.seen('deadbeef'), false)
})

test('the whole store is one plain-text JSON file', () => {
	const fs = new MemoryFs()
	const state = createState(fs)
	state.markSeen('0a1b2c3d')
	const text = new TextDecoder().decode(fs.read('state.json'))
	const parsed = JSON.parse(text)
	assert.deepEqual(parsed.seen, { '0a1b2c3d': true })
	assert.deepEqual(parsed.watermarks, {})
})

test('the ask rate window refills after the rolling hour (§7.1, PR3)', () => {
	const state = createState(new MemoryFs())
	for (let i = 0; i < 10; i++) {
		assert.equal(state.askAllowed('mesh-node', 1_000_000 + i), true, `token ${i + 1} within the cap`)
	}
	assert.equal(state.askAllowed('mesh-node', 1_050_000), false, 'the exhausted window refuses')
	assert.equal(state.askAllowed('other-node', 1_050_000), true, 'another origin is untouched')
	assert.equal(state.askAllowed('mesh-node', 1_000_000 + 3_600_000), true, 'the window rolls')
})
