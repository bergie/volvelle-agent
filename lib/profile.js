// SPDX-License-Identifier: EUPL-1.2
// Mechanical profile selection (SPEC.md §3 PR1): (schema, trigger, scope)
// maps to exactly one run profile; an unmapped combination has no default —
// the caller tombstones with a ledger reason (PR1), never a fallback
// profile. Chain runs take their profile from the ledger, never from job
// headers (PR1, §7.6) — the harness derives the trigger before selection.
// The today family runs on the scheduler trigger only (AD22): the daily
// pre-wake production run — a today job drained from another surface is
// an unmapped combination, tombstoned honestly.

// @ts-check

/**
 * @typedef {'R-own'|'R-inbound'|'R-chain'|'A-ask'|'A-comms'|'T-today'} ProfileId
 */

/**
 * @param {{ schema: string, trigger: string, scope?: string }} selection
 * @returns {ProfileId | null} null when the combination is unmapped
 */
export function selectProfile({ schema, trigger, scope }) {
	if (schema === 'agent/today') return trigger === 'scheduler' ? 'T-today' : null
	if (schema === 'agent/review') {
		if (trigger === 'chain') return 'R-chain'
		if (scope === 'notes' || scope === 'annotations') return 'R-own'
		if (scope === 'feed' || scope === 'read-later' || scope === 'shared') return 'R-inbound'
		return null
	}
	if (schema === 'agent/ask') {
		if (scope === 'mail' || scope === 'chat' || scope === 'contacts' || scope === 'cal' || scope === 'tasks') {
			return 'A-comms'
		}
		if (scope === undefined || scope === 'notes' || scope === 'annotations') return 'A-ask'
		return null
	}
	return null
}
