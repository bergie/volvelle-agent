// SPDX-License-Identifier: EUPL-1.2
// The mechanical recipient resolver (§7.3 Ask delivery, §8.2): an ask's
// reply draft pre-addresses through the asking contact's `contacts/`
// route — never from the job's `to:` or `origin_node:` fields, which are
// unauthenticated routing claims. The resolver keys on the AUTHENTICATED
// transport identity (§3 PR3) — the sender the transport layer vouches
// for — and fails closed: an unresolvable recipient refuses the
// outbound_stage call, never composes a draft.
//
// Route form (pim.md §3): `Route: <transport> <address> <optional label>`
// — the address is both the route and, for a matching sender, the
// recipient to pre-address. Email identities compare case-insensitively;
// LXMF destinations are 32-hex lowercase. The in-reply-to thread form of
// resolution rides the comms host's own graph when it lands; contacts
// routes are the agent-side mechanical source.

// @ts-check

/** @typedef {import('./fs-port.js').FsPort} FsPort */

/** The transports the outbound_stage grammar carries (§8.2). */
const TRANSPORTS = /** @type {const} */ (['email', 'lxmf'])

/**
 * Depth-first file listing under a tree, paths relative to the fs root.
 * Dotfiles are skipped.
 *
 * @param {FsPort} fs
 * @param {string} base
 * @returns {string[]}
 */
function listDeep(fs, base) {
	/** @type {string[]} */
	const out = []
	/**
	 * @param {string} dir
	 */
	const walk = (dir) => {
		/** @type {ReturnType<FsPort['listEntries']>} */
		let entries
		try {
			entries = fs.listEntries(dir)
		} catch {
			return
		}
		for (const entry of entries) {
			const path = dir === '' ? entry.name : `${dir}/${entry.name}`
			if (entry.dir) {
				walk(path)
				continue
			}
			out.push(path)
		}
	}
	walk(base)
	return out.sort()
}

/**
 * The resolver over the working-root map (§3): `contacts` is the
 * contact-routes tree, agent-root-relative like every map value. Roots
 * are configuration, never discovery — an unmapped contacts tree has no
 * resolution surface, and every ask reply fails closed to the honest
 * records-only landing (§7.3).
 *
 * @param {{ fs: FsPort, map: Record<string, string> }} env
 * @returns {(sel: { transport: string, identity: string, inReplyTo?: string }) => string | null}
 */
export function createRecipientResolver({ fs, map }) {
	const contactsRoot = map['contacts']
	return function resolveRecipient({ transport, identity }) {
		// the grammar's transports only; an unknown transport has no route form
		if (!TRANSPORTS.includes(/** @type {any} */ (transport))) return null
		// an unauthenticated ask never resolves (§3 PR3): the identity is
		// the transport-vouched sender, empty when nothing vouches
		if (typeof identity !== 'string' || identity === '') return null
		if (contactsRoot === undefined) return null
		for (const path of listDeep(fs, contactsRoot)) {
			const bytes = fs.read(path)
			if (bytes === null) continue
			for (const line of new TextDecoder('utf8', { fatal: false }).decode(bytes).split('\n')) {
				const route = /^route:\s*([a-z]+)\s+(\S+)(?:\s|$)/i.exec(line.trim())
				if (route === null) continue
				if (route[1].toLowerCase() !== transport.toLowerCase()) continue
				if (route[2].toLowerCase() === identity.toLowerCase()) return route[2]
			}
		}
		return null
	}
}
