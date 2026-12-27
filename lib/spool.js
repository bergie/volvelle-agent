// SPDX-License-Identifier: EUPL-1.2
// Agent spool routes (SPEC.md §7.1): the harness drains its route
// (DEFAULT spool/in/agent/ in the agent working root) and consumes jobs on
// routing — spool jobs are ephemeral custody artifacts consumed on routing
// (§2.3), so a handled job's file is deleted and the durable
// who-requested-what lives in the run ledger (§9). The route's sequence
// counter (.seq) is host-managed single-writer private state (the
// mailbox/Publish discipline of docs/components.md §4); dotfiles are
// skipped by listing.
//
// Malformed job files are consumed and reported, never looped (the
// mailbox/Watch discipline of docs/components.md §4).

// @ts-check

import { parseMsgFile } from './msgfile.js'

/** @typedef {import('./fs-port.js').FsPort} FsPort */

/**
 * List pending <seq>.msg files in a route, oldest sequence first. The
 * grammar is the pinned one: an eight-digit sequence filename is the route's
 * whole addressable surface; everything else (the .seq counter, custody
 * sidecars) is skipped.
 *
 * @param {FsPort} fs
 * @param {string} dir
 * @returns {string[]}
 */
export function listPending(fs, dir) {
	return fs
		.listFiles(dir)
		.filter((name) => /^\d{8}\.msg$/.test(name))
		.sort()
}

/**
 * Advance the per-route sequence counter (host-managed, single writer,
 * eight-digit zero-padded, wrapping after 99999999). Dotfiles are skipped
 * by listFiles, so .seq is private state. Ported from the gateway's
 * mailbox/Publish.
 *
 * @param {FsPort} fs
 * @param {string} dir
 * @returns {string} eight-digit zero-padded sequence id
 */
export function nextSeq(fs, dir) {
	const seqPath = `${dir}/.seq`
	const raw = fs.read(seqPath)
	const previous = raw === null ? 0 : Number.parseInt(new TextDecoder().decode(raw).trim(), 10) || 0
	const next = (previous % 99999999) + 1
	const text = String(next).padStart(8, '0')
	fs.write(seqPath, new TextEncoder().encode(`${text}\n`))
	return text
}

/**
 * @typedef {Object} DrainedJob
 * @property {string} file
 * @property {Uint8Array} bytes raw spool bytes — the dedup fingerprint's input (§6)
 * @property {import('./msgfile.js').MsgFile} value
 */

/**
 * Drain a spool route: for each pending file, read and parse it as a spool
 * message; a malformed file is consumed and reported. A handled job's file
 * is consumed before the handler runs — a crash mid-handler is a
 * redelivery, deduped by the submission fingerprint (§6).
 *
 * @param {FsPort} fs
 * @param {string} dir
 * @param {(job: DrainedJob) => Promise<void> | void} handler
 * @returns {Promise<{ taken: number, malformed: { file: string, reason: string }[] }>}
 */
export async function drainRoute(fs, dir, handler) {
	const pending = listPending(fs, dir)
	/** @type {{ file: string, reason: string }[]} */
	const malformed = []
	let taken = 0
	for (const file of pending) {
		const bytes = fs.read(`${dir}/${file}`)
		if (bytes === null) continue
		const parsed = parseMsgFile(bytes, `spool/${dir}/${file}`)
		if (!parsed.ok) {
			// consumed, never looped
			fs.remove(`${dir}/${file}`)
			malformed.push({ file, reason: parsed.reason })
			continue
		}
		// consumed on routing (§2.3)
		fs.remove(`${dir}/${file}`)
		taken++
		await handler({ file, bytes, value: parsed.value })
	}
	return { taken, malformed }
}
