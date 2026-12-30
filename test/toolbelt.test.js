// Node tests for the toolbelt (§6): the verb surface's validation gates,
// the PR2 profile narrowing, the §8.1 pinned fetch grammar, and the AD3
// fail-closed writes — over the memory backend and the staged placer.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadSchemas } from '../lib/schemas.js'
import { PROFILE_VERBS, createToolbelt } from '../lib/toolbelt.js'
import { createChecker } from '../lib/check.js'
import { createPlacer } from '../lib/write.js'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// the real check.rom gate (§6): every placing verb runs the tool ROM
const checkRom = new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url)))
// the real VM-mediated placer (§6, AD19): write.rom places through the File device
const writeRom = new Uint8Array(readFileSync(new URL('../toolbin/write.rom', import.meta.url)))
// the access ROMs (§6, AD19): the read-only verbs' mechanics run in the VM
const roms = {
	read: new Uint8Array(readFileSync(new URL('../toolbin/read.rom', import.meta.url))),
	list: new Uint8Array(readFileSync(new URL('../toolbin/list.rom', import.meta.url))),
	search: new Uint8Array(readFileSync(new URL('../toolbin/search.rom', import.meta.url))),
	verify: new Uint8Array(readFileSync(new URL('../toolbin/verify.rom', import.meta.url))),
}
import { createState } from '../lib/state.js'
import { MemoryFs } from '../lib/fs-port.js'

const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)

/** A toolbelt over the memory backend with the staged placer.
 *
 * @param {{ verbs?: string[], pool?: string[], runId?: string }} [options]
 */
function harness(options = {}) {
	const fs = new MemoryFs()
	const state = createState(new MemoryFs())
	return {
		fs,
		state,
		toolbelt: createToolbelt(
			{
				fs,
				root: 'apps/agent',
				validate: schemas.compile,
				state,
				place: createPlacer({ fs, rom: writeRom }).place,
				check: createChecker({ fs, rom: checkRom }).check,
				roms,
				pool: options.pool ?? [],
				runId: options.runId ?? 'batch-20261210-09-0a1b',
				engine: 'stub/0',
				// the comms host's mechanical resolver, keyed on the
				// authenticated transport identity (§3 PR3) — the claimed `to`
				// in the job is never trusted
				identity: 'test-identity',
				resolveRecipient: ({ transport }) => (transport === 'email' ? 'user@example.com' : null),
			},
			options.verbs,
		),
	}
}

test('tool calls validate against the field schemas before anything composes (§6)', async () => {
	const { toolbelt } = harness()
	const refused = await toolbelt.read({ path: 'notes/../factotum/keyring' })
	assert.equal(refused.ok, false)
	assert.match(refused.error, /reject/)
	assert.equal((await toolbelt.marginWrite({ target_vfs_path: 'notes/w.md' })).ok, false, 'required fields bind')
})

test('the verb surface narrows to the profile (PR2) — a today run gets editionWrite and draftWrite only', async () => {
	const { toolbelt } = harness({ verbs: PROFILE_VERBS['T-today'] })
	assert.equal(toolbelt.read, undefined, 'read is not granted')
	assert.equal(toolbelt.fetchEnqueue, undefined, 'fetch is not granted')
	assert.equal(toolbelt.outboundStage, undefined, 'outbound is not granted')
	assert.equal(toolbelt.marginWrite, undefined, 'margin is not granted')
	assert.equal(typeof toolbelt.draftWrite, 'function')
	assert.equal(typeof toolbelt.editionWrite, 'function')
})

test('an ask run gets no fetch verb (PR5: mail never fetches)', async () => {
	const { toolbelt } = harness({ verbs: PROFILE_VERBS['A-ask'] })
	assert.equal(toolbelt.fetchEnqueue, undefined)
	assert.equal(typeof toolbelt.outboundStage, 'function')
})

test('read returns the chunk with the fnv1a64 doc_hash (§11.3)', async () => {
	const { toolbelt, fs } = harness()
	fs.write('notes/rfc.md', Buffer.from('Custody transfer matters here'))
	const result = await toolbelt.read({ path: 'notes/rfc.md', byte_offset: 0, max_bytes: 64 })
	assert.equal(result.ok, true)
	assert.equal(result.output.chunk, 'Custody transfer matters here')
	assert.match(result.output.doc_hash, /^[0-9a-f]{16}$/)
})

test('the anti-fabrication gate (§5): an anchor absent from the target rejects', async () => {
	const { toolbelt, fs } = harness()
	fs.write('sys/margin/notes/rfc.md.rec', Buffer.from(''))
	const refused = await toolbelt.marginWrite({
		target_vfs_path: 'notes/rfc.md',
		work_uri: 'urn:ietf:rfc:4838',
		kind: 'comment',
		body: 'A fabricated quote',
		anchor: 'an absent passage indeed',
	})
	assert.equal(refused.ok, false)
	assert.match(refused.error, /anchor resolves to nothing/)
	// near-miss anchors normalize to a match: curly quotes and markup strip
	fs.write('notes/rfc.md', Buffer.from('The **custody transfer** works.\n'))
	const accepted = await toolbelt.marginWrite({
		target_vfs_path: 'notes/rfc.md',
		work_uri: 'urn:ietf:rfc:4838',
		kind: 'comment',
		body: 'one inline line',
		anchor: 'custody transfer',
	})
	assert.equal(accepted.ok, true)
	// the VM-mediated placer: the composed record landed in the margin tree
	assert.ok(fs.read('sys/margin/notes/rfc.md.rec') !== null)
})

