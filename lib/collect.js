// SPDX-License-Identifier: EUPL-1.2
// Phase 1 collection (§7.3 phase 1): a read-only scan of the trigger
// scope's trees since the watermark. The working-root map is supplied
// configuration at startup (§3, AD13) — the collector never probes the
// host tree to locate roots ("Roots are configuration, not discovery").
//
// Trust classes (§3) are properties of trees, recorded per item and
// consumed by the exposure rule (PR4, E1′).

// @ts-check

/** @typedef {import('./fs-port.js').FsPort} FsPort */

/** Trust class per tree (§3): U may carry injected instructions. */
export const TRUST = {
	notes: 'P',
	annotations: 'P',
	contacts: 'P',
	cal: 'P',
	tasks: 'P',
	mail: 'P',
	chat: 'P',
	feed: 'U',
	'read-later': 'U',
	books: 'U',
	zim: 'U',
	shared: 'U',
	margin: 'M',
}

/**
 * @typedef {Object} CollectedItem
 * @property {string} tree
 * @property {string} path relative to the tree root
 * @property {number} mtimeMs
 * @property {string} [authored_by] the run_id of an agent-authored record
 *   sidecar (M) — the M-taint input (PR6, E1′)
 */

/**
 * @typedef {Object} Collected
 * @property {CollectedItem[]} items new files since the watermark
 * @property {{ path: string, work_uri?: string }[]} openQuestions open
 *   `question` records in the annotation sidecars
 */

/**
 * @typedef {Object} Collector
 * @property {(sel: { scope: string, since: number }) => Collected} collect
 * @property {Record<string, string>} map the working-root map (§3) — the
 *   today collect reads its own subset (context, cal, tasks) through it
 */

/**
 * Depth-first walk of one tree root, files only. Dotfiles are skipped (the
 * .seq counter is private state, docs/components.md §4).
 *
 * @param {FsPort} fs
 * @param {string} root
 * @param {string} rel
 * @param {(path: string, mtimeMs: number) => void} visit
 */
function walk(fs, root, rel, visit) {
	// the walk's base is the tree root: children list under `root` + rel,
	// visits carry the tree-relative path
	const base = rel === '' ? root : `${root}/${rel}`
	for (const entry of fs.listEntries(base)) {
		const path = rel === '' ? entry.name : `${rel}/${entry.name}`
		if (entry.dir) {
			walk(fs, root, path, visit)
			continue
		}
		const stat = fs.stat(`${root}/${path}`)
		if (stat !== null) visit(path, stat.mtimeMs)
	}
}

/**
 * @param {{ fs: FsPort, map: Record<string, string> }} env the working-root
 *   map (§3): tree → host path, supplied configuration, never discovery
 * @returns {Collector}
 */
export function makeCollector({ fs, map }) {
	/**
	 * @param {{ scope: string, since: number }} sel
	 * @returns {Collected}
	 */
	function collect({ scope, since }) {
		/** @type {CollectedItem[]} */
		const items = []
		/** @type {{ path: string, work_uri?: string }[]} */
		const openQuestions = []
		const root = map[scope]
		// honest absence: an unmapped scope collects nothing (§3) — a run
		// over it observes empty, never breakage. The scope names one tree;
		// the map holds its host path.
		if (root === undefined) return { items, openQuestions }
		walk(fs, root, '', (path, mtimeMs) => {
			// the watermark is an mtime cursor: a new item is one ingested
			// after the newest of the last run (§6)
			if (Math.floor(mtimeMs / 1000) <= since) return
			if (path.endsWith('.rec')) {
				// annotation and margin sidecars parse at collect time: the
				// question marks feed the work order, and an agent-authored
				// (M) record carries its authoring run_id — the M-taint scan
				// (PR6) reads it in Phase 1, before any model invocation
				const records = parseRecFile(fs, `${root}/${path}`)
				const agentRecord = records.find((record) => record.author === 'agent' && typeof record.run_id === 'string')
				items.push({ tree: scope, path, mtimeMs, ...(agentRecord === undefined ? {} : { authored_by: String(agentRecord.run_id) }) })
				if (scope === 'annotations') {
					// the work binding rides the sidecar's header record
					// (reader.md §11.4) — a question record inherits it
					const headerWork = records.find((record) => record.id === undefined)?.work
					for (const record of records) {
						if (record.kind === 'question') {
							const work = record.work_uri ?? headerWork
							openQuestions.push({ path, ...(work === undefined ? {} : { work_uri: work }) })
						}
					}
				}
				return
			}
			items.push({ tree: scope, path, mtimeMs })
		})
		return { items, openQuestions }
	}
	return { collect, map }
}

/**
 * Minimal recfile reader (file_formats.md §4.2): one header record, one
 * record per annotation, single-line `key: value` fields, blank-line
 * separators. Only what open-question detection needs; the shared contract
 * owns the full grammar.
 *
 * @param {FsPort} fs
 * @param {string} path
 * @returns {Record<string, string>[]}
 */
export function parseRecFile(fs, path) {
	const bytes = fs.read(path)
	if (bytes === null) return []
	/** @type {Record<string, string>[]} */
	const records = []
	/** @type {Record<string, string> | null} */
	let current = null
	for (const line of new TextDecoder().decode(bytes).split('\n')) {
		if (line === '') {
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
	return records
}
