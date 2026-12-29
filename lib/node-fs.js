// SPDX-License-Identifier: EUPL-1.2
// Node adapter over real files (lib/fs-port.js FsPort), for CLI hosts.
// Paths are relative to the adapter's bound working root; adapters reject
// escapes — callers pass working-root-relative paths and the adapter
// resolves them per call.

// @ts-check

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'

/**
 * Node adapter bound to a working root.
 * @implements {import('./fs-port.js').FsPort}
 */
export class NodeFs {
	/**
	 * @param {string} root
	 */
	constructor(root) {
		this.root = resolve(root)
	}

	/**
	 * Resolve a working-root-relative path, rejecting escapes.
	 *
	 * @param {string} path
	 * @returns {string}
	 */
	#resolve(path) {
		const target = resolve(this.root, path)
		if (target !== this.root && !target.startsWith(this.root + sep)) {
			throw new Error(`path escapes the working root: ${path}`)
		}
		return target
	}

	/**
	 * @param {string} path
	 * @returns {string[]}
	 */
	listFiles(path) {
		const dir = this.#resolve(path)
		if (!existsSync(dir)) return []
		return readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
			.map((entry) => entry.name)
			.sort()
	}

	/**
	 * @param {string} path
	 * @returns {import('./fs-port.js').FsEntry[]}
	 */
	listEntries(path) {
		const dir = this.#resolve(path)
		if (!existsSync(dir)) return []
		return readdirSync(dir, { withFileTypes: true })
			.filter((entry) => !entry.name.startsWith('.'))
			.map((entry) => ({ name: entry.name, dir: entry.isDirectory() }))
			.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
	}

	/**
	 * @param {string} path
	 * @returns {Uint8Array | null}
	 */
	read(path) {
		try {
			return new Uint8Array(readFileSync(this.#resolve(path)))
		} catch {
			return null
		}
	}

	/**
	 * @param {string} path
	 * @param {Uint8Array} data
	 */
	write(path, data) {
		const target = this.#resolve(path)
		mkdirSync(dirname(target), { recursive: true })
		writeFileSync(target, data)
	}

	/**
	 * @param {string} path
	 */
	remove(path) {
		// recursive: the harness removes directories too (the checker's
		// scratch sandboxes, the quarantine moves) — the gateway's spool
		// contract never needed a directory removal, this is a local delta
		rmSync(this.#resolve(path), { recursive: true, force: true })
	}

	/**
	 * @param {string} from
	 * @param {string} to
	 */
	rename(from, to) {
		renameSync(this.#resolve(from), this.#resolve(to))
	}

	/**
	 * @param {string} path
	 */
	exists(path) {
		return existsSync(this.#resolve(path))
	}

	/**
	 * @param {string} path
	 * @returns {import('./fs-port.js').FsStat | null}
	 */
	stat(path) {
		try {
			return { mtimeMs: statSync(this.#resolve(path)).mtimeMs }
		} catch {
			return null
		}
	}
}
