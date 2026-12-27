// Node tests for the agent-graph components' side deltas: mailbox/Watch
// draining a spool/in route (the agent's run jobs) and mailbox/Publish
// appending to a spool/out route (the reader bundle's fetch intake), plus
// the audited-component baseline flows.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as noflo from '@noflo/noflo'

import { createComponent as createPublish } from '../components/mailbox/Publish.js'
import { createComponent as createWatch } from '../components/mailbox/Watch.js'
import { MemoryFs } from '../lib/fs-port.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * Drive one component: post the inputs, settle, return the received data
 * per outport (the gateway helpers.js drive pattern).
 *
 * @param {any} instance
 * @param {Record<string, unknown>} inputs
 * @returns {Promise<Record<string, any[]>>}
 */
async function drive(instance, inputs) {
	/** @type {Record<string, any[]>} */
	const received = {}
	/** @type {Record<string, any>} */
	const inSockets = {}
	for (const [name, port] of Object.entries(instance.inPorts.ports)) {
		const socket = noflo.internalSocket.createSocket()
		port.attach(socket)
		inSockets[name] = socket
	}
	for (const [name, port] of Object.entries(instance.outPorts.ports)) {
		received[name] = []
		const socket = noflo.internalSocket.createSocket()
		port.attach(socket)
		socket.addEventListener('ip', (event) => {
			const ip = /** @type {import('@noflo/noflo').IP} */ (/** @type {CustomEvent} */ (event).detail)
			if (ip.type === 'data') received[name].push(ip.data)
		})
	}
	for (const [name, value] of Object.entries(inputs)) {
		inSockets[name].post(new noflo.IP('data', value))
	}
	await new Promise((resolve) => setTimeout(resolve, 50))
	return received
}

test('mailbox/Watch drains a spool/in route with side=in — the agent run jobs (§3)', async () => {
	const fs = new MemoryFs()
	fs.write('spool/in/agent/00000001.msg', encoder.encode('schema: agent/ask\nid: 00000001\n\nquestion: How?\n--end--\n'))
	const watch = createWatch({ fs })
	const received = await drive(watch, { port: 'agent', side: 'in', poll: null })
	assert.deepEqual(received.record[0], { seq: '00000001', schema: 'agent/ask', id: '00000001', question: 'How?' })
	assert.equal(fs.listFiles('spool/in/agent').length, 0, 'the job is consumed')
})

test('mailbox/Watch defaults to the spool/out half (the gateway baseline)', async () => {
	const fs = new MemoryFs()
	fs.write('spool/out/notify/00000001.msg', encoder.encode('schema: platform/notify\nid: x\n\nlevel: info\n--end--\n'))
	const watch = createWatch({ fs })
	const received = await drive(watch, { port: 'notify', poll: null })
	assert.equal(received.record.length, 1)
	assert.equal(received.error.length, 0)
})

test('mailbox/Watch reports a wrong-schema job and consumes it', async () => {
	const fs = new MemoryFs()
	fs.write('spool/out/notify/00000001.msg', encoder.encode('schema: other/thing\nid: x\n\nlevel: info\n--end--\n'))
	const watch = createWatch({ fs })
	const received = await drive(watch, { port: 'notify', schema: 'platform/notify', poll: null })
	assert.match(String(received.error[0]?.[2] ?? ''), /schema mismatch/)
	assert.equal(fs.listFiles('spool/out/notify').length, 0, 'consumed, never looping')
})

test('mailbox/Publish appends to a spool/out route with side=out — the fetch relay (§8.1)', async () => {
	const fs = new MemoryFs()
	const publish = createPublish({ fs })
	const received = await drive(publish, {
		port: 'fetch',
		side: 'out',
		record: { schema: 'reader/fetch', ref: 'batch-1', url: 'https://doi.org/10.1234/zenodo.1234567', reason: 'grounding source' },
	})
	assert.match(String(received.sent[0]), /^\d{8}$/)
	const files = fs.listFiles('spool/out/fetch')
	assert.equal(files.length, 1)
	// the round trip: the relayed job parses back through the grammar
	const text = decoder.decode(/** @type {Uint8Array} */ (fs.read(`spool/out/fetch/${files[0]}`)))
	assert.match(text, /schema: reader\/fetch/)
	assert.match(text, /url: https:\/\/doi\.org\/10\.1234\/zenodo\.1234567/)
	assert.match(text, /--end--\n$/)
})

test('mailbox/Publish keeps the spool/in default and refuses a full route', async () => {
	const fs = new MemoryFs()
	const publish = createPublish({ fs })
	const record = { schema: 'test/x', n: '1' }
	for (let i = 0; i < 32; i++) {
		const received = await drive(publish, { port: 'test', record })
		assert.equal(received.error.length, 0)
	}
	const received = await drive(publish, { port: 'test', record })
	assert.match(String(received.error[0]?.[2] ?? ''), /full/)
})
