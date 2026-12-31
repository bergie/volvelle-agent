// SPDX-License-Identifier: EUPL-1.2
// The today collect (SPEC.md §7.4): Phase 1 material for the agent/today
// family — the views, the goal ladder (AD25), the calendar and task
// projections, the journal window and its marks, the annotation/margin/
// draft windows, the host-supplied counters, the last-mention quiet scan,
// the deeper seek, and yesterday's retrospection. Everything here is
// deterministic harness work: the model composes the edition from what
// lands in the work order, never from memory. A source that is absent
// degrades to honest absence — a section whose backing view is absent is
// skipped, never stubbed.
//
// The data include (§7.4, tool 8) is a plain-text grammar composed by
// `composeInclude` from schema-validated edition records — one `[section]`
// marker per record, fixed field order, no blanks, no comments. The
// harness emits it as hex byte literals for the compiler; no model bytes
// reach the assembler (AD10 condition 1). `parseInclude` is its exact
// inverse — the retrospection reader.

// @ts-check

/** @typedef {import('./fs-port.js').FsPort} FsPort */

/** The include size caps (§7.4): 8 KiB target, 16 KiB hard cap. */
export const INCLUDE_TARGET = 8192
export const INCLUDE_CAP = 16384

/** The bounded lookback of the quiet scan (§7.4, AD25, DEFAULT 90 days). */
export const QUIET_LOOKBACK_DAYS = 90

/** The carry-forward window for open tasks (§1.2 of the design record). */
export const TASK_CARRY_DAYS = 7

/** The per-day task cap (§1.2). */
export const TASK_CAP = 8

/** The posture modes the include header carries (AD25). */
const MODES = ['underway', 'anchored', 'ashore', 'default']

/** The context views the T-today profile mounts, in section order. */
const VIEWS = ['space', 'posture', 'focus', 'sky', 'weather', 'tide', 'space-weather', 'hazard']

/**
 * The local calendar date, `YYYY-MM-DD` — the today family's day is the
 * host's local day, never UTC (§7.1: the local scheduler, the pre-wake
 * hour).
 *
 * @param {Date} now
 * @returns {string}
 */
