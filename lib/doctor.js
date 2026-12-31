// SPDX-License-Identifier: EUPL-1.2
// The deployment preflight (§3): structural checks over a boot's
// configuration before the drain starts. A structural fact that fails
// — an unwritable root, a missing ROM, a refused schema — fails the
// boot. Honest absence warns and never fails: an unmapped or missing
// tree degrades its surfaces, it never breaks the run (§3, AA4).

// @ts-check

/** @typedef {import('./fs-port.js').FsPort} FsPort */

/** The working-root map keys the harness reads (§3, the maximal envelope). */
export const MAP_KEYS = ['notes', 'annotations', 'margin', 'cal', 'tasks', 'context', 'contacts', 'feed', 'read-later', 'books', 'zim', 'shared', 'mail', 'chat']

/** The families whose prompt assets must ship (§7.5). */
const FAMILIES = ['agent/review', 'agent/ask', 'agent/today']

/** The toolbin ROMs the harness loads (§6). */
const ROMS = ['check', 'purge', 'read', 'list', 'search', 'verify', 'write']

/**
 * @typedef {Object} DoctorCheck
 * @property {string} name
 * @property {boolean} ok
 * @property {boolean} warn a warning stands — honest absence degrades
 * @property {string} detail
 */

/**
 * Run every check. The checks are read-only probes plus one probe write
 * per root (removed immediately) — a doctor never leaves bytes behind.
 *
 * @param {{ fs: FsPort, stateFs: FsPort, route: string, map: Record<string, string>, engine: { id: string, hosted?: boolean }, prompts: { select: (schema: string) => string | null }, schemas: { compile: (id: string) => (value: unknown) => string[] }, toolbin: Record<string, Uint8Array>, allowHostedPrivate?: boolean }} env
 * @returns {{ ok: boolean, warnings: number, checks: DoctorCheck[] }}
 */
export function runDoctor(env) {
	/** @type {DoctorCheck[]} */
	const checks = []
	const record = (name, ok, warn, detail) => checks.push({ name, ok, warn, detail })

	// the agent working root is writable — the spool, the archive, and
	// the check gates all write under it
	record('agent-root', probeWritable(env.fs, ''), false, 'the agent working root takes a probe write')
	// the durable state is host-internal (INV-6) and never synced
	record('state-root', probeWritable(env.stateFs, ''), false, 'the state root takes a probe write')

	// the toolbin ROMs load — the committed binaries are the runtime
	// surface, the suite fails on drift (§6)
	for (const name of ROMS) {
		const rom = env.toolbin[name]
		record(`toolbin/${name}.rom`, rom !== undefined && rom.byteLength > 0, false, `${name}.rom loads`)
	}

	// the schemas compile — the first gate's refusal machinery (§6)
	let schemasOk = true
	try {
		const validate = env.schemas.compile('edition_write.json')
		schemasOk = validate({}) !== undefined
	} catch {
		schemasOk = false
	}
	record('schemas', schemasOk, false, 'the tool field schemas compile')

	// the prompt assets: every family routable (§7.5, AD16) — a missing
	// asset tombstones its family, never a default persona
	const missing = FAMILIES.filter((family) => env.prompts.select(family) === null)
	record('prompts', missing.length === 0, false, missing.length === 0 ? 'all three family assets load' : `missing: ${missing.join(', ')}`)

	// the engine reports computed-by provenance (§9)
	const unknownVersion = env.engine.id.includes('unknown')
	record('engine', !unknownVersion, unknownVersion, `engine ${env.engine.id}${unknownVersion ? ' — the version probe failed' : ''}`)
	if (env.engine.hosted === true) {
		if (env.allowHostedPrivate === true) {
			record('engine-hosted', true, true, `the recorded deviation (§7.5, INV-5) stands: ${env.engine.id} serves private-tree runs (R-own, A-ask, T-today) — the ledger discloses it per run`)
		} else {
			record('engine-hosted', true, true, `a hosted engine never serves the private-tree profiles (R-own, A-ask, T-today) — those runs execute the stub (§7.5); pass --hosted-private to record the deviation`)
		}
	}

	// the mapped trees resolve — missing ones degrade honestly (warn),
	// unmapped surfaces the same degradation (warn)
	for (const key of MAP_KEYS) {
		const path = env.map[key]
		if (path === undefined) {
			record(`map/${key}`, true, true, 'unmapped — its surfaces hold honest absence (§3)')
			continue
		}
		const stat = env.fs.stat(path)
		// a directory root stats on the OS adapter; the memory adapter
		// tracks files, so the listing proves the tree either way
		const listed = stat === null ? env.fs.listEntries(path) : null
		const resolved = stat !== null || (listed !== null && listed.length > 0)
		record(`map/${key}`, true, !resolved, resolved ? `${path} (${listed === null ? 'directory' : listed.length} entries)` : `${path} is absent — honest absence (§3)`)
	}

	// the drain route — the first write creates it, so absence only warns
	const routeStat = env.fs.stat(env.route)
	record('spool-route', true, routeStat === null, routeStat === null ? `${env.route} is absent — created on first enqueue` : `${env.route} (${listPendingCount(env, env.route)} pending)`)

	const ok = checks.every((check) => check.ok)
	const warnings = checks.filter((check) => check.warn).length
	return { ok, warnings, checks }
}

/**
 * The route's pending-job count (§7.1: the 32-pending cap).
 *
 * @param {{ fs: FsPort }} env
 * @param {string} route
 * @returns {number}
 */
function listPendingCount(env, route) {
	return env.fs.listFiles(route).filter((name) => /^\d{8}\.msg$/.test(name)).length
}

/**
 * A probe write + remove: proves the root exists and takes bytes.
 *
 * @param {FsPort} fs
 * @param {string} path
 * @returns {boolean}
 */
function probeWritable(fs, path) {
	const probe = path === '' ? '.doctor-probe' : `${path}/.doctor-probe`
	try {
		fs.write(probe, new TextEncoder().encode('probe'))
		const bytes = fs.read(probe)
		fs.remove(probe)
		return bytes !== null
	} catch {
		return false
	}
}
