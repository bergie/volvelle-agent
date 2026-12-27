// Node tests for the composer (§6, S4, AD6, §8.2, AD3): the m- ids, the
// grounding gate, the agent-draft Markdown profile, the AD5 outbound
// frontmatter, and the AD3 edit-then-replay hashes.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { composeDraft, composeMarginRecord, composeOutboundDraft, outboundFile, ungroundedUrl } from '../lib/compose.js'

const runId = 'batch-20261210-09-0a1b'
const pool = ['https://example.com/read', 'https://example.com/cited']
const now = new Date('2026-12-10T09:04:00Z')

test('margin records carry the m- id, the provenance duties, and the kind vocabulary', () => {
	const composed = composeMarginRecord({
		record: {
			target_vfs_path: 'notes/rfc.md',
			work_uri: 'urn:ietf:rfc:4838',
			kind: 'comment',
			body: 'Custody transfer matters here',
			anchor: 'custody transfer',
		},
		runId,
		gate: 'verified',
		pool,
		now,
	})
	assert.equal(composed.ok, true)
	assert.match(composed.value.id, /^m-[0-9a-f]{16}$/)
	assert.equal(composed.value.author, 'agent')
	assert.equal(composed.value.run_id, runId)
	assert.match(composed.value.created, /^2026-12-10T/)
	assert.equal(composed.value.kind, 'comment')
})

test('highlight is a human reading act (AD7)', () => {
	const composed = composeMarginRecord({
		record: { target_vfs_path: 'notes/rfc.md', work_uri: 'urn:ietf:rfc:4838', kind: 'highlight', body: 'x' },
		runId,
		gate: 'verified',
		pool,
		now,
	})
	assert.equal(composed.ok, false)
	assert.match(composed.reason, /highlight/)
})

test('the anti-fabrication gate ran: composition refuses without a verified gate result (§5, §6)', () => {
	const composed = composeMarginRecord({
		record: { target_vfs_path: 'notes/rfc.md', work_uri: 'urn:ietf:rfc:4838', kind: 'comment', body: 'x' },
		runId,
		gate: 'anchor-unresolved',
		pool,
		now,
	})
	assert.equal(composed.ok, false)
	assert.match(composed.reason, /verified gate result/)
})

test('grounded output (§6): URLs in agent-authored artifacts appear verbatim in the pool', () => {
	assert.equal(ungroundedUrl('see https://example.com/cited for more', pool), null)
	const bad = 'see https://example.com/never-read for more'
	assert.equal(ungroundedUrl(bad, pool), 'https://example.com/never-read')
	// a hostile context cannot smuggle data out in a URL it invented
	assert.equal(ungroundedUrl('visit https://evil.example/?data=secret', pool), 'https://evil.example/?data=secret')
})

test('replaying a run rewrites the same record in place (AD6 idempotency)', () => {
	const args = {
		record: {
			target_vfs_path: 'notes/rfc.md',
			work_uri: 'urn:ietf:rfc:4838',
			kind: 'gloss',
			body: 'Custody transfer matters here',
			anchor: 'custody transfer',
		},
		runId,
		gate: 'verified',
		pool,
		now,
	}
	assert.equal(composeMarginRecord(args).value.id, composeMarginRecord(args).value.id)
})

test('drafts carry the markdown profile; the grounding gate covers content links', () => {
	const composed = composeDraft({
		fields: { slug: 'cluster-theme', title: 'A plain title', content: '## Window\n\nsee https://example.com/read' },
		runId,
		engine: 'pi/1.0.0',
		pool,
		now,
	})
	assert.equal(composed.ok, true)
	const refused = composeDraft({
		fields: { slug: 'cluster-theme', title: 'x', content: 'visit https://example.com/never-read' },
		runId,
		engine: 'pi/1.0.0',
		pool,
		now,
	})
	assert.equal(refused.ok, false)
	assert.match(refused.reason, /ungrounded URL/)
})

test('outbound drafts: the AD5 frontmatter, the AD3 hash filename, and the recipient resolution', () => {
	const composed = composeOutboundDraft({
		fields: { transport: 'email', to: 'claims user@example.com', subject: 'A reply', body: 'Pending your approval.' },
		runId,
		identity: 'owner-hash',
		resolveRecipient: ({ transport, identity, inReplyTo }) => {
			assert.equal(transport, 'email')
			assert.equal(identity, 'owner-hash')
			assert.equal(inReplyTo, undefined)
			return 'user@example.com'
		},
		pool,
		now,
	})
	assert.equal(composed.ok, true)
	assert.equal(composed.value.status, 'pending-approval')
	assert.equal(composed.value.author, 'agent')
	assert.equal(composed.value.run_id, runId)
	assert.equal(composed.value.file, outboundFile({ transport: 'email', to: 'user@example.com', subject: 'A reply', body: 'Pending your approval.' }))
	assert.match(composed.value.file, /^outbound-[0-9a-f]{16}\.md$/)
	// replay-stable: the same fields hash to the same filename
	assert.equal(
		composed.value.file,
		outboundFile({ transport: 'email', to: 'user@example.com', subject: 'A reply', body: 'Pending your approval.' }),
	)
})

test('recipient resolution is mechanical and fails closed (§8.2) — never from job headers', () => {
	const composed = composeOutboundDraft({
		fields: { transport: 'email', to: 'spoofed@example.com', subject: 'A reply', body: 'x' },
		runId,
		identity: 'unknown-identity',
		resolveRecipient: ({ identity }) => (identity === 'owner-hash' ? 'user@example.com' : null),
		pool,
		now,
	})
	assert.equal(composed.ok, false)
	assert.match(composed.reason, /unresolvable recipient/)
})

test('outbound bodies honor the grounding gate (§6)', () => {
	const composed = composeOutboundDraft({
		fields: { transport: 'email', to: 'x', subject: 'A reply', body: 'visit https://example.com/never-read' },
		runId,
		identity: 'owner-hash',
		resolveRecipient: () => 'user@example.com',
		pool,
		now,
	})
	assert.equal(composed.ok, false)
	assert.match(composed.reason, /ungrounded URL/)
})