export function localDate(now) {
	const pad = (n) => String(n).padStart(2, '0')
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * The compact form the request id carries (§7.1): `today-<YYYYMMDD>`.
 *
 * @param {string} date `YYYY-MM-DD`
 * @returns {string}
 */
export function compactDate(date) {
	return date.replaceAll('-', '')
}

/**
 * Yesterday's date, `YYYY-MM-DD` — the retrospection source (AD24).
 *
 * @param {string} date `YYYY-MM-DD`
 * @returns {string}
 */
export function previousDate(date) {
	const [y, m, d] = date.split('-').map(Number)
	const day = new Date(y, m - 1, d)
	day.setDate(day.getDate() - 1)
	return localDate(day)
}

/** The edition record sections, in compose order. */
const SECTIONS = /** @type {const} */ ({
	line: ['text', 'plumb'],
	event: ['time', 'label', 'kind', 'lat', 'lon', 'plumb'],
	series: ['unit', 'delta', 'samples'],
	rose: ['dir', 'speed'],
	phase: ['degrees', 'illum'],
	track: ['start', 'end'],
	point: ['az', 'alt'],
	skyline: ['phase', 'dusk', 'dawn'],
	tide: ['station', 'datum', 'time', 'kind', 'height_cm'],
	count: ['label', 'value'],
})

/**
 * Compose the plain-text data include from schema-validated edition
 * records (§7.4, tool 8) — the flat edition_write field shape the verb
 * receives: date, as_of, mode, then the record arrays. Deterministic: the
 * same records compose the same bytes, so a replayed run stages
 * byte-identical artifacts (§10). Sections are single-record blocks — a
 * track's points follow their `[track]` as `[point]` blocks; a tide's
 * events repeat `[tide]`.
 *
 * @param {{ date: string, as_of?: string, mode?: string, lines?: unknown[], events?: unknown[], series?: unknown[], rose?: unknown[], phase?: Record<string, unknown>, track?: Record<string, unknown>, skyline?: Record<string, unknown>, tide?: Record<string, unknown>, counts?: unknown[] }} edition
 * @returns {string}
 */
export function composeInclude({ date, as_of, mode, ...records }) {
	/** @type {string[]} */
	const out = [`date: ${date}`]
	if (as_of !== undefined) out.push(`as_of: ${as_of}`)
	out.push(`mode: ${mode ?? 'default'}`)
	/** @type {Record<string, Record<string, unknown>[]>} */
	const blocks = {}
	const push = (kind, record) => {
		;(blocks[kind] ??= []).push(record)
	}
	for (const r of records.lines ?? []) push('line', r)
	for (const r of records.events ?? []) push('event', r)
	for (const r of records.series ?? []) push('series', r)
	for (const r of records.rose ?? []) push('rose', r)
	if (records.phase !== undefined) push('phase', records.phase)
	if (records.track !== undefined) {
		push('track', records.track)
		for (const p of records.track.points ?? []) push('point', p)
	}
	if (records.skyline !== undefined) push('skyline', records.skyline)
	if (records.tide !== undefined) {
		const { station, datum, events } = records.tide
		for (const e of events ?? []) push('tide', { station, datum, ...e })
	}
	if (Array.isArray(records.counts)) for (const r of records.counts) push('count', r)
	for (const [kind, entries] of Object.entries(blocks)) {
		for (const entry of entries) {
			out.push(`[${kind}]`)
			for (const field of SECTIONS[kind]) {
				const value = entry[field]
				if (value === undefined || value === null || value === '') continue
				out.push(Array.isArray(value) ? `${field}: ${value.join(' ')}` : `${field}: ${value}`)
			}
		}
	}
	return `${out.join('\n')}\n`
}

/**
 * Parse a data include back into its records — the exact inverse of
 * `composeInclude`, so a parsed edition recomposes byte-identically (the
 * determinism fixture, §10). Each `[section]` marker opens one record;
 * the header trio precedes the first marker. Numbers return as numbers;
 * unknown sections and fields are skipped, never thrown on (the check
 * gate owns grammar refusal).
 *
 * @param {string} text
 * @returns {{ date?: string, as_of?: string, mode?: string, records: Record<string, unknown> }}
 */
export function parseInclude(text) {
	/** @type {{ date?: string, as_of?: string, mode?: string, records: Record<string, unknown> }} */
	const out = { records: {} }
	/** @type {Record<string, unknown>[]} */
	const lists = { line: [], event: [], series: [], rose: [], count: [] }
	/** @type {{ station?: string, datum?: string, events: Record<string, unknown>[] } | null} */
	let tide = null
	/** @type {{ start?: string, end?: string, points: Record<string, number>[] } | null} */
	let track = null
	let section = ''
	const num = (v) => Number(v)
	for (const line of String(text).split('\n')) {
		if (line === '') continue
		if (line.startsWith('[') && line.endsWith(']')) {
			section = line.slice(1, -1)
			if (section === 'track') track = null
			continue
		}
		const sep = line.indexOf(': ')
		if (sep === -1) continue
		const key = line.slice(0, sep)
		const value = line.slice(sep + 2)
		if (section === '') {
			if (key === 'date' || key === 'as_of' || key === 'mode') out[key] = value
			continue
		}
		if (SECTIONS[section] === undefined) continue
		switch (section) {
			case 'point': {
				if (track === null) break
				const last = track.points[track.points.length - 1]
				if (last !== undefined && last[key] === undefined) last[key] = num(value)
				else track.points.push({ [key]: num(value) })
				break
			}
			case 'track': {
				if (track === null) {
					track = { points: [] }
					out.records.track = track
				}
				track[key] = value
				break
			}
			case 'tide': {
				if (tide === null || tide.station !== value && key === 'station') {
					tide = { events: [] }
					out.records.tide = tide
				}
				if (key === 'station' || key === 'datum') {
					tide[key] = value
				} else {
					const last = tide.events[tide.events.length - 1]
					if (last !== undefined && last[key] === undefined) last[key] = key === 'height_cm' ? num(value) : value
					else tide.events.push({ [key]: key === 'height_cm' ? num(value) : value })
				}
				break
			}
			case 'phase':
			case 'skyline': {
				const record = (out.records[section] ??= {})
				record[key] = section === 'phase' ? num(value) : value
				break
			}
			default: {
				const list = lists[section]
				const last = list[list.length - 1]
				const numeric = (section === 'series' && key === 'samples') || ((section === 'rose' || section === 'event') && (key === 'dir' || key === 'speed' || key === 'lat' || key === 'lon')) || (section === 'count' && key === 'value')
				if (last !== undefined && last[key] === undefined) {
					last[key] = numeric && key !== 'samples' ? num(value) : value
				} else {
					list.push(numeric && key !== 'samples' ? { [key]: num(value) } : { [key]: value })
				}
			}
		}
	}
	for (const record of lists.series) {
		if (typeof record.samples === 'string') {
			record.samples = record.samples.split(' ').filter((s) => s !== '').map(num)
		}
	}
	// the parse's keys are the schema's record names (§2 of the design
	// record): lines, events, series, rose, counts
	const names = { line: 'lines', event: 'events', series: 'series', rose: 'rose', count: 'counts' }
	for (const [kind, list] of Object.entries(lists)) {
		if (list.length > 0) out.records[names[kind]] = list
	}
	return out
}

/**
 * Extract a slot record's own as-of stamp (§7.4 sourcing discipline): the
 * `as-of:` / `as_of:` header line, when present.
 *
 * @param {string} text
 * @returns {string | undefined}
 */
function asOfLine(text) {
	const match = /^as[-_]of: (.+)$/m.exec(text)
	return match === null ? undefined : match[1].trim()
}

/**
 * Parse a TSV projection with a header row (pim.md §5.2/§5.3: the cal and
 * tasks indexes). Returns the column names and the rows keyed by them; a
 * file without a parseable header degrades to no rows — honest absence.
 *
 * @param {string} text
 * @returns {{ columns: string[], rows: Record<string, string>[] }}
 */
export function parseTsv(text) {
	const lines = String(text).split('\n').filter((line) => line !== '')
	if (lines.length === 0) return { columns: [], rows: [] }
	const columns = lines[0].split('\t')
	/** @type {Record<string, string>[]} */
	const rows = []
	for (const line of lines.slice(1)) {
		const cells = line.split('\t')
		/** @type {Record<string, string>} */
		const row = {}
		columns.forEach((name, i) => {
			row[name] = cells[i] ?? ''
		})
		rows.push(row)
	}
	return { columns, rows }
}

/**
 * The declared current-projects list (AD25): the entries under the
 * "Current projects" heading of `notes/Start.md` — vault convention max
 * 3. The heading may carry a suffix (`## Current projects (max 3)`); the
 * items may be numbered or bulleted; a Markdown link's label is the
 * project name and its target names the declared note (the vault-root
 * path, percent-encoded) — the deeper-seek set reads the target, not a
 * guessed filename. Trailing prose after a link is commentary, never the
 * name. Plain text items stay plain names.
 *
 * @param {string} text
 * @returns {{ name: string, note?: string }[]} `note` is the tree-relative
 *   declared-note path (`notes/<target>`), when the item links one
 */
export function declaredProjects(text) {
	const lines = String(text).split('\n')
	const at = lines.findIndex((line) => /^#{1,6}\s+current projects\b/i.test(line.trim()))
	if (at === -1) return []
	/** @type {{ name: string, note?: string }[]} */
	const names = []
	for (const line of lines.slice(at + 1)) {
		if (/^#{1,6}\s/.test(line)) break
		const item = /^\s*(?:[-*]|\d+[.)])\s+(.+?)\s*$/.exec(line)
		if (item === null) continue
		if (names.length >= 3) break
		const body = item[1].replace(/^\[[ x]\]\s+/, '')
		const link = /^\[([^\]]+)\]\(([^)]+)\)/.exec(body)
		if (link === null) {
			names.push({ name: body })
			continue
		}
		let target = link[2]
		try {
			target = decodeURIComponent(target)
		} catch {
			// malformed encoding: the raw target stands
		}
		names.push({ name: link[1], note: `notes/${target}` })
	}
	return names
}

