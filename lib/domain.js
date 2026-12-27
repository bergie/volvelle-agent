// SPDX-License-Identifier: EUPL-1.2
// Registrable-domain computation for the E1′ warmed-domain rule (§8.1).
//
// INTERIM (SD7, slice 4): the normative rule computes registrable domains
// with the public suffix list (private section included, so multi-tenant
// hosts isolate per tenant). No PSL build ships in this repository yet —
// the interim heuristic takes the last two labels (three for two-level
// public suffixes it knows of), which under-isolates multi-tenant hosts
// on exotic suffixes. Flagged residual; the PSL lands with the platform
// tooling. The consequence is bounded: grounding, dedup, and the
// gateway's screen still apply to every fetch (§8.1).

// @ts-check

/** Known two-level public suffixes for the interim heuristic. */
const TWO_LEVEL = new Set([
	'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
	'com.au', 'net.au', 'org.au',
	'co.jp', 'ne.jp', 'or.jp',
	'com.br', 'com.cn', 'com.mx', 'com.ar', 'co.za', 'co.nz', 'co.in',
])

/**
 * The registrable domain of a URL: the public suffix plus one label.
 * Unparseable hosts return null — a fetch scoping on them refuses
 * (fail closed), never guesses.
 *
 * @param {string} url
 * @returns {string | null}
 */
export function registrableDomain(url) {
	let host
	try {
		host = new URL(url).hostname
	} catch {
		return null
	}
	const labels = host.split('.').filter(Boolean)
	if (host.endsWith(']') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return null
	if (labels.length < 2) return null
	const lastTwo = labels.slice(-2).join('.')
	if (TWO_LEVEL.has(lastTwo) && labels.length >= 3) {
		return labels.slice(-3).join('.')
	}
	return lastTwo
}
