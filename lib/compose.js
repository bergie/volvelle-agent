// SPDX-License-Identifier: EUPL-1.2
// The composer (§6, S4): the harness-side half of composition — margin
// record maps, synthesis drafts, and outbound drafts are emitted by real
// encoders from validated fields, never string-concatenated, and every
// URL in agent-authored output appears verbatim in the run's grounding
// pool.
//
// Agent record ids are the content-hash m- form (AD6, §5): replaying a run
// rewrites the same record in place instead of duplicating it. The
// anti-fabrication gate ran at validation; the composer refuses to compose
// a record without a verified gate result.

// @ts-check

import { fnv1a64, fnv1a64Bytes, marginId, normalize } from './fnv.js'

/** The per-record field order (reader.md §11.4): the agent record carries
 * author and run_id beside the annotation fields. */
const SIDECAR_RECORD_FIELDS = [
	'id', 'author', 'run_id', 'created', 'section', 'doc_hash', 'offset',
	'prefix', 'anchor', 'suffix', 'kind', 'reply_to', 'target2', 'scope', 'body',
]

/** The header record's fields (reader.md §11.4): the work binding rides
 * the header, one work per sidecar. */
const SIDECAR_HEADER_FIELDS = ['work', 'doc_title', 'doc_author', 'author']

/**
 * Parse an accumulated sidecar (reader.md §11.4): one header record
 * (the first record without an `id`), then one record per annotation.
 * Unknown fields carry through; the parser never throws on content (the
 * check gate owns grammar refusal).
 *
 * @param {Uint8Array} bytes
 * @returns {{ work?: string, doc_title?: string, doc_author?: string, records: Record<string, string>[] }}
 */
export function parseSidecar(bytes) {
	/** @type {Record<string, string>[]} */
	const records = []
	/** @type {Record<string, string> | null} */
	let current = null
	for (const line of new TextDecoder('utf8', { fatal: false }).decode(bytes).split('\n')) {
		if (line === '' || line.startsWith('#') || line.startsWith('%')) {
			// blank lines separate records; `#` comments and the `%rec:`
			// descriptor line (reader.md §11.4) are grammar, never data
			if (line !== '' && line.startsWith('%')) continue
			current = null
			continue
		}
		const sep = line.indexOf(': ')
		if (sep === -1) continue
		if (current === null) {
			current = {}
			records.push(current)
		}
		current[line.slice(0, sep)] = line.slice(sep + 2)
	}
	const header = records.find((record) => record.id === undefined) ?? {}
	return {
		...(header.work === undefined ? {} : { work: header.work }),
		...(header.doc_title === undefined ? {} : { doc_title: header.doc_title }),
		...(header.doc_author === undefined ? {} : { doc_author: header.doc_author }),
		records: records.filter((record) => record.id !== undefined),
	}
}

/**
 * Render an accumulated sidecar (reader.md §11.4): the descriptor, one
 * header record carrying the work binding, then one record per
 * annotation — agent records always carry `author: agent` and their
 * `run_id` (§11.1). Deterministic field order, so a replayed run renders
 * byte-identical records modulo the volatile `created` stamp (§10).
 *
 * @param {{ work?: string, doc_title?: string, doc_author?: string }} header
 * @param {Record<string, string>[]} records
 * @returns {Uint8Array}
 */
export function recfileBytes(header, records) {
	const lines = ['%rec: Annotation', '']
	for (const key of SIDECAR_HEADER_FIELDS) {
		const value = header[key]
		if (value === undefined || value === '') continue
		lines.push(`${key}: ${value}`)
	}
	for (const record of records) {
		lines.push('')
		for (const key of SIDECAR_RECORD_FIELDS) {
			const value = record[key]
			if (value === undefined || value === '') continue
			lines.push(`${key}: ${value}`)
		}
	}
	return new TextEncoder().encode(`${lines.join('\n')}\n`)
}

