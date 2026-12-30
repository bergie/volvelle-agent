// SPDX-License-Identifier: EUPL-1.2
// Durable host-internal state (SPEC.md §3, INV-6): checkpoints,
// watermarks, and submission dedup. JSON under the state adapter's root —
// outside every ROM-visible tree, outside spool/, never synced (CE6).
// Complete-buffer writes: the whole file is serialized before anything
// touches the store, the same one-writer discipline as mailbox/Publish.

// @ts-check

/** @typedef {import('./fs-port.js').FsPort} FsPort */

import { ASK_RATE } from './budget.js'
import { fnv1a64Bytes } from './fnv.js'

/**
 * @typedef {Object} OutstandingFetch
 * @property {string} url the canonical URL as composed (§8.1)
 * @property {string} url_hash the agent-side URL fingerprint (§9)
 * @property {string} reason the run's composed reason (the chain context)
 * @property {string} run_id the run that enqueued the fetch — the
 *   follow-up's parent (§7.6)
 * @property {string} chain_root the episode's root run id
 * @property {string} enqueued_iso
 * @property {boolean} [fulfilled]
 */

/**
 * @typedef {Object} StateFile
 * @property {Record<string, string>} watermarks per-scope cursor (§6)
 * @property {Record<string, boolean>} seen submission fingerprints (§6)
 * @property {Record<string, string>} written the content hash of each
 *   agent-authored file at the agent's last write (AD3, §9)
 * @property {Record<string, OutstandingFetch>} outstanding enqueued fetch
 *   entries keyed by url_hash (§7.6) — fulfillment matches back by them
 * @property {Record<string, boolean>} derived parent runs that already
 *   derived their one follow-up (§7.6)
 * @property {Record<string, Record<string, boolean>>} warm user-originated
 *   fulfilled URLs per registrable domain (§8.1 E1′) — a domain warms
 *   at 2 distinct URLs; agent-stamped fetches never warm
 */

/**
 * @typedef {Object} State
 * @property {(scope: string) => number} watermark
 * @property {(scope: string, items: { mtimeMs: number }[]) => void} advanceWatermark
 * @property {(fingerprint: string) => boolean} seen
 * @property {(fingerprint: string) => void} markSeen
 * @property {(path: string, bytes: Uint8Array) => void} recordWrite
 * @property {(path: string) => string | null} writeHash
 * @property {(runId: string, data: Record<string, unknown>) => void} checkpoint
 * @property {(runId: string) => Record<string, unknown> | null} readCheckpoint
 * @property {(fingerprint: string) => { runId: string, data: Record<string, unknown> } | null} readCheckpointByFingerprint
 */

/**
 * @param {FsPort} fs bound to the durable state root — outside every synced
 *   tree (INV-6); paths are relative to it
 * @returns {State}
 */
