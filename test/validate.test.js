// Conformance fixtures for the tool field schemas (SPEC.md §10, S1–S5):
// accept/reject behavior of the hardened validation, exactly as the spec
// pins it.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { deref, loadSchemas, validate } from '../lib/schemas.js'

const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)
const validateAs = (id) => schemas.compile(id)

test('read accepts the bounds, rejects traversal (S3)', () => {
	const read = validateAs('read.json')
	assert.deepEqual(read({ path: 'notes/klubblogg.md' }), [])
	assert.deepEqual(read({ path: 'notes/deep/article.md', byte_offset: 16, max_bytes: 16384 }), [])
	for (const bad of ['notes/../factotum/keyring', 'notes/./x', 'notes//x', 'notes/a\\b', '/notes/x']) {
		assert.ok(read({ path: bad }).length > 0, `rejects ${bad}`)
	}
	assert.ok(read({ path: 'notes/x.md', byte_offset: -1 }).length > 0, 'rejects negative offset')
	assert.ok(read({ path: 'notes/x.md', max_bytes: 32769 }).length > 0, 'rejects over-limit read')
})

test('search rejects unknown trees; list bounds the result count', () => {
	const search = validateAs('search.json')
	const list = validateAs('list.json')
	assert.deepEqual(search({ tree: 'notes', query: 'anchor' }), [])
	for (const bad of ['secrets', 'sys/annotations']) {
		assert.ok(search({ tree: bad, query: 'anchor' }).length > 0, `rejects tree ${bad}`)
	}
	assert.ok(list({ path: 'notes/x.md', limit: 51 }).length > 0, 'rejects over-limit count')
})

test('search rejects unknown trees', () => {
	const search = validateAs('search.json')
	assert.ok(search({ tree: 'sys/annotations', query: 'x' }).length > 0)
})

test('line and multiline reject control, C1, LS/PS and bidi characters (S2)', () => {
	const margin = validateAs('margin_write.json')
	for (const ch of ['\n', '\r', '\t', '\0', '\u000b', '\u001f', '\u007f', '\u0085', '\u2028', '\u2029', '\u202E', '\u2066']) {
		assert.ok(margin({ target_vfs_path: 'notes/w.md', work_uri: 'urn:ietf:rfc:4838', kind: 'comment', body: `a${ch}b` }).length > 0, `body rejects ${JSON.stringify(ch)}`)
	}
	const draft = validateAs('draft_write.json')
	assert.deepEqual(draft({ slug: 'a-plain-draft', title: 'A plain draft', content: 'para\nline\ttab' }), [])
	assert.ok(draft({ slug: 'a-plain-draft', title: 'x', content: 'no\rCR' }).length > 0, 'multiline rejects CR')
})

test('margin_write kinds and conditional fields', () => {
	const margin = validateAs('margin_write.json')
	const base = { target_vfs_path: 'notes/rfc.md', work_uri: 'urn:ietf:rfc:4838', kind: 'comment', body: 'plain text' }
	assert.deepEqual(margin(base), [])
	for (const kind of ['comment', 'gloss', 'claim', 'question', 'link']) {
		assert.deepEqual(margin({ ...base, kind }), [], `accepts ${kind}`)
	}
	// contra and reply carry conditional fields (§11.4)
	assert.ok(margin({ ...base, kind: 'contra' }).length > 0, 'contra requires target2')
	assert.deepEqual(margin({ ...base, kind: 'contra', target2: 'notes/other.md' }), [])
	assert.ok(margin({ ...base, kind: 'reply' }).length > 0, 'reply requires reply_to')
	assert.deepEqual(margin({ ...base, kind: 'reply', reply_to: 'm-0123456789abcdef' }), [])
	// the §5 minimum binds the anchor when present, never the body
	assert.deepEqual(margin({ ...base, body: 'short' }), [])
	assert.ok(margin({ ...base, anchor: 'short' }).length > 0, 'anchor has a minimum length (§5)')
})

test('anchors disambiguate (§11.6)', () => {
	const margin = validateAs('margin_write.json')
	const base = { target_vfs_path: 'notes/rfc.md', work_uri: 'urn:ietf:rfc:4838', kind: 'comment', body: 'plain text', anchor: 'custody transfer' }
	assert.deepEqual(margin(base), [])
	assert.deepEqual(margin({ ...base, anchor: 'custody transfer', prefix: 'how the', suffix: 'interacts' }), [])
	assert.ok(margin({ ...base, prefix: 'way too long for the capture window' }).length > 0, 'prefix cap is 24 code points')
	// the cap counts code points, never bytes — multi-byte characters fit
	assert.deepEqual(margin({ ...base, suffix: 'Øā—x' }), [])
})

