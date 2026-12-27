// SPDX-License-Identifier: EUPL-1.2
// Deterministic submission ids (SPEC.md §6): every trigger enters through
// one, so a redelivered job or replayed submission runs once. `ask-<msg-
// hash>` for interactive queries, `batch-<YYYYMMDD-HH>-<input-hash>` for
// scheduled runs. The fingerprint hashes the job's raw spool bytes — a
// redelivered job is byte-identical — and dedup state keys on it, so an id
// that rolls over an hour boundary still matches (§9).

// @ts-check

import { createHash } from 'node:crypto'

/**
 * Truncated SHA-256 hex fingerprint of the job's raw spool bytes.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function fingerprint(bytes) {
	return createHash('sha256').update(bytes).digest('hex').slice(0, 32)
}

/**
 * The agent-side truncated SHA-256 fingerprint of a canonical URL (§9,
 * §7.6): the key outstanding fetch entries are matched back by. A crafted
 * hash collision must not chain — the truncation width is the collision
 * surface; 32 hex keeps it negligible.
 *
 * @param {string} url
 * @returns {string}
 */
export function urlFingerprint(url) {
	return createHash('sha256').update(new TextEncoder().encode(url)).digest('hex').slice(0, 32)
}

/**
 * @param {{ schema: string, bytes: Uint8Array, now?: Date }} job
 * @returns {string}
 */
export function submissionId({ schema, bytes, now = new Date() }) {
	const hash = fingerprint(bytes)
	if (schema === 'agent/ask') return `ask-${hash}`
	const pad = (n) => String(n).padStart(2, '0')
	const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}`
	return `batch-${stamp}-${hash}`
}
