// Node tests for Phase 1 collection (SPEC.md §7.3): mtime scans since the
// watermark, trust classes per tree (§3), and open-question detection in
// the annotation sidecars (file_formats.md §4.2).
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TRUST, makeCollector, parseRecFile } from '../lib/collect.js'
import { MemoryFs } from '../lib/fs-port.js'

const encoder = new TextEncoder()

test('trust classes are properties of trees (§3)', () => {
	assert.equal(TRUST.notes, 'P')
	assert.equal(TRUST.annotations, 'P')
	assert.equal(TRUST.mail, 'P')
	assert.equal(TRUST.chat, 'P')
	assert.equal(TRUST['read-later'], 'U')
	assert.equal(TRUST.feed, 'U')
	assert.equal(TRUST.shared, 'U')
	assert.equal(TRUST.margin, 'M')
})

function tree(fs) {
	// a fixture working-root map (§3): tree → in-memory paths
	fs.write('notes/new.md', encoder.encode('# New\n'))
	fs.write('notes/old.md', encoder.encode('# Old\n'))
	fs.write('sys/annotations/rfc.rec', encoder.encode('id: h-0123456789abcdef\ntarget_vfs_path: notes/rfc.md\nkind: question\nwork_uri: urn:ietf:rfc:4838\n\nbody: a question\n'))
	fs.write('sys/annotations/shared/x.rec', encoder.encode('id: h-fedcba9876543210\ntarget_vfs_path: notes/rfc.md\nkind: comment\n\nbody: a comment\n'))
	const map = {
		notes: 'notes',
		annotations: 'sys/annotations',
		feed: 'feed',
	}
	return { map, old: Date.parse('2026-12-09T09:00:00Z'), newer: Date.parse('2026-12-10T09:00:00Z') }
}

test('an mtime scan since the epoch collects everything', () => {
	const fs = new MemoryFs()
	const { map } = tree(fs)
	const collector = makeCollector({ fs, map })
	const collected = collector.collect({ scope: 'notes', since: 0 })
	assert.deepEqual(collected.items.map((item) => item.path), ['new.md', 'old.md'])
})

test('the watermark excludes ingested items (§6)', () => {
	const fs = new MemoryFs()
	const { map, old, newer } = tree(fs)
	// stamp the fixture: old.md predates the watermark, new.md postdates it
	fs.mtimes.set('notes/old.md', old)
	fs.mtimes.set('notes/new.md', newer)
	const collector = makeCollector({ fs, map })
	const collected = collector.collect({ scope: 'notes', since: Math.floor(old / 1000) + 1 })
	assert.deepEqual(collected.items.map((item) => item.path), ['new.md'])
})

test('open question records surface from the annotation sidecars', () => {
	const fs = new MemoryFs()
	const { map } = tree(fs)
	const collector = makeCollector({ fs, map })
	const collected = collector.collect({ scope: 'annotations', since: 0 })
	assert.deepEqual(collected.openQuestions, [{ path: 'rfc.rec', work_uri: 'urn:ietf:rfc:4838' }])
	// shared marginalia is untrusted input (§4, INV-4) — comments never
	// surface as questions
	assert.deepEqual(collected.items.filter((item) => item.path === 'shared/x.rec'), [{ tree: 'annotations', path: 'shared/x.rec', mtimeMs: fs.mtimes.get('sys/annotations/shared/x.rec') }])
})

test('an unmapped scope collects nothing — honest absence (§3)', () => {
	const collector = makeCollector({ fs: new MemoryFs(), map: { notes: 'notes' } })
	assert.deepEqual(collector.collect({ scope: 'feed', since: 0 }), { items: [], openQuestions: [] })
})

test('recfiles parse records with single-line fields (§4.2)', () => {
	const fs = new MemoryFs()
	fs.write('sys/annotations/rfc.rec', encoder.encode('id: h-0123456789abcdef\n\ntarget_vfs_path: notes/rfc.md\nkind: question\n\nbody: a question\n'))
	assert.deepEqual(parseRecFile(fs, 'sys/annotations/rfc.rec'), [
		{ id: 'h-0123456789abcdef' },
		{ target_vfs_path: 'notes/rfc.md', kind: 'question' },
		{ body: 'a question' },
	])
})

test('open questions inherit the sidecar header\u2019s work binding (reader.md §11.4)', () => {
	const fs = new MemoryFs()
	fs.write('sys/annotations/rfc.rec', encoder.encode([
		'work: urn:ietf:rfc:4838',
		'author: bergie',
		'',
		'id: h-0123456789abcdef',
		'author: bergie',
		'created: 2026-12-09T22:41:00Z',
		'kind: question',
		'body: how does custody transfer interact with ephemeral relays?',
		'',
	].join('\n')))
	const { collect } = makeCollector({ fs, map: { annotations: 'sys/annotations' } })
	const collected = collect({ scope: 'annotations', since: 0 })
	assert.equal(collected.openQuestions.length, 1)
	assert.equal(collected.openQuestions[0].work_uri, 'urn:ietf:rfc:4838', 'the header record binds the work')
})
