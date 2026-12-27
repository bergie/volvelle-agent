// SPDX-License-Identifier: EUPL-1.2
// Run budget envelope (SPEC.md §6): recorded in the ledger row beside the
// engine's token accounting. The numbers are DEFAULTs; deviations are
// recorded, never silent. Enforcement is runtime — a stub engine can still
// exhaust its call count.

// @ts-check

/**
 * @typedef {{ wallMs: number, calls: number }} Budget
 */

/** @type {Record<string, Budget>} */
export const BUDGETS = {
	'agent/review': { wallMs: 60 * 60_000, calls: 200 },
	'agent/ask': { wallMs: 15 * 60_000, calls: 50 },
	// the briefing run is scheduled like a review; the same DEFAULT applies
	'agent/briefing': { wallMs: 60 * 60_000, calls: 200 },
}
