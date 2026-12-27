// SPDX-License-Identifier: EUPL-1.2
// Prompt assets (SPEC.md §7.5, AD16): versioned files shipped in this
// repository, outside every run's write authority (INV-3). One asset per
// family; a run mixes no doctrines. Selection is mechanical from the
// trigger's schema: field — prompt selection is never model-chosen, so a
// job cannot talk itself into a wider persona. A family whose asset is
// missing has no run, honestly.

// @ts-check

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Family → asset filename (§7.5). */
const ASSETS = {
	'agent/review': 'agent-review.md',
	'agent/ask': 'agent-ask.md',
	'agent/briefing': 'agent-briefing.md',
}

/**
 * @typedef {Object} Prompts
 * @property {(schema: string) => string | null} select
 */

/**
 * Load the prompt assets from a directory. A family whose file is missing
 * stays unroutable — the selection returns null and the caller tombstones,
 * never a default persona.
 *
 * @param {string} dir
 * @returns {Prompts}
 */
export function loadPrompts(dir) {
	/** @type {Map<string, string>} */
	const assets = new Map()
	for (const [family, file] of Object.entries(ASSETS)) {
		try {
			assets.set(family, readFileSync(join(dir, file), 'utf8'))
		} catch {
			// honest absence: the family stays unroutable until the asset lands
		}
	}
	/**
	 * Mechanical selection (AD16): the trigger's schema picks the asset.
	 *
	 * @param {string} schema
	 * @returns {string | null}
	 */
	function select(schema) {
		return assets.get(schema) ?? null
	}
	return { select }
}
