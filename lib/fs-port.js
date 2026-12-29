// SPDX-License-Identifier: EUPL-1.2
// Filesystem port for the agent harness (spool drain, durable state, notify
// staging). The harness never touches the environment directly — the
// registry binds an adapter at boot:
//
//   - Node CLI hosts: NodeFs (real files) or the memory backend
//
// The interface is intentionally synchronous: Node adapters are naturally
// synchronous through fs.readFileSync-style calls, and the harness stays
// side-effect free at import time regardless.
//
// All paths are relative to the adapter's bound working root; adapters
// reject escapes. Ported from volvelle-gateway lib/fs-port.js (the same
// FsPort the gateway's mailbox/* and storage/* components bind), with one
// delta: stat(path) — the harness's Phase 1 collection is an mtime scan
// since the watermark (SPEC.md §7.3), which the gateway's spool contract
// never needed (its jobs carry created_at headers).

// @ts-check

/**
 * @typedef {Object} FsEntry
 * @property {string} name
 * @property {boolean} dir
 */

/**
 * @typedef {Object} FsStat
 * @property {number} mtimeMs
 */

/**
 * @typedef {Object} FsPort
 * @property {(path: string) => string[]} listFiles file names only, sorted; dotfiles skipped
 * @property {(path: string) => FsEntry[]} listEntries direct children with a dir flag, sorted; dotfiles skipped
 * @property {(path: string) => Uint8Array | null} read null when missing
 * @property {(path: string, data: Uint8Array) => void} write creates parent directories
 * @property {(path: string) => void} remove
 * @property {(from: string, to: string) => void} rename the atomic placement step (utility.md §7.6) — agent delta
 * @property {(path: string) => boolean} exists
 * @property {(path: string) => FsStat | null} stat null when missing
 */

/**
 * In-memory FsPort used by tests.
 *
 * @implements {FsPort}
 */
export class MemoryFs {
	constructor() {
		/** @type {Map<string, Uint8Array>} */
		this.files = new Map()
		/** @type {Map<string, number>} */
		this.mtimes = new Map()
	}

	/**
	 * @param {string} path
	 * @returns {string[]}
	 */
	listFiles(path) {
		return this.listEntries(path).filter((entry) => !entry.dir).map((entry) => entry.name)
	}

	/**
	 * @param {string} path
	 * @returns {{ name: string, dir: boolean }[]}
	 */
	listEntries(path) {
		const prefix = path === '' ? '' : `${path}/`
		/** @type {Map<string, boolean>} */
		const seen = new Map()
		for (const key of this.files.keys()) {
			if (!key.startsWith(prefix)) continue
			const rest = key.slice(prefix.length)
			if (rest === '' || rest.startsWith('.')) continue
			const first = rest.split('/')[0]
			if (!seen.has(first)) seen.set(first, rest.includes('/'))
		}
		return [...seen.entries()]
			.map(([name, dir]) => ({ name, dir }))
			.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
	}

	/**
	 * @param {string} path
	 * @returns {Uint8Array | null}
	 */
	read(path) {
		return this.files.get(path) ?? null
	}

	/**
	 * @param {string} path
	 * @param {Uint8Array} data
	 */
	write(path, data) {
		this.files.set(path, data)
		this.mtimes.set(path, Date.now())
	}

	/**
	 * @param {string} path
	 */
	remove(path) {
		this.files.delete(path)
		this.mtimes.delete(path)
	}

	/**
	 * @param {string} from
	 * @param {string} to
	 */
	rename(from, to) {
		const data = this.files.get(from)
		if (data === undefined) return
		this.files.delete(from)
		this.mtimes.delete(from)
		this.write(to, data)
	}

	/**
	 * @param {string} path
	 */
	exists(path) {
		return this.files.has(path)
	}

	/**
	 * @param {string} path
	 * @returns {FsStat | null}
	 */
	stat(path) {
		const mtimeMs = this.mtimes.get(path)
		return mtimeMs === undefined ? null : { mtimeMs }
	}
}