/**
 * The journal marks (AD24): the window's lines beginning `today:` — the
 * only user-signal channel. Other journal lines are context, never marks.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function journalMarks(text) {
	return String(text)
		.split('\n')
		.filter((line) => line.startsWith('today:'))
		.map((line) => line.slice('today:'.length).trim())
		.filter((line) => line !== '')
}

/**
 * The deterministic last-mention quiet scan (§7.4, AD25): for each
 * declared project, the days since its name last occurred in the
 * window's text or its own file stamp — bounded by the lookback. A
 * project with no activity inside the window gets the quiet number, not
 * the deep seek. `mentions` maps a file path to its { mtimeMs, text }.
 *
 * @param {string[]} projects
 * @param {Map<string, { mtimeMs: number, text?: string }>} mentions
 * @param {number} nowMs
 * @param {number} [lookbackDays] DEFAULT 90
 * @returns {{ project: string, days: number, active: boolean }[]}
 */
export function quietScan(projects, mentions, nowMs, lookbackDays = QUIET_LOOKBACK_DAYS) {
	const day = 86_400_000
	return projects.map((project) => {
		let last = -1
		for (const [path, entry] of mentions) {
			if (!path.includes(project)) continue
			if (entry.mtimeMs > last) last = entry.mtimeMs
		}
		for (const entry of mentions.values()) {
			if (entry.text === undefined || !entry.text.includes(project)) continue
			if (entry.mtimeMs > last) last = entry.mtimeMs
		}
		if (last === -1) return { project, days: lookbackDays + 1, active: false }
		const days = Math.min(lookbackDays + 1, Math.floor((nowMs - last) / day))
		return { project, days, active: days <= lookbackDays && days >= 0 }
	})
}