test('the §11.6 fallback disambiguates by prefix and suffix', async () => {
	const { toolbelt, fs } = harness()
	fs.write('notes/rfc.md', Buffer.from('How does custody transfer interact with ephemeral relay nodes?\n'))
	const accepted = await toolbelt.marginWrite({
		target_vfs_path: 'notes/rfc.md',
		work_uri: 'urn:ietf:rfc:4838',
		kind: 'question',
		body: 'one inline line',
		anchor: 'custody transfer interact',
		prefix: 'How does',
		suffix: 'with ephemeral',
	})
	assert.equal(accepted.ok, true)
})

test('the pinned fetch grammar (§8.1): citations compose the pinned template exactly', async () => {
	const { toolbelt, fs } = harness({ pool: ['doi:10.1234/zenodo.1234567'] })
	const result = await toolbelt.fetchEnqueue({ citation: 'doi:10.1234/zenodo.1234567', reason: 'grounding source' })
	assert.equal(result.ok, true)
	// the composed job rides the agent working root's spool route
	const job = new TextDecoder().decode(fs.read('apps/agent/spool/out/fetch/00000001.msg'))
	assert.match(job, /schema: reader\/fetch/)
	assert.match(job, /url: https:\/\/doi\.org\/10\.1234\/zenodo\.1234567/)
	assert.match(job, /--end--/)
	// a citation that grounds to nothing rejects — the probes stage links
	const ungrounded = await toolbelt.fetchEnqueue({ citation: 'doi:10.9999/never', reason: 'probe' })
	assert.equal(ungrounded.ok, false)
	assert.match(ungrounded.error, /ungrounded/)
})

test('grounded fetch URLs (§8.1): a URL quoted verbatim in the payload passes', async () => {
	const { toolbelt } = harness({ pool: ['https://example.com/deep/article?q=1', 'schema: agent/review'] })
	const accepted = await toolbelt.fetchEnqueue({ url: 'https://example.com/deep/article?q=1', reason: 'from the payload' })
	assert.equal(accepted.ok, true)
	const refused = await toolbelt.fetchEnqueue({ url: 'https://example.com/invented', reason: 'probe' })
	assert.equal(refused.ok, false)
	assert.match(refused.error, /ungrounded/)
})

test('AD3: a non-agent destination fails closed, never a silent clobber', async () => {
	const { toolbelt, fs } = harness()
	fs.write('notes/drafts/human.md', Buffer.from('---\nauthor: human\n---\n\n# Human hands\n'))
	const refused = await toolbelt.draftWrite({ slug: 'human', title: 'A human draft', content: 'overwritten?' })
	assert.equal(refused.ok, false)
	assert.match(refused.error, /not agent-authored/)
	const text = new TextDecoder().decode(fs.read('notes/drafts/human.md'))
	assert.match(text, /Human hands/, 'the human draft survives')
})

test('AD3 edit-then-replay: a human-modified agent draft rejects; replay upserts a fresh slug', async () => {
	const runId = 'batch-20261210-11-0a1b'
	const { toolbelt, fs, state } = harness({ runId })
	await toolbelt.draftWrite({ slug: 'a-plain-draft', title: 'A plain draft', content: 'body' })
	const staged = new TextDecoder().decode(fs.read('notes/drafts/a-plain-draft.md'))
	// human hands edit the draft: the bytes change under the recorded hash
	fs.write('notes/drafts/a-plain-draft.md', new TextEncoder().encode(`${staged}\n<!-- human edit -->\n`))
	state.recordWrite('notes/drafts/a-plain-draft.md', new TextEncoder().encode(staged))
	const refused = await toolbelt.draftWrite({ slug: 'a-plain-draft', title: 'A plain draft', content: 'replayed body' })
	assert.equal(refused.ok, false)
	assert.match(refused.error, /changed since the last agent write/)
})

test('the VM-mediated placement lands the draft in notes/drafts (AD19)', async () => {
	const { toolbelt, fs } = harness()
	const result = await toolbelt.draftWrite({ slug: 'a-plain-draft', title: 'A plain draft', content: 'body' })
	assert.equal(result.ok, true)
	const staged = new TextDecoder().decode(fs.read('notes/drafts/a-plain-draft.md'))
	assert.match(staged, /^---\nauthor: agent\n/)
	assert.match(staged, /status: draft/)
	assert.match(staged, /computed-by: stub\/0/)
	assert.match(staged, /run_id: batch-20261210-09-0a1b/)
	// the scratch staging cleaned up after the run — nothing interim lingers
	assert.deepEqual(fs.listFiles('scratch/place'), [])
	// replay upserts: the same slug places again (the AD3 watermark recorded)
	const replay = await toolbelt.draftWrite({ slug: 'a-plain-draft', title: 'A plain draft', content: 'body' })
	assert.equal(replay.ok, true)
})

test('outbound drafts place into notes/drafts with pending-approval status (AD5)', async () => {
	const { toolbelt, fs } = harness({ pool: [] })
	const result = await toolbelt.outboundStage({ transport: 'email', to: 'user@example.com', subject: 'A reply', body: 'Pending your approval.' })
	assert.equal(result.ok, true)
	assert.match(result.output.path, /^notes\/drafts\/outbound-/)
	const text = new TextDecoder().decode(fs.read(result.output.path))
	assert.match(text, /type: outbound/)
	assert.match(text, /transport: email/)
	assert.match(text, /to: user@example\.com/)
	assert.match(text, /status: pending-approval/)
	assert.match(text, /in_reply_to/)
	// the agent never transmits and never writes an outbox (AD5) — the
	// comms host graphs transmit; the draft waits in notes/drafts/
	assert.match(fs.listFiles('notes/drafts').join(' '), /outbound-/)
	assert.equal(fs.listFiles('spool/out/outbox').length, 0)
})