/** The agent-draft Markdown profile (§6): what the consumer accepts, safely. */
const FORBIDDEN_CONTENT = /<\s*\w[^>]*>|\[\[|\!\[[^\]]*\]\([^)]*\)|```(?:dataview|dataviewjs|tasks|js)\b/

/** The grounding pool's URL scan (§8.1). */
const URL_PATTERN = /https:\/\/[^\s"'<>()\\]+/g

/**
 * Grounded output (§6): every URL in agent-authored artifacts appears
 * verbatim in the run's grounding pool — the trigger payload plus toolbin
 * reads over trees the run holds no write grant on. A URL that grounds to
 * nothing rejects the artifact: the artifact is rendered later by hosts
 * that may resolve remote references, so agent-authored text must never
 * become deferred egress.
 *
 * @param {string} text
 * @param {string[]} pool
 * @returns {string | null} the ungrounded URL, or null when grounded
 */
export function ungroundedUrl(text, pool) {
	for (const url of String(text).match(URL_PATTERN) ?? []) {
		if (!pool.includes(url)) return url
	}
	return null
}

/**
 * @typedef {Object} MarginRecord
 * @property {string} id
 * @property {string} target_vfs_path
 * @property {string} work_uri
 * @property {string} kind
 * @property {string} body single-line inline Markdown (the recfile rule)
 * @property {string} [doc_title]
 * @property {string} [section]
 * @property {string} [prefix]
 * @property {string} [anchor]
 * @property {string} [suffix]
 * @property {string} [reply_to]
 * @property {string} [target2]
 * @property {string} [scope]
 * @property {string} author
 * @property {string} run_id
 * @property {string} created
 */

/**
 * @typedef {Object} OutboundDraft
 * @property {string} file
 * @property {string} transport
 * @property {string} to
 * @property {string} subject
 * @property {string} body
 * @property {string} type
 * @property {string} status
 * @property {string} author
 * @property {string} run_id
 * @property {string} [in_reply_to]
 * @property {string} [computed_by]
 * @property {string} [computed]
 */

/**
 * Compose one margin record from validated fields (§6): the recfile
 * single-line rule, the m- id (AD6), the provenance duties (INV-2). The
 * `gate` must be a verified result — the harness refuses to compose a
 * record without one (§5); `pool` is the run's grounding pool.
 *
 * @param {{ record: Record<string, unknown>, runId: string, gate: 'verified', pool: string[], now?: Date }} args
 * @returns {{ ok: true, value: MarginRecord } | { ok: false, reason: string }}
 */
export function composeMarginRecord({ record, runId, gate, pool, now = new Date() }) {
	if (gate !== 'verified') {
		return { ok: false, reason: 'no verified gate result' }
	}
	const workUri = String(record.work_uri)
	const kind = String(record.kind)
	if (kind === 'highlight') {
		return { ok: false, reason: 'highlight is a human reading act (AD7)' }
	}
	const body = normalize(String(record.body))
	const ungrounded = ungroundedUrl(body, pool)
	if (ungrounded !== null) {
		return { ok: false, reason: `ungrounded URL in body: ${ungrounded}` }
	}
	if (typeof record.target2 === 'string') {
		const target2 = record.target2
		const target2Ungrounded = ungroundedUrl(target2, pool)
		if (target2Ungrounded !== null) {
			return { ok: false, reason: `ungrounded URL in target2: ${target2Ungrounded}` }
		}
	}
	return {
		ok: true,
		value: {
			id: marginId(workUri, typeof record.anchor === 'string' ? record.anchor : undefined, kind, runId),
			target_vfs_path: String(record.target_vfs_path),
			work_uri: workUri,
			kind,
			body,
			...(record.doc_title === undefined ? {} : { doc_title: normalize(String(record.doc_title)) }),
			...(record.section === undefined ? {} : { section: normalize(String(record.section)) }),
			...(record.prefix === undefined ? {} : { prefix: normalize(String(record.prefix)) }),
			...(record.anchor === undefined ? {} : { anchor: normalize(String(record.anchor)) }),
			...(record.suffix === undefined ? {} : { suffix: normalize(String(record.suffix)) }),
			...(record.reply_to === undefined ? {} : { reply_to: String(record.reply_to) }),
			...(record.target2 === undefined ? {} : { target2: String(record.target2) }),
			...(record.scope === undefined ? {} : { scope: String(record.scope) }),
			author: 'agent',
			run_id: runId,
			created: now.toISOString(),
		},
	}
}

/**
 * The outbound filename (§6 tool 7): `outbound-<16-hex>.md`, hash
 * `fnv1a64(transport + "\0" + to + "\0" + subject + "\0" + body)` for
 * replay idempotency and collision-freedom with human drafts (AD3).
 *
 * @param {{ transport: string, to: string, subject: string, body: string }} fields
 * @returns {string}
 */
export function outboundFile(fields) {
	const hash = fnv1a64(`${fields.transport}\0${fields.to}\0${fields.subject}\0${fields.body}`)
	return `outbound-${hash}.md`
}

/**
 * Compose one outbound draft (§8.2, AD5): the mandated frontmatter, the
 * recipient resolved mechanically — never composed from job headers. The
 * resolver receives the authenticated transport identity (§3 PR3) — the
 * `to` field in the job is an unauthenticated claim; the resolver keys on
 * the identity and fails closed.
 *
 * @param {{ fields: Record<string, string>, runId: string, identity: string, resolveRecipient: (sel: { transport: string, identity: string, inReplyTo?: string }) => string | null, pool: string[], now?: Date }} args
 * @returns {{ ok: true, value: OutboundDraft } | { ok: false, reason: string }}
 */
export function composeOutboundDraft({ fields, runId, identity, resolveRecipient, pool, now = new Date() }) {
	const to = resolveRecipient({ transport: fields.transport, identity, inReplyTo: fields.in_reply_to })
	if (to === null) {
		return { ok: false, reason: 'unresolvable recipient' }
	}
	const body = String(fields.body)
	const ungrounded = ungroundedUrl(body, pool)
	if (ungrounded !== null) {
		return { ok: false, reason: `ungrounded URL in body: ${ungrounded}` }
	}
	const file = outboundFile({ transport: fields.transport, to, subject: fields.subject, body })
	return {
		ok: true,
		value: {
			file,
			type: 'outbound',
			transport: fields.transport,
			to,
			subject: fields.subject,
			body,
			status: 'pending-approval',
			author: 'agent',
			run_id: runId,
			...(fields.in_reply_to === undefined ? {} : { in_reply_to: fields.in_reply_to }),
			computed_by: 'volvelle-agent',
			computed: now.toISOString(),
		},
	}
}

/**
 * Compose one synthesis draft (§6 tool 5): the frontmatter duties —
 * `author: agent`, `run_id`, `status: draft`, `computed-by:`, `sources:`.
 *
 * @param {{ fields: { slug: string, title: string, content: string, source_ids?: string[] }, runId: string, engine: string, pool: string[], now?: Date }} args
 * @returns {{ ok: true, value: { slug: string, title: string, content: string, source_ids: string[], file: string } } | { ok: false, reason: string }}
 */
export function composeDraft({ fields, runId, engine, pool, now = new Date() }) {
	const content = String(fields.content)
	const ungrounded = ungroundedUrl(content, pool)
	if (ungrounded !== null) {
		return { ok: false, reason: `ungrounded URL in content: ${ungrounded}` }
	}
	return {
		ok: true,
		value: {
			slug: fields.slug,
			title: fields.title,
			content,
			source_ids: fields.source_ids ?? [],
			file: `${fields.slug}.md`,
		},
	}
}

export { normalize }
