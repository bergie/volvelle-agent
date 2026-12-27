// SPDX-License-Identifier: EUPL-1.2
// Text normalization & FNV-1a identifiers (reader.md §11.3): anchors, ids,
// and content hashes are computed over normalized plain text, so the same
// passage anchors identically across file editions without any
// cryptographic machinery.

// @ts-check

/**
 * Normalize plain text: strip inline markup delimiters keeping the visible
 * text (the Markdown subset — §5.2 is all a ROM ever sees), map curly
 * single/double quotes to ASCII and en/em dashes to `-`, collapse every
 * whitespace run to a single space, and trim.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalize(text) {
	return String(text)
		.replace(/`([^`]*)`/g, '$1')
		.replace(/\*\*([^*]*)\*\*/g, '$1')
		.replace(/__([^_]*)__/g, '$1')
		.replace(/\*([^*]*)\*/g, '$1')
		.replace(/_([^_]*)_/g, '$1')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/^>\s?/gm, '')
		.replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1')
		.replace(/[\u2018\u2019]/g, "'")
		.replace(/[\u201c\u201d]/g, '"')
		.replace(/[\u2013\u2014]/g, '-')
		.replace(/\s+/g, ' ')
		.trim()
}

/**
 * 64-bit FNV-1a over UTF-8 bytes: offset basis 0xcbf29ce484222325, prime
 * 0x100000001b3, 16 lowercase hex characters — the same hash family as the
 * url.tsv keys (reader.md §4) and the content hashes (AD3).
 *
 * @param {string} text
 * @returns {string}
 */
export function fnv1a64(text) {
	return fnv1a64Bytes(new TextEncoder().encode(text))
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function fnv1a64Bytes(bytes) {
	let hash = 0xcbf29ce484222325n
	for (const byte of bytes) {
		hash ^= BigInt(byte)
		hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
	}
	return hash.toString(16).padStart(16, '0')
}

/**
 * Agent record ids (AD6, §5): the content-hash form is mandatory —
 * `id = "m-" + fnv1a64(work_uri + "\0" + normalize(anchor || "") + "\0" +
 * kind + "\0" + run_id)` — so replaying a run rewrites the same record in
 * place instead of duplicating it.
 *
 * @param {string} workUri
 * @param {string | undefined} anchor
 * @param {string} kind
 * @param {string} runId
 * @returns {string}
 */
export function marginId(workUri, anchor, kind, runId) {
	return `m-${fnv1a64(`${workUri}\0${normalize(anchor ?? '')}\0${kind}\0${runId}`)}`
}
