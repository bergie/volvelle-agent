// Node tests for the text normalization & FNV-1a identifiers (§11.3, AD6).
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fnv1a64, fnv1a64Bytes, marginId, normalize } from '../lib/fnv.js'

test('normalize strips the Markdown subset, maps quotes and dashes, collapses whitespace', () => {
	assert.equal(normalize('# Heading\n'), 'Heading')
	assert.equal(normalize('> quoted'), 'quoted')
	assert.equal(normalize('**bold** _under_ *plain* `code`'), 'bold under plain code')
	assert.equal(normalize('[label](target)'), 'label')
	assert.equal(normalize('‘curly’ “quotes” — dashes'), "'curly' \"quotes\" - dashes")
	assert.equal(normalize('  collapse \t every \n space  run  '), 'collapse every space run')
})

test('normalize keeps the visible text verbatim otherwise', () => {
	assert.equal(normalize('plain text ✓'), 'plain text ✓')
	assert.equal(normalize(''), '')
})

test('fnv1a64 matches the pinned §11.3 constants', () => {
	assert.equal(fnv1a64(''), 'cbf29ce484222325')
	assert.match(fnv1a64('hello'), /^[0-9a-f]{16}$/)
	assert.equal(fnv1a64('hello'), fnv1a64Bytes(new TextEncoder().encode('hello')))
})

test('marginId is the AD6 content-hash form, replay-stable by construction', () => {
	const id = marginId('urn:ietf:rfc:4838', 'custody transfer', 'gloss', 'batch-20261210-09-0a1b')
	assert.match(id, /^m-[0-9a-f]{16}$/)
	// binds the run: two runs annotating the same passage produce sibling
	// records, never duplicates
	assert.notEqual(id, marginId('urn:ietf:rfc:4838', 'custody transfer', 'gloss', 'batch-20261210-11-0a1b'))
	// binds the kind and the anchor
	assert.notEqual(id, marginId('urn:ietf:rfc:4838', 'custody transfer', 'claim', 'batch-20261210-09-0a1b'))
	assert.notEqual(id, marginId('urn:ietf:rfc:4838', 'an absent passage', 'gloss', 'batch-20261210-09-0a1b'))
	// normalizes the anchor: the same passage anchors identically across
	// editions — curly quotes map to ASCII, not away
	assert.equal(
		marginId('urn:ietf:rfc:4838', '‘custody’ transfer', 'gloss', 'batch-20261210-09-0a1b'),
		marginId('urn:ietf:rfc:4838', "'custody' transfer", 'gloss', 'batch-20261210-09-0a1b'),
	)
	// the unanchored flyleaf form substitutes the ISO timestamp — the
	// §11.8 posture reads as created:, never normalize(anchor)
	assert.match(marginId('urn:ietf:rfc:4838', undefined, 'gloss', 'batch-20261210-09-0a1b'), /^m-[0-9a-f]{16}$/)
})
