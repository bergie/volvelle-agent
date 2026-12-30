// SPDX-License-Identifier: EUPL-1.2
// Run budget envelope (SPEC.md §6): recorded in the ledger row beside the
// engine's token accounting. The numbers are DEFAULTs; deviations are
// recorded, never silent. Enforcement is runtime — a stub engine can still
// exhaust its call count.

// @ts-check

/**
 * @typedef {{ wallMs: number, calls: number, fetches: number }} Budget
 */

/** @type {Record<string, Budget>} */
export const BUDGETS = {
	'agent/review': { wallMs: 60 * 60_000, calls: 200, fetches: 10 },
	'agent/ask': { wallMs: 15 * 60_000, calls: 50, fetches: 10 },
	// the today run is scheduled like a review; the same DEFAULT applies —
	// it holds no fetch verb, so the fetch budget is structurally unused
	'agent/today': { wallMs: 60 * 60_000, calls: 200, fetches: 10 },
}

/** The chain depth budget (§7.6, DEFAULT 2): beyond it no derived job is
 * enqueued — the material waits for the ordinary watermark review. Host
 * policy MAY adjust; deviations are recorded, never silent. */
export const CHAIN_DEPTH = 2

/** The per-origin ask rate limit (§7.1, PR3): a rolling window keyed on
 * the authenticated origin identity — a flooded origin tombstones
 * quickly instead of starving legitimate asks ahead of the spool's
 * 32-pending cap. DEFAULTs; host policy MAY adjust, never widen past the
 * route's own backpressure. */
export const ASK_RATE = { windowMs: 3_600_000, cap: 10 }
