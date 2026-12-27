// Node tests for the agent spool routes: drain/consume flows, malformed
// reports, and the sequence counter. The spool grammar is the pinned
// contract of SPEC.md §7.1.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MemoryFs } from '../lib/fs-port.js'
import { drainRoute, listPending, nextSeq } from '../lib/spool.js'

const encoder = new TextEncoder()
const msg = (schema, extra = '') => encoder.encode(`schema: ${schema}\n\n${extra}--end--\n`)

test('listPending sorts sequences and skips dotfiles', () => {
	const fs = new MemoryFs()
	fs.write('spool/in/agent/00000002.msg', msg('agent/review'))
	fs.write('spool/in/agent/00000001.msg', msg('agent/review'))
	fs.write('spool/in/agent/.seq', encoder.encode('2\n'))
	fs.write('spool/in/agent/notes.txt', encoder.encode('not a job'))
	assert.deepEqual(listPending(fs, 'spool/in/agent'), ['00000001.msg', '00000002.msg'])
})

test('drains in sequence order, one job at a time', async () => {
	const fs = new MemoryFs()
	fs.write('spool/in/agent/00000002.msg', msg('agent/review', 'n: 2\n'))
	fs.write('spool/in/agent/00000001.msg', msg('agent/review', 'n: 1\n'))
	/** @type {string[]} */
	const seen = []
	const drained = await drainRoute(fs, 'spool/in/agent', (job) => {
		seen.push(String(job.value.body.n))
	})
	assert.deepEqual(seen, ['1', '2'])
	assert.deepEqual(drained, { taken: 2, malformed: [] })
	const second = await drainRoute(fs, 'spool/in/agent', () => {})
	assert.equal(second.taken, 0)
})

test('drains a valid job and consumes the file on routing', async () => {
	const fs = new MemoryFs()
	fs.write('spool/in/agent/00000001.msg', msg('agent/review', 'scope: annotations\n'))
	/** @type {any[]} */
	const jobs = []
	const drained = await drainRoute(fs, 'spool/in/agent', (job) => {
		jobs.push(job)
	})
	assert.equal(drained.taken, 1)
	assert.equal(jobs[0].value.headers.schema, 'agent/review')
	assert.equal(jobs[0].value.body.scope, 'annotations')
	// consumed on routing (§2.3) — the durable record is the ledger, not the file
	assert.equal(fs.listFiles('spool/in/agent').length, 0)
})

test('emits empty when the route has no pending files', async () => {
	const drained = await drainRoute(new MemoryFs(), 'spool/in/agent', () => {})
	assert.deepEqual(drained, { taken: 0, malformed: [] })
})

test('consumes malformed files with a report, never loops the route', async () => {
	const fs = new MemoryFs()
	fs.write('spool/in/agent/00000001.msg', encoder.encode('garbage without terminator'))
	const drained = await drainRoute(fs, 'spool/in/agent', () => {})
	assert.equal(drained.taken, 0)
	assert.equal(drained.malformed.length, 1)
	assert.match(drained.malformed[0].reason, /terminator/)
	// the malformed file was consumed, the next drain is empty
	const next = await drainRoute(fs, 'spool/in/agent', () => {})
	assert.equal(next.taken, 0)
	assert.equal(next.malformed.length, 0)
})

test('a crash mid-handler is a redelivery, not a loss', async () => {
	const fs = new MemoryFs()
	fs.write('spool/in/agent/00000001.msg', msg('agent/review', 'scope: annotations\n'))
	await assert.rejects(
		() =>
			drainRoute(fs, 'spool/in/agent', () => {
				throw new Error('engine crashed')
			}),
		/engine crashed/,
	)
	// the file was consumed before the handler ran; redelivery is upstream
	// custody re-enqueue, deduped by the submission fingerprint (§6)
	assert.equal(fs.listFiles('spool/in/agent').length, 0)
})

test('the sequence counter wraps after 99999999', () => {
	const fs = new MemoryFs()
	fs.write('spool/in/agent/.seq', encoder.encode('99999999\n'))
	assert.equal(nextSeq(fs, 'spool/in/agent'), '00000001')
	assert.equal(nextSeq(fs, 'spool/in/agent'), '00000002')
})

test('a fresh route starts its counter at 00000001', () => {
	assert.equal(nextSeq(new MemoryFs(), 'spool/in/agent'), '00000001')
})
