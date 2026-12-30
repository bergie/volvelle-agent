// Node tests for the mechanical recipient resolver (§7.3 Ask delivery,
// §8.2): reply drafts pre-address through the contacts/ routes keyed on
// the authenticated transport identity — never from the job's own
// fields — and an unresolvable recipient fails closed.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createRecipientResolver } from '../lib/recipients.js'
import { MemoryFs } from '../lib/fs-port.js'

const encoder = new TextEncoder()

test('the resolver matches the contacts route on the authenticated identity', () => {
	const fs = new MemoryFs()
	fs.write('contacts/people/alice', encoder.encode('name: Alice\nroute: email alice@example.net Alice\nroute: lxmf 0123456789abcdef0123456789abcdef\n'))
	fs.write('contacts/people/bob', encoder.encode('route: EMAIL Bob@Example.NET Bob\n'))
	const resolver = createRecipientResolver({ fs, map: { contacts: 'contacts' } })
	assert.equal(resolver({ transport: 'email', identity: 'alice@example.net' }), 'alice@example.net')
	assert.equal(resolver({ transport: 'lxmf', identity: '0123456789abcdef0123456789abcdef' }), '0123456789abcdef0123456789abcdef')
	assert.equal(
		resolver({ transport: 'email', identity: 'BOB@EXAMPLE.NET' }),
		'Bob@Example.NET',
		'case-insensitive identity match; the route address returns verbatim',
	)
	assert.equal(resolver({ transport: 'email', identity: 'mallory@example.net' }), null, 'an unmatched identity never resolves')
	assert.equal(resolver({ transport: 'sms', identity: 'x' }), null, 'an unknown transport has no route form')
	assert.equal(resolver({ transport: 'email', identity: '' }), null, 'an unauthenticated ask never resolves')
})

test('an unmapped contacts tree fails closed — honest absence (§3)', () => {
	const resolver = createRecipientResolver({ fs: new MemoryFs(), map: {} })
	assert.equal(resolver({ transport: 'email', identity: 'alice@example.net' }), null)
})