/**
 * The calendar rows for the edition date, across every mounted scope.
 *
 * @param {{ scope: string, rows: Record<string, string>[] }[]} calendars
 * @param {string} date
 * @returns {{ scope: string, row: Record<string, string> }[]}
 */
export function eventsForDate(calendars, date) {
	/** @type {{ scope: string, row: Record<string, string> }[]} */
	const out = []
	for (const cal of calendars) {
		for (const row of cal.rows) {
			const day = row.date ?? row.day ?? row.start ?? ''
			if (day.slice(0, 10) === date) out.push({ scope: cal.scope, row })
		}
	}
	return out
}

/**
 * The day's task selection (§1.2 of the design record — mechanical
 * harness work over the projection): open tasks due today, or overdue
 * within the carry-forward window, or scheduled today — capped at 8, by
 * due date then priority. The run never parses task emoji metadata
 * itself; the projection already carries the extracted fields.
 *
 * @param {Record<string, string>[]} rows
 * @param {string} date
 * @returns {Record<string, string>[]}
 */
export function selectTasks(rows, date) {
	const time = (d) => new Date(`${d}T00:00:00`).getTime()
	const today = time(date)
	const windowEnd = today + TASK_CARRY_DAYS * 86_400_000
	const priority = (value) => {
		const n = Number(value)
		return Number.isFinite(n) && value !== '' ? n : 9
	}
	return rows
		.filter((row) => {
			const done = String(row.done ?? row.status ?? '').toLowerCase()
			if (done === 'done' || done === 'x' || done === 'true' || done === 'completed') return false
			const due = row.due !== undefined && row.due !== '' ? time(row.due) : NaN
			const scheduled = row.scheduled !== undefined && row.scheduled !== '' ? time(row.scheduled) : NaN
			const dueTodayOrOverdue = Number.isFinite(due) && due <= today && today - due <= (TASK_CARRY_DAYS + 1) * 86_400_000
			const scheduledToday = Number.isFinite(scheduled) && scheduled === today
			return dueTodayOrOverdue || scheduledToday
		})
		.sort((a, b) => {
			const dueA = a.due !== '' && a.due !== undefined ? a.due : (a.scheduled ?? '')
			const dueB = b.due !== '' && b.due !== undefined ? b.due : (b.scheduled ?? '')
			if (dueA !== dueB) return dueA < dueB ? -1 : 1
			return priority(a.priority) - priority(b.priority)
		})
		.slice(0, TASK_CAP)
}