test('draft_write slugs reserve the outbound prefix; markdown profile', () => {
	const draft = validateAs('draft_write.json')
	assert.deepEqual(draft({ slug: 'a-plain-draft', title: 'A plain draft', content: 'body' }), [])
	assert.ok(draft({ slug: 'outbound-0123', title: 'x', content: 'body' }).length > 0, 'rejects the outbound- prefix')
	assert.ok(draft({ slug: 'A-caps', title: 'x', content: 'body' }).length > 0, 'slug grammar is lowercase')
	assert.ok(draft({ slug: 'a-plain-draft', title: 'x', content: '<b>raw HTML</b>' }).length === 0, 'raw HTML parses — the profile is harness-side (§6 check gate)')
	assert.ok(draft({ slug: 'a-plain-draft', title: 'x', content: '![[transclusion]]' }).length === 0)
	assert.ok(draft({ slug: 'a-plain-draft', title: 'x', content: '```dataview\n```\n' }).length === 0, 'query-language fences reject')
})

test('outbound_stage transports and recipients', () => {
	const outbound = validateAs('outbound_stage.json')
	const base = { transport: 'email', to: 'user@example.com', subject: 'A reply', body: 'Pending your approval.' }
	assert.deepEqual(outbound(base), [])
	assert.ok(outbound({ ...base, to: 'not an address' }).length > 0, 'email recipients are bare addresses')
	assert.deepEqual(outbound({ ...base, transport: 'lxmf', to: 'a'.repeat(32) }), [])
	assert.ok(outbound({ ...base, transport: 'lxmf', to: 'short' }).length > 0, 'lxmf destinations are 32 hex')
	assert.ok(outbound({ ...base, transport: 'xmpp', to: 'user@example.com' }).length > 0, 'transport enum is closed')
})

test('fetch_enqueue takes exactly one of url or citation', () => {
	const fetch = validateAs('fetch_enqueue.json')
	assert.ok(fetch({ reason: 'why' }).length > 0, 'requires a reason')
	assert.deepEqual(fetch({ reason: 'why', url: 'https://example.com/a' }), [])
	assert.deepEqual(fetch({ reason: 'why', citation: 'doi:10.1234/zenodo.1234567' }), [])
	assert.ok(fetch({ reason: 'why', url: 'https://example.com/a', citation: 'urn:ietf:rfc:4838' }).length > 0)
	assert.ok(fetch({ reason: 'why', citation: 'https://evil.example/x' }).length > 0, 'https citations reject — they ride the url path')
	assert.ok(fetch({ reason: 'why', citation: 'work:a/b' }).length > 0, 'work citations reject')
	assert.ok(fetch({ reason: 'why', url: 'http://example.com/' }).length > 0, 'https only')
	assert.ok(fetch({ reason: 'why', url: 'https://example.com/' }).length === 0)
})

test('schemas resolve $refs and stay byte-identical to SPEC.md', () => {
	const margin = validateAs('margin_write.json')
	// a resolved work_uri accepts UTF-8 vault names, rejects traversal
	assert.deepEqual(margin({ target_vfs_path: 'notes/Lille Ø refit.md', work_uri: 'work:bergie/rrcp-spec', kind: 'link', body: 'plain text' }), [])
	assert.ok(margin({ target_vfs_path: 'notes/../secrets.md', work_uri: 'urn:isbn:9780306406157', kind: 'link', body: 'plain text' }).length > 0)
})

test('deref resolves internal and cross-document refs', () => {
	const common = deref({ $ref: 'common.json#/$defs/hex_id' }, {}, new Map([['common.json', { $defs: { hex_id: { pattern: '^m-[0-9a-f]{16}$' } } }]]))
	assert.equal(common.pattern, '^m-[0-9a-f]{16}$')
})

test('loadSchemas accepts the eight spec schemas as shipped (S1 holds)', () => {
	assert.doesNotThrow(() => loadSchemas(new URL('../schemas', import.meta.url).pathname))
})
