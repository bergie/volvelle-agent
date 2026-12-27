// SPDX-License-Identifier: EUPL-1.2
// Stub engine (AA1/AA6): keeps the whole run lifecycle testable without a
// model. Executes the work order conservatively — the conservative action
// is pre-chosen for every ambiguous case (§7.3), so a stub run proposes no
// tool calls at all: honest absence, ledgered with zeros.

// @ts-check

/**
 * @typedef {Object} EngineResult
 * @property {number} tokensIn
 * @property {number} tokensOut
 * @property {number} toolCalls
 * @property {{ work_uri: string, kind: string }[]} marginRecords
 *   records composed by the engine; placement is the harness's, through the
 *   toolbin (§6)
 * @property {{ slug: string }[]} drafts
 * @property {{ url?: string, citation?: string, reason: string }[]} fetches
 */

/**
 * @typedef {Object} Engine
 * @property {string} id computed-by provenance (§9)
 * @property {boolean} [hosted] a hosted engine is an egress sink for
 *   prompt content (§7.5 engine placement) — the harness refuses one for a
 *   private run, the refusal recorded, never silent
 * @property {(workOrder: Record<string, unknown>, toolbelt?: import('./toolbelt.js').Toolbelt) => Promise<EngineResult>} execute
 */

/**
 * @param {{ id?: string }} [options]
 * @returns {Engine}
 */
export function createStubEngine(options = {}) {
	return {
		id: options.id ?? 'stub/0',
		async execute(workOrder, toolbelt) {
			void workOrder
			void toolbelt
			return {
				tokensIn: 0,
				tokensOut: 0,
				toolCalls: 0,
				marginRecords: [],
				drafts: [],
				fetches: [],
			}
		},
	}
}