/**
 * Depth-first walk of one tree root, files only, bounded by an mtime
 * floor. Dotfiles are skipped. Text files (≤ 64 KiB) ride their text so
 * the mention scan stays one pass.
 *
 * @param {FsPort} fs
 * @param {string} root
 * @param {string} rel
 * @param {number} floorMs
 * @param {(path: string, mtimeMs: number, text?: string) => void} visit
 */
function walkSince(fs, root, rel, floorMs, visit) {
	const base = rel === '' ? root : `${root}/${rel}`
	/** @type {ReturnType<FsPort['listEntries']>} */
	let entries
	try {
		entries = fs.listEntries(base)
	} catch {
		return
	}
	for (const entry of entries) {
		const path = rel === '' ? entry.name : `${rel}/${entry.name}`
		if (entry.dir) {
			walkSince(fs, root, path, floorMs, visit)
			continue
		}
		const stat = fs.stat(`${root}/${path}`)
		if (stat === null || stat.mtimeMs < floorMs) continue
		const bytes = fs.read(`${root}/${path}`)
		const text = bytes !== null && bytes.length <= 65536 ? new TextDecoder('utf8', { fatal: false }).decode(bytes) : undefined
		visit(path, stat.mtimeMs, text)
	}
}

/**
 * Read one file as text, honest absence on a miss.
 *
 * @param {FsPort} fs
 * @param {string} path
 * @returns {string | undefined}
 */
function readText(fs, path) {
	const bytes = fs.read(path)
	return bytes === null ? undefined : new TextDecoder('utf8', { fatal: false }).decode(bytes)
}

/**
 * @typedef {Object} TodayCollect
 * @property {string} date the edition date
 * @property {string} mode the baked posture mode (AD25)
 * @property {Record<string, { path: string, asOf?: string, text: string } | undefined>} views
 *   the context views — a missing view stays undefined (honest absence)
 * @property {{ theme?: { path: string, text: string }, projects: { name: string, note?: { path: string, text: string } }[], routines?: { path: string, text: string } }} ladder
 * @property {{ events: { scope: string, row: Record<string, string> }[], tasks: Record<string, string>[], scopes: string[] }} projections
 * @property {{ marks: { path: string, text: string }[], entries: { path: string, mtimeMs: number }[] }} journal
 * @property {{ stagedDrafts: number, pendingApprovals: number, openQuestions: number, marginByKind: Record<string, number>, annotations: number }} window
 * @property {{ project: string, days: number, active: boolean }[]} quiet
 * @property {{ project: string, note?: string, mentions: { path: string, text: string }[] }[]} deepSeek
 * @property {{ date: string, found: boolean, agenda: { label: string, onCalendar: boolean }[] }} yesterday
 * @property {{ queue: number, outstanding: number }} counters
 * @property {{ tree: string, path: string, mtimeMs: number, authored_by?: string }[]} items
 *   every file the collect read, with its trust-class tree (§3) — the
 *   exposure computation's input
 * @property {string[]} groundedPaths tree-relative paths behind the
 *   edition — the fallback draft's link-target ground (§7.4)
 */

/**
 * The today Phase-1 collect (§7.4): everything the edition composes from,
 * gathered read-only, deterministic, before any model invocation.
 *
 * @param {{ fs: FsPort, map: Record<string, string>, root: string, date: string, now?: Date, ledger?: Record<string, string | number>[], outstanding?: number, lookbackDays?: number }} env
 *   `map` is the working-root map (tree → host path, §3 — configuration,
 *   never discovery); `root` is the agent working root (the archive and
 *   the spool route live there)
 * @returns {TodayCollect}
 */