export function createState(fs) {
	const statePath = 'state.json'
	const checkpointDir = 'checkpoints'

	/** @returns {StateFile} */
	function read() {
		const bytes = fs.read(statePath)
		if (bytes === null) return { watermarks: {}, seen: {}, written: {}, outstanding: {}, derived: {}, warm: {}, asks: {} }
		return { watermarks: {}, seen: {}, written: {}, outstanding: {}, derived: {}, warm: {}, asks: {}, ...JSON.parse(new TextDecoder().decode(bytes)) }
	}

	/**
	 * Atomic read-modify-write of the whole store.
	 *
	 * @param {(state: StateFile) => void} mutate
	 */
	function update(mutate) {
		const state = read()
		mutate(state)
		fs.write(statePath, new TextEncoder().encode(`${JSON.stringify(state, null, '\t')}\n`))
	}

	/**
	 * The per-scope watermark (§6): the newest ingested item, an ISO
	 * timestamp. An absent scope reads as the epoch — the next run collects
	 * everything, which is the honest first-run posture.
	 *
	 * @param {string} scope
	 * @returns {number} collection start, in epoch seconds
	 */
	function watermark(scope) {
		const value = read().watermarks[scope]
		return value === undefined ? 0 : Math.floor(Date.parse(value) / 1000)
	}

	/**
	 * Advance the watermark at Phase 3 of a successful run — a crashed run
	 * leaves it where it was, and the next run re-collects the same
	 * material (§7.3), harmless by construction because ids are
	 * replay-stable (AD6) and the work order upserts by slug.
	 *
	 * @param {string} scope
	 * @param {{ mtimeMs: number }[]} items
	 */
	function advanceWatermark(scope, items) {
		if (items.length === 0) return
		const newest = Math.max(...items.map((item) => item.mtimeMs))
		update((state) => {
			state.watermarks[scope] = new Date(newest).toISOString()
		})
	}

	/**
	 * Submission deduplication (§6): a replayed submission runs once. Keyed
	 * on the fingerprint — stable across an id's hour boundary.
	 *
	 * @param {string} mark
	 */
	function seen(mark) {
		return read().seen[mark] === true
	}

	/**
	 * @param {string} mark
	 */
	function markSeen(mark) {
		update((state) => {
			state.seen[mark] = true
		})
	}

	/**
	 * Commit the run manifest to the checkpoint before any engine
	 * invocation (§7.3 phase 1) — a crash mid-run resumes the same
	 * manifest, never a fresh scan.
	 *
	 * @param {string} runId
	 * @param {Record<string, unknown>} data
	 */
	function checkpoint(runId, data) {
		fs.write(`${checkpointDir}/${runId}.json`, new TextEncoder().encode(`${JSON.stringify(data, null, '\t')}\n`))
	}

	/**
	 * @param {string} runId
	 * @returns {Record<string, unknown> | null}
	 */
	function readCheckpoint(runId) {
		const bytes = fs.read(`${checkpointDir}/${runId}.json`)
		return bytes === null ? null : JSON.parse(new TextDecoder().decode(bytes))
	}

	/**
	 * Resume bookkeeping (§7.3): the checkpoint of a crashed run, found by
	 * submission fingerprint. An id rolls over an hour boundary; a
	 * redelivered job must still resume the same manifest (§6).
	 *
	 * @param {string} mark
	 * @returns {{ runId: string, data: Record<string, unknown> } | null}
	 */
	function readCheckpointByFingerprint(mark) {
		for (const name of fs.listFiles(checkpointDir)) {
			const bytes = fs.read(`${checkpointDir}/${name}`)
			if (bytes === null) continue
			const data = JSON.parse(new TextDecoder().decode(bytes))
			if (data.fingerprint === mark) {
				return { runId: name.replace(/\.json$/, ''), data }
			}
		}
		return null
	}

	/**
	 * AD3: the content hash of each agent-authored file at the agent's
	 * last write — re-verified before any overwrite or delete. Bytes that
	 * changed since are human edits; the hash mismatch fails closed.
	 *
	 * @param {string} path
	 * @param {Uint8Array} bytes
	 */
	function recordWrite(path, bytes) {
		update((state) => {
			state.written[path] = fnv1a64Bytes(bytes)
		})
	}

	/**
	 * The content hash recorded at the agent's last write — null when the
	 * file was never agent-authored (the write fails closed, AD3).
	 *
	 * @param {string} path
	 * @returns {string | null}
	 */
	function writeHash(path) {
		return read().written[path] ?? null
	}

	/**
	 * Record one enqueued fetch as an outstanding entry (§7.6): the run
	 * manifest's chain bookkeeping, keyed by the agent-side URL
	 * fingerprint. User-originated fetches are never ledgered here, so
	 * they never match and never derive (§7.6).
	 *
	 * @param {OutstandingFetch} entry
	 */
	function recordOutstanding(entry) {
		update((state) => {
			state.outstanding[entry.url_hash] = entry
		})
	}

	/**
	 * @param {string} urlHash
	 * @returns {OutstandingFetch | null}
	 */
	function outstanding(urlHash) {
		return read().outstanding[urlHash] ?? null
	}

	/**
	 * The unfulfilled outstanding entries (§7.4): the today window's
	 * fetch counter — ledger facts, never model claims.
	 *
	 * @returns {number}
	 */
	function outstandingCount() {
		const entries = read().outstanding
		return Object.values(entries).filter((entry) => entry.fulfilled !== true).length
	}

	/**
	 * Mark an outstanding entry fulfilled (§7.6): the item landed.
	 *
	 * @param {string} urlHash
	 */
	function markFulfilled(urlHash) {
		update((state) => {
			const entry = state.outstanding[urlHash]
			if (entry !== undefined) entry.fulfilled = true
		})
	}

	/**
	 * Whether the parent run already derived its one follow-up (§7.6):
	 * at most one follow-up per parent run, derived by the first matching
	 * fulfillment.
	 *
	 * @param {string} parentRunId
	 * @returns {boolean}
	 */
	function derived(parentRunId) {
		return read().derived[parentRunId] === true
	}

	/**
	 * @param {string} parentRunId
	 */
	function markDerived(parentRunId) {
		update((state) => {
			state.derived[parentRunId] = true
		})
	}

	/**
	 * Record one user-originated fulfilled URL against its registrable
	 * domain (§8.1 E1′): the user's tap is the promotion. Agent-stamped
	 * fetches never call this — a chain run's pingback cannot bless
	 * attacker infrastructure for later reviews.
	 *
	 * @param {string} domain registrable domain
	 * @param {string} urlHash the fulfilled URL's hash — distinct URLs count
	 */
	function warmUserUrl(domain, urlHash) {
		update((state) => {
			const forDomain = state.warm[domain] ?? {}
			forDomain[urlHash] = true
			state.warm[domain] = forDomain
		})
	}

	/**
	 * The per-origin ask rate limiter (§7.1, PR3): a rolling window keyed
	 * on the authenticated origin identity — the transport layer stamps
	 * it (interim: the local route's own tooling, one shared window). A
	 * flooded origin consumes its window and tombstones, never starving
	 * the route for everyone else. Taking a token and the decision are
	 * one step; the drain is the only caller.
	 *
	 * @param {string} origin the authenticated origin identity
	 * @param {number} [now] epoch ms, injectable for tests
	 * @returns {boolean} false when the origin has consumed its window
	 */
	function askAllowed(origin, now = Date.now()) {
		const marks = (read().asks[origin] ?? []).filter((ts) => now - ts < ASK_RATE.windowMs)
		if (marks.length >= ASK_RATE.cap) return false
		update((state) => {
			state.asks[origin] = [...marks, now]
		})
		return true
	}

	/**
	 * The warmed domains (§8.1 E1′): registrable domains holding ≥ 2
	 * distinct user-originated fulfilled URLs.
	 *
	 * @returns {string[]}
	 */
	function warmedDomains() {
		const state = read()
		return Object.entries(state.warm)
			.filter(([, urls]) => Object.keys(urls).length >= 2)
			.map(([domain]) => domain)
	}

	return {
		watermark,
		advanceWatermark,
		seen,
		markSeen,
		recordWrite,
		writeHash,
		recordOutstanding,
		outstanding,
		outstandingCount,
		askAllowed,
		markFulfilled,
		derived,
		markDerived,
		warmUserUrl,
		warmedDomains,
		checkpoint,
		readCheckpoint,
		readCheckpointByFingerprint,
	}
}