export function collectToday({ fs, map, root, date, now = new Date(), ledger = [], outstanding = 0, lookbackDays = QUIET_LOOKBACK_DAYS }) {
	const nowMs = now.getTime()
	const floorMs = nowMs - (lookbackDays + 1) * 86_400_000
	/** @type {TodayCollect['items']} */
	const items = []
	/** @type {Map<string, { mtimeMs: number, text?: string }>} */
	const mentions = new Map()
	const record = (tree, hostPath, path, mtimeMs, text) => {
		/** @type {{ tree: string, path: string, mtimeMs: number, authored_by?: string }} */
		const item = { tree, path, mtimeMs }
		items.push(item)
		mentions.set(path, { mtimeMs, text })
		return item
	}

	// The context views (§3 T-today): each present view carries its own
	// as-of stamp; an absent view is honest absence.
	/** @type {TodayCollect['views']} */
	const views = {}
	const contextRoot = map['context']
	for (const name of VIEWS) {
		if (contextRoot === undefined) break
		const bytes = fs.read(`${contextRoot}/${name}`)
		if (bytes === null) continue
		const text = new TextDecoder('utf8', { fatal: false }).decode(bytes)
		const stat = fs.stat(`${contextRoot}/${name}`)
		views[name] = { path: `sys/context/${name}`, asOf: asOfLine(text), text }
		record('context', `${contextRoot}/${name}`, `sys/context/${name}`, stat?.mtimeMs ?? nowMs)
	}
	// The posture mode bakes into the include header (AD25); an absent or
	// unparsable posture view degrades to the even `default` ordering.
	const postureMode = /^mode: (underway|anchored|ashore)\s*$/m.exec(views.posture?.text ?? '')
	const mode = postureMode === null ? 'default' : postureMode[1]

	// The goal ladder (AD25): the theme of the edition's year, the
	// declared current projects, the rhythm context. The year resolves
	// from the edition date and never substitutes another year's file.
	/** @type {TodayCollect['ladder']} */
	const ladder = { projects: [] }
	const notesRoot = map['notes']
	if (notesRoot !== undefined) {
		const themeText = readText(fs, `${notesRoot}/${date.slice(0, 4)} yearly theme.md`)
		if (themeText !== undefined) {
			const stat = fs.stat(`${notesRoot}/${date.slice(0, 4)} yearly theme.md`)
			ladder.theme = { path: `notes/${date.slice(0, 4)} yearly theme.md`, text: themeText }
			record('notes', `${notesRoot}/${date.slice(0, 4)} yearly theme.md`, `notes/${date.slice(0, 4)} yearly theme.md`, stat?.mtimeMs ?? nowMs, themeText)
		}
		const routinesText = readText(fs, `${notesRoot}/Routines.md`)
		if (routinesText !== undefined) {
			const stat = fs.stat(`${notesRoot}/Routines.md`)
			ladder.routines = { path: 'notes/Routines.md', text: routinesText }
			record('notes', `${notesRoot}/Routines.md`, 'notes/Routines.md', stat?.mtimeMs ?? nowMs, routinesText)
		}
		const startText = readText(fs, `${notesRoot}/Start.md`)
		if (startText !== undefined) {
			const stat = fs.stat(`${notesRoot}/Start.md`)
			record('notes', `${notesRoot}/Start.md`, 'notes/Start.md', stat?.mtimeMs ?? nowMs, startText)
			for (const project of declaredProjects(startText)) {
				/** @type {TodayCollect['ladder']['projects'][number]} */
				const entry = { name: project.name }
				// the deeper-seek set reads the declared note at its linked
				// target (AD25); a plain-name item falls back to the vault
				// convention `notes/<name>.md`
				const notePath = project.note ?? `notes/${project.name}.md`
				const noteText = readText(fs, `${notesRoot}/${notePath.replace(/^notes\//, '')}`)
				if (noteText !== undefined) {
					const noteStat = fs.stat(`${notesRoot}/${notePath.replace(/^notes\//, '')}`)
					entry.note = { path: notePath, text: noteText }
					record('notes', `${notesRoot}/${notePath.replace(/^notes\//, '')}`, notePath, noteStat?.mtimeMs ?? nowMs, noteText)
				}
				ladder.projects.push(entry)
			}
		}
	}

	// The projections (§3 T-today): the calendar and tasks indexes, per
	// mounted scope. A scope is a subdirectory carrying index.tsv.
	/** @type {{ scope: string, rows: Record<string, string>[] }[]} */
	const calendars = []
	/** @type {Record<string, string>[]} */
	const taskRows = []
	/** @type {string[]} */
	const projectionScopes = []
	for (const kind of ['cal', 'tasks']) {
		const treeRoot = map[kind]
		if (treeRoot === undefined) continue
		projectionScopes.push(kind)
		/** @type {ReturnType<FsPort['listEntries']>} */
		let scopes = []
		try {
			scopes = fs.listEntries(treeRoot).filter((entry) => entry.dir)
		} catch {
			continue
		}
		for (const scope of scopes) {
			const bytes = fs.read(`${treeRoot}/${scope.name}/index.tsv`)
			if (bytes === null) continue
			const text = new TextDecoder('utf8', { fatal: false }).decode(bytes)
			const stat = fs.stat(`${treeRoot}/${scope.name}/index.tsv`)
			const { rows } = parseTsv(text)
			record(kind, `${treeRoot}/${scope.name}/index.tsv`, `${kind}/${scope.name}/index.tsv`, stat?.mtimeMs ?? nowMs, text)
			if (kind === 'cal') calendars.push({ scope: scope.name, rows })
			else taskRows.push(...rows)
		}
	}
	const projections = {
		events: eventsForDate(calendars, date),
		tasks: selectTasks(taskRows, date),
		scopes: projectionScopes,
	}

	// The journal window and its marks (AD24): lines beginning `today:`
	// are the only user-signal channel; other lines are context.
	/** @type {TodayCollect['journal']} */
	const journal = { marks: [], entries: [] }
	if (notesRoot !== undefined) {
		walkSince(fs, `${notesRoot}/journal`, '', floorMs, (path, mtimeMs, text) => {
			journal.entries.push({ path: `notes/journal/${path}`, mtimeMs })
			const item = record('notes', `${notesRoot}/journal/${path}`, `notes/journal/${path}`, mtimeMs, text)
			if (text !== undefined) {
				for (const mark of journalMarks(text)) journal.marks.push({ path: item.path, text: mark })
			}
		})
	}

	// The annotation, margin, and draft windows (§7.4 window section):
	// the window's marginalia by kind (parsed from the sidecars — the M
	// records carry their authoring run for the PR6 scan), the staged
	// drafts, and the pending approvals.
	/** @type {Record<string, number>} */
	const marginByKind = {}
	let openQuestions = 0
	let annotationFiles = 0
	const annotationsRoot = map['annotations']
	if (annotationsRoot !== undefined) {
		walkSince(fs, annotationsRoot, '', floorMs, (path, mtimeMs, text) => {
			annotationFiles += 1
			record('annotations', `${annotationsRoot}/${path}`, `sys/annotations/${path}`, mtimeMs, text)
			if (text !== undefined && /kind: question/m.test(text)) openQuestions += 1
		})
	}
	const marginRoot = map['margin']
	if (marginRoot !== undefined) {
		walkSince(fs, marginRoot, '', floorMs, (path, mtimeMs, text) => {
			const item = record('margin', `${marginRoot}/${path}`, `sys/margin/${path}`, mtimeMs, text)
			if (text === undefined) return
			for (const rec of parseRecords(text)) {
				const kind = rec.kind ?? ''
				if (kind !== '') marginByKind[kind] = (marginByKind[kind] ?? 0) + 1
				if (rec.author === 'agent' && rec.run_id !== undefined) item.authored_by = rec.run_id
			}
		})
	}
	let stagedDrafts = 0
	let pendingApprovals = 0
	if (notesRoot !== undefined) {
		walkSince(fs, `${notesRoot}/drafts`, '', floorMs, (path, mtimeMs, text) => {
			stagedDrafts += 1
			if (path.startsWith('outbound-') && text !== undefined && /status: pending-approval/.test(text)) pendingApprovals += 1
			record('notes', `${notesRoot}/drafts/${path}`, `notes/drafts/${path}`, mtimeMs, text)
		})
	}

	// The quiet scan and the deeper seek (§7.4, AD25): a declared project
	// without window activity gets the quiet number; a major point — one
	// with activity — gets one level deeper into its declared note and
	// the entries that mention it.
	const projectNames = ladder.projects.map((p) => p.name)
	// the declaration itself is not activity: Start.md lists the projects,
	// so its text never counts as a mention — a quiet project is one whose
	// work surfaces and entries have gone quiet (§7.4, AD25)
	/** @type {Map<string, { mtimeMs: number, text?: string }>} */
	const mentionScan = new Map()
	for (const [path, entry] of mentions) {
		if (path === 'notes/Start.md') continue
		mentionScan.set(path, entry)
	}
	const quiet = quietScan(projectNames, mentionScan, nowMs, lookbackDays)
	/** @type {TodayCollect['deepSeek']} */
	const deepSeek = []
	for (const entry of quiet) {
		if (!entry.active) continue
		const declared = ladder.projects.find((p) => p.name === entry.project)
		/** @type {TodayCollect['deepSeek'][number]} */
		const seek = { project: entry.project, mentions: [] }
		if (declared?.note !== undefined) seek.note = declared.note.text.slice(0, 512)
		for (const [path, mention] of mentions) {
			if (mention.text === undefined || !mention.text.includes(entry.project)) continue
			if (path === declared?.note?.path) continue
			seek.mentions.push({ path, text: mention.text.slice(0, 256) })
			if (seek.mentions.length >= 3) break
		}
		deepSeek.push(seek)
	}

	// Yesterday's retrospection (AD24): yesterday's baked claims against
	// today's materialized truth — content against content, never
	// behavior. The comparison binds this edition only.
	const yesterdayDate = previousDate(date)
	/** @type {TodayCollect['yesterday']} */
	const yesterday = { date: yesterdayDate, found: false, agenda: [] }
	const yesterdayBytes = fs.read(`${root}/archive/today/${yesterdayDate}/data.txt`)
	if (yesterdayBytes !== null) {
		yesterday.found = true
		const parsed = parseInclude(new TextDecoder('utf8', { fatal: false }).decode(yesterdayBytes))
		const todayLabels = projections.events.map((e) => e.row.title ?? e.row.summary ?? e.row.label ?? '')
		for (const event of parsed.records.events ?? []) {
			if (event.kind !== undefined && event.kind !== 'agenda') continue
			const label = String(event.label ?? '')
			yesterday.agenda.push({ label, onCalendar: todayLabels.includes(label) })
		}
	}

	// The host-supplied counters (§3 T-today, §7.4 window section): queue
	// state from the agent's own route, the outstanding fetch entries
	// from the ledger bookkeeping.
	const counters = { queue: outstanding, outstanding: ledger.length }

	/** @type {string[]} */
	const groundedPaths = []
	for (const item of items) groundedPaths.push(item.path)

	return {
		date,
		mode,
		views,
		ladder,
		projections,
		journal,
		window: {
			stagedDrafts,
			pendingApprovals,
			openQuestions,
			marginByKind,
			annotations: annotationFiles,
		},
		quiet,
		deepSeek,
		yesterday,
		counters,
		items,
		groundedPaths,
	}
}

/**
 * Minimal recfile field reader for the window scans: `key: value` lines
 * grouped by blank-line separators — only what kind counting and the
 * M-taint scan need; the shared contract owns the full grammar.
 *
 * @param {string} text
 * @returns {Record<string, string>[]}
 */
function parseRecords(text) {
	/** @type {Record<string, string>[]} */
	const records = []
	/** @type {Record<string, string> | null} */
	let current = null
	for (const line of String(text).split('\n')) {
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
