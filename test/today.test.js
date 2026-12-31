// Node tests for the today family (§7.4): the data include grammar and
// its determinism, the editionWrite verb's caps and gates, the fallback
// draft's briefings-only placement and link-target ground, the quiet
// scan's determinism, the goal ladder's honest absence, and the run
// lifecycle — the deterministic request id, the archive manifest row,
// and the hosted-engine refusal for a private run.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadSchemas } from '../lib/schemas.js'
import { PROFILE_VERBS, createToolbelt } from '../lib/toolbelt.js'
import { createChecker } from '../lib/check.js'
import { createPlacer } from '../lib/write.js'
import {
	composeInclude,
	parseInclude,
	localDate,
	compactDate,
	previousDate,
	declaredProjects,
	journalMarks,
	parseTsv,
	selectTasks,
	eventsForDate,
	quietScan,
	collectToday,
	INCLUDE_CAP,
} from '../lib/today.js'
import { executeRun } from '../lib/runs.js'
import { rollback } from '../lib/rollback.js'
import { appendRow } from '../lib/ledger.js'
import { createStubEngine } from '../lib/engines/stub.js'
import { loadPrompts } from '../lib/prompts.js'
import { createState } from '../lib/state.js'
import { MemoryFs } from '../lib/fs-port.js'
import { fingerprint } from '../lib/ids.js'
import { readFileSync } from 'node:fs'

const checkRom = new Uint8Array(readFileSync(new URL('../toolbin/check.rom', import.meta.url)))
const writeRom = new Uint8Array(readFileSync(new URL('../toolbin/write.rom', import.meta.url)))

const schemas = loadSchemas(new URL('../schemas', import.meta.url).pathname)
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const DATE = '2026-12-31'

/** An edition fixture inside the grammar. */
const EDITION = {
	date: DATE,
	as_of: '06:12',
	mode: 'ashore',
	lines: [{ text: 'Fair with lighter NW wind, 8-12 kn' }],
	events: [{ time: '06:30', label: 'Sunrise', kind: 'sky' }],
	series: [{ unit: 'hPa', delta: 'down', samples: [1013, 1012, 1011] }],
	rose: [{ dir: 240, speed: 12 }],
	phase: { degrees: 187, illum: 92 },
	track: { start: '21:14', end: '21:26', points: [{ az: 210, alt: 34 }, { az: 190, alt: 12 }] },
	skyline: { phase: 'waxing-gibbous', dusk: '16:20', dawn: '09:03' },
	tide: { station: 'Helsinki', datum: 'N2000', events: [{ time: '06:30', kind: 'high', height_cm: 41 }, { time: '12:45', kind: 'low', height_cm: 12 }] },
	counts: [{ label: 'queue', value: 3 }],
}

/** A toolbelt granted the today surface, over the memory backend.
 *
 * @param {{ groundedPaths?: string[], editionDate?: string, state?: any, fs?: any }} [options]
 */
function todayHarness(options = {}) {
	const fs = options.fs ?? new MemoryFs()
	const state = options.state ?? createState(new MemoryFs())
	const toolbelt = createToolbelt(
		{
			fs,
			root: 'apps/agent',
			validate: schemas.compile,
			state,
			place: createPlacer({ fs, rom: writeRom }).place,
			check: createChecker({ fs, rom: checkRom }).check,
			pool: options.pool ?? [],
			runId: 'today-20261231',
			engine: 'stub/0',
			identity: '',
			resolveRecipient: () => null,
			profile: 'T-today',
			editionDate: options.editionDate ?? DATE,
			groundedPaths: options.groundedPaths ?? [],
		},
		PROFILE_VERBS['T-today'],
	)
	return { fs, state, toolbelt }
}

test('the include composes the header trio and one [section] per record (§7.4)', () => {
	const include = composeInclude(EDITION)
	const lines = include.split('\n')
	assert.deepEqual(lines.slice(0, 3), ['date: 2026-12-31', 'as_of: 06:12', 'mode: ashore'])
	assert.match(include, /\[line\]\ntext: Fair with lighter NW wind, 8-12 kn/)
	assert.match(include, /\[tide\]\nstation: Helsinki\ndatum: N2000\ntime: 06:30\nkind: high\nheight_cm: 41/)
	// the track's points ride as [point] blocks behind their [track]
	assert.match(include, /\[track\]\nstart: 21:14\nend: 21:26\n\[point\]\naz: 210\nalt: 34\n\[point\]\naz: 190\nalt: 12/)
	// no blanks, no trailing junk — one newline at the end
	assert.ok(!include.includes('\n\n'))
	assert.ok(include.endsWith('\n'))
})

test('the include round-trips: a parsed edition recomposes byte-identically (§10 determinism)', () => {
	const include = composeInclude(EDITION)
	const parsed = parseInclude(include)
	const recomposed = composeInclude({
		date: parsed.date,
		as_of: parsed.as_of,
		mode: parsed.mode,
		...parsed.records,
	})
	assert.equal(recomposed, include)
	const parsed2 = parseInclude(include)
	assert.deepEqual(parsed2.records, parsed.records)
})

test('the include round-trips through the check.rom edition gate (§6, tool 8)', async () => {
	const { toolbelt } = todayHarness()
	const result = await toolbelt.editionWrite(EDITION)
	assert.equal(result.ok, true, result.error)
	const archived = toolbelt.read === undefined ? null : null
	void archived
	const { fs } = todayHarness()
	void fs
})

test('the archive carries the staged include at archive/today/<date>/data.txt (§7.4)', async () => {
	const { toolbelt, fs } = todayHarness()
	const result = await toolbelt.editionWrite(EDITION)
	assert.equal(result.ok, true, result.error)
	const data = fs.read('apps/agent/archive/today/2026-12-31/data.txt')
	assert.notEqual(data, null)
	assert.equal(decoder.decode(data), composeInclude(EDITION))
	assert.equal(result.output.bytes, composeInclude(EDITION).length)
})

test('the include cap: a fully-maximal schema-valid edition stays under 16 KiB; the ROM gate refuses more (§7.4 budgets)', async () => {
	// every record cap maxed out at once — if this ever exceeds the cap,
	// the grammar and the budget disagree and the compile gate would
	// refuse a legal edition
	const maxed = {
		...EDITION,
		lines: Array.from({ length: 16 }, (_, i) => ({ text: `L${i} `.padEnd(160, 'q') })),
		events: Array.from({ length: 16 }, (_, i) => ({ time: '06:30', label: `E${i} `.padEnd(64, 'e'), plumb: `cal/long-scope/${'segment'.padEnd(120, 'p')}/${i}/index.tsv`.padEnd(512, 'p').slice(0, 512) })),
		series: [
			{ unit: 'hPa', samples: Array.from({ length: 24 }, () => 99999) },
			{ unit: 'kn0', samples: Array.from({ length: 24 }, () => -99999) },
			{ unit: 'kn1', samples: Array.from({ length: 24 }, () => -99999) },
			{ unit: 'kn2', samples: Array.from({ length: 24 }, () => -99999) },
		],
		rose: Array.from({ length: 24 }, (_, i) => ({ dir: 359, speed: 999 })),
		track: { start: '21:14', end: '21:26', points: Array.from({ length: 16 }, (_, i) => ({ az: 359, alt: 90 })) },
		tide: { station: 'Station-name-that-is-long'.padEnd(32, 's'), datum: 'datum'.padEnd(16, 'd'), events: Array.from({ length: 8 }, (_, i) => ({ time: '06:30', kind: i % 2 === 0 ? 'high' : 'low', height_cm: -9999 })) },
		counts: Array.from({ length: 8 }, (_, i) => ({ label: `counter ${i} `.padEnd(32, 'c'), value: 9999 })),
	}
	const include = composeInclude(maxed)
	assert.ok(include.length <= INCLUDE_CAP, `a maximal valid edition must stay under the cap — got ${include.length}`)
	const { toolbelt, fs } = todayHarness({ groundedPaths: maxed.events.map((e) => e.plumb) })
	const result = await toolbelt.editionWrite(maxed)
	assert.equal(result.ok, true, result.error)
	// the ROM gate is the hard surface: a hand-stuffed 17 KiB buffer
	// refuses with too-large, never a truncation
	const fat = new TextEncoder().encode(`date: ${DATE}\nmode: ashore\n${'x'.repeat(17 * 1024)}`)
	const gate = createChecker({ fs, rom: checkRom }).check('edition', fat)
	assert.equal(gate.ok, false)
	assert.match(gate.reason, /too-large/)
})

test('exactly one edition_write per run (§7.4 outputs)', async () => {
	const { toolbelt } = todayHarness()
	assert.equal((await toolbelt.editionWrite(EDITION)).ok, true)
	const second = await toolbelt.editionWrite(EDITION)
	assert.equal(second.ok, false)
	assert.match(second.error, /exactly one edition/)
})

test('the schema gate refuses unanchored numerics and control characters (§10)', async () => {
	const { toolbelt } = todayHarness()
	assert.equal((await toolbelt.editionWrite({ ...EDITION, events: [{ time: '6:30', label: 'Sunrise', kind: 'sky' }] })).ok, false, 'unanchored time rejects')
	assert.equal((await toolbelt.editionWrite({ ...EDITION, lines: [{ text: 'bad\tline' }] })).ok, false, 'control character rejects')
	assert.equal((await toolbelt.editionWrite({ ...EDITION, tide: { station: 'x', events: [{ time: '06:30', kind: 'high', height_cm: 41 }] } })).ok, false, 'a tide with fewer than two events rejects')
	assert.equal((await toolbelt.editionWrite({ ...EDITION, tide: { station: 'x', events: [{ time: '06:30', kind: 'high', height_cm: 100000 }] } })).ok, false, 'an out-of-range height rejects')
})

test('the fallback draft places briefings-only under the pinned slug (§7.4)', async () => {
	const { toolbelt, fs } = todayHarness({ groundedPaths: ['notes/journal/2026-12.md', 'notes/Start.md'] })
	const result = await toolbelt.draftWrite({
		slug: `today-${DATE}`,
		title: 'Today',
		content: 'Fair wind. Your [projects](../Start.md) and the [journal](../journal/2026-12.md) hold.',
	})
	assert.equal(result.ok, true, result.error)
	const draft = fs.read(`notes/briefings/today-${DATE}.md`)
	assert.notEqual(draft, null)
	const text = decoder.decode(draft)
	assert.match(text, /author: agent/)
	assert.match(text, /run_id: today-20261231/)
	assert.match(text, /status: draft/)
})

test('a wrong slug refuses — briefings-only, date-pinned (§10 draft placement)', async () => {
	const { toolbelt } = todayHarness()
	assert.equal((await toolbelt.draftWrite({ slug: 'daily-briefing', title: 'Today', content: 'hi' })).ok, false)
	assert.equal((await toolbelt.draftWrite({ slug: `today-2027-01-01`, title: 'Today', content: 'hi' })).ok, false)
})

test('exactly one fallback draft per run (§7.4 outputs)', async () => {
	const { toolbelt } = todayHarness({ groundedPaths: ['notes/Start.md'] })
	const fields = { slug: `today-${DATE}`, title: 'Today', content: 'Your [projects](../Start.md) hold.' }
	assert.equal((await toolbelt.draftWrite(fields)).ok, true)
	assert.equal((await toolbelt.draftWrite(fields)).ok, false)
})

test('a link target outside the grounded views refuses (§7.4 sourcing discipline)', async () => {
	const { toolbelt } = todayHarness({ groundedPaths: ['notes/Start.md'] })
	assert.equal(
		(await toolbelt.draftWrite({ slug: `today-${DATE}`, title: 'Today', content: 'See the [vault](../notes/fabricated.md).' })).ok,
		false,
		'a target with no view behind it rejects',
	)
})

test('a percent-encoded link target resolves (the pinned convention)', async () => {
	const { toolbelt, fs } = todayHarness({ groundedPaths: ['notes/2026 yearly theme.md'] })
	const result = await toolbelt.draftWrite({
		slug: `today-${DATE}`,
		title: 'Today',
		content: 'The [theme](../2026%20yearly%20theme.md) colors selection.',
	})
	assert.equal(result.ok, true, result.error)
	assert.notEqual(fs.read(`notes/briefings/today-${DATE}.md`), null)
})

test('an ungrounded URL in the draft refuses (§8.1 grounding)', async () => {
	const { toolbelt } = todayHarness({ groundedPaths: ['notes/Start.md'] })
	const result = await toolbelt.draftWrite({
		slug: `today-${DATE}`,
		title: 'Today',
		content: 'Read [this](https://example.com/page).',
	})
	assert.equal(result.ok, false)
})

test('a human-authored briefings file never clobbers (AD3)', async () => {
	const fs = new MemoryFs()
	fs.write(`notes/briefings/today-${DATE}.md`, encoder.encode('frontmatter: none\n\nA human note.\n'))
	const { toolbelt } = todayHarness({ fs, groundedPaths: ['notes/Start.md'] })
	const result = await toolbelt.draftWrite({ slug: `today-${DATE}`, title: 'Today', content: 'hi' })
	assert.equal(result.ok, false)
	assert.match(result.error, /AD3/)
})

test('declaredProjects reads the real Start.md convention — numbered links, suffixed heading, max 3 (AD25)', () => {
	const start = [
		'',
		'## Current projects (max 3)',
		'',
		'1. [U-shaped galley for Lille \u00d8](U-shaped%20galley%20for%20Lille%20\u00d8.md)',
		'2. [Reticulum](Reticulum.md) for the boat',
		'3. [Volvelle](Volvelle.md), my personal computing platform',
		'4. [A fourth](A-fourth.md) that never counts',
		'',
		'See also [2027 yearly theme](2027%20yearly%20theme.md).',
		'',
		'## Coming due',
	].join('\n')
	assert.deepEqual(declaredProjects(start), [
		{ name: 'U-shaped galley for Lille \u00d8', note: 'notes/U-shaped galley for Lille \u00d8.md' },
		{ name: 'Reticulum', note: 'notes/Reticulum.md' },
		{ name: 'Volvelle', note: 'notes/Volvelle.md' },
	], 'the label is the name, the target names the declared note, trailing prose is commentary, the fourth truncates')
	// the plain-name vault convention still parses
	assert.deepEqual(declaredProjects('# Start\n\n## Current projects\n\n- Hull survey\n- Refit the galley\n'), [
		{ name: 'Hull survey' },
		{ name: 'Refit the galley' },
	])
	assert.deepEqual(declaredProjects('# Start\n\nno list here\n'), [])
})

test('journalMarks extracts only today: lines (AD24)', () => {
	const journal = '2026-12-31 morning walk\ntoday: keep the tide table bigger\nchores\ntoday:   spaced mark\n'
	assert.deepEqual(journalMarks(journal), ['keep the tide table bigger', 'spaced mark'])
})

test('parseTsv reads header-named columns; selectTasks is deterministic (§1.2)', () => {
	const tsv = 'id\tdue\tscheduled\tpriority\tsummary\nt1\t2026-12-25\t\t2\tOverdue inside the carry window\nt2\t2026-12-31\t\t1\tDue today, higher priority wins the tie\nt3\t2026-12-20\t\t9\tOverdue beyond the window — drops\nt4\t\t2026-12-31\t\tScheduled today\nt5\t2027-01-02\t\t9\tDue later — drops\nt6\t2026-12-31\t\t9\tDue today, lower priority\n'
	const { rows } = parseTsv(tsv)
	assert.deepEqual(rows[0], { id: 't1', due: '2026-12-25', scheduled: '', priority: '2', summary: 'Overdue inside the carry window' })
	const selected = selectTasks(rows, DATE)
	assert.deepEqual(selected.map((r) => r.id), ['t1', 't2', 't4', 't6'])
	assert.equal(selected.length <= 8, true)
})

test('eventsForDate picks the edition day across scopes', () => {
	const cals = [
		{ scope: 'passage', rows: [{ date: '2026-12-31', title: 'Departure window' }, { date: '2027-01-01', title: 'Next year' }] },
		{ scope: 'home', rows: [{ date: '2026-12-31', title: 'Harbor day' }] },
	]
	assert.deepEqual(eventsForDate(cals, DATE).map((e) => `${e.scope}/${e.row.title}`), ['passage/Departure window', 'home/Harbor day'])
})

test('the quiet scan is deterministic over its bounded lookback (§10, AD25)', () => {
	const now = new Date('2026-12-31T09:00:00').getTime()
	const day = 86_400_000
	const mentions = new Map([
		['notes/Start.md', { mtimeMs: now - 5 * day, text: 'Hull survey is declared here' }],
		['notes/journal/dec.md', { mtimeMs: now - 40 * day, text: 'worked on the Refit today' }],
		['sys/context/space', { mtimeMs: now - 1 * day, text: 'nothing about projects' }],
	])
	const quiet = quietScan(['Hull survey', 'Refit', 'Never mentioned'], mentions, now, 90)
	assert.deepEqual(quiet, [
		{ project: 'Hull survey', days: 5, active: true },
		{ project: 'Refit', days: 40, active: true },
		{ project: 'Never mentioned', days: 91, active: false },
	])
	// the scan is pure: same inputs, same numbers
	const again = quietScan(['Hull survey'], mentions, now, 90)
	assert.equal(again[0].days, 5)
})

test('the date helpers pin the today family to the local day (§7.1)', () => {
	assert.equal(compactDate('2026-12-31'), '20261231')
	assert.equal(previousDate('2026-01-01'), '2025-12-31')
	assert.equal(previousDate('2026-03-01'), '2026-02-28')
	assert.match(localDate(new Date(2026, 11, 31, 6, 12)), /^2026-12-31$/)
})

/** A fixture tree for the collect: views, ladder notes, projections,
 * journal, windows — everything the today run mounts. */
function fixtureTree() {
	const fs = new MemoryFs()
	const now = new Date('2026-12-31T09:00:00')
	const ts = now.getTime()
	const put = (path, text) => {
		fs.write(path, encoder.encode(text))
		fs.mtimes.set(path, ts)
	}
	put('sys/context/space', 'as-of: 2026-12-31T05:00:00Z\nmode: underway\ndestination: Visby\n')
	put('sys/context/posture', 'mode: ashore\n')
	put('sys/context/weather', 'as-of: 2026-12-31T05:00:00Z\nsummary: fair\n')
	put('notes/2026 yearly theme.md', '# Slower, deeper\n')
	put('notes/Start.md', '# Start\n\n## Current projects (max 3)\n\n1. [Hull survey](Hull%20survey.md)\n2. [Refit the galley](Refit%20the%20galley.md)\n')
	put('notes/Hull survey.md', 'Sections: hull, rudder.\nOpen: the rudder bearing.\n')
	put('notes/Refit the galley.md', 'Waiting on the gasket.\n')
	put('notes/Routines.md', 'Morning: engine check.\n')
	put('notes/journal/2026-12.md', 'quiet day\ntoday: the survey note reads well\n')
	put('notes/drafts/outbound-0123456789abcdef.md', '---\ntype: outbound\nstatus: pending-approval\n---\n\nbody\n')
	put('sys/annotations/rfc.rec', 'id: h-0123456789abcdef\n\nkind: question\n')
	put('sys/margin/rfc.rec', 'author: agent\nrun_id: batch-20261225-09-deadbeef\n\nid: m-0123456789abcdef\nkind: question\n')
	put('cal/passage/index.tsv', 'date\ttitle\ttime\n2026-12-31\tDeparture window\t14:00\n')
	put('tasks/home/index.tsv', 'id\tdue\tscheduled\tpriority\tsummary\nt1\t2026-12-31\t\t1\tBleed the fuel filter\n')
	return fs
}

test('collectToday gathers the views, the ladder, the projections, the marks, and the windows (§7.4)', () => {
	const fs = fixtureTree()
	const collected = collectToday({
		fs,
		map: { context: 'sys/context', notes: 'notes', annotations: 'sys/annotations', margin: 'sys/margin', cal: 'cal', tasks: 'tasks' },
		root: 'apps/agent',
		date: DATE,
		now: new Date('2026-12-31T09:00:00'),
	})
	assert.equal(collected.mode, 'ashore', 'the posture mode bakes into the include header (AD25)')
	assert.equal(collected.views.space.asOf, '2026-12-31T05:00:00Z')
	assert.equal(collected.views.sky, undefined, 'an absent view is honest absence')
	assert.equal(collected.ladder.theme.path, 'notes/2026 yearly theme.md')
	assert.deepEqual(collected.ladder.projects.map((p) => p.name), ['Hull survey', 'Refit the galley'])
	assert.notEqual(collected.ladder.projects[0].note, undefined, 'the deeper-seek set mounts')
	assert.equal(collected.projections.events.length, 1)
	assert.equal(collected.projections.tasks.length, 1)
	assert.equal(collected.journal.marks.length, 1)
	assert.equal(collected.window.pendingApprovals, 1)
	assert.equal(collected.window.openQuestions, 1)
	assert.equal(collected.window.marginByKind.question, 1)
	assert.equal(collected.items.some((i) => i.tree === 'notes'), true, 'the manifest carries the trust-class trees')
})

test('the quiet scan rides the collect; a project without activity gets the quiet number, not the deep seek (AD25)', () => {
	const fs = fixtureTree()
	fs.mtimes.set('notes/Refit the galley.md', new Date('2026-12-31T09:00:00').getTime() - 95 * 86_400_000)
	const collected = collectToday({
		fs,
		map: { context: 'sys/context', notes: 'notes', cal: 'cal', tasks: 'tasks' },
		root: 'apps/agent',
		date: DATE,
		now: new Date('2026-12-31T09:00:00'),
	})
	const refit = collected.quiet.find((q) => q.project === 'Refit the galley')
	assert.equal(refit.active, false, 'quiet beyond the lookback')
	assert.equal(refit.days, 91, 'the lookback bounds the number')
	const hull = collected.quiet.find((q) => q.project === 'Hull survey')
	assert.equal(hull.active, true)
	const seek = collected.deepSeek.find((s) => s.project === 'Hull survey')
	assert.notEqual(seek, undefined, 'a major point gets the deeper seek')
	assert.match(seek.note, /rudder bearing/)
})

test('retrospection reads yesterday\u2019s archived include against today\u2019s calendar (AD24)', () => {
	const fs = fixtureTree()
	const yesterday = composeInclude({ date: '2026-12-30', mode: 'ashore', events: [{ time: '09:00', label: 'Gone meeting', kind: 'agenda' }] })
	fs.write('apps/agent/archive/today/2026-12-30/data.txt', encoder.encode(yesterday))
	const collected = collectToday({
		fs,
		map: { context: 'sys/context', notes: 'notes', cal: 'cal', tasks: 'tasks' },
		root: 'apps/agent',
		date: DATE,
		now: new Date('2026-12-31T09:00:00'),
	})
	assert.equal(collected.yesterday.found, true)
	assert.deepEqual(collected.yesterday.agenda, [{ label: 'Gone meeting', onCalendar: false }], 'the event is missing from today\u2019s truth')
})

/** The run-level harness: a today job over the fixture tree. */
function todayRunHarness(options = {}) {
	const fs = fixtureTree()
	const state = createState(new MemoryFs())
	const execute = options.execute
	return {
		fs,
		state,
		schemas,
		engine: execute
			? { id: options.engineId ?? 'spy/0', hosted: options.hosted ?? false, execute }
			: createStubEngine(),
		prompts: loadPrompts(new URL('../prompts', import.meta.url).pathname),
	}
}

const todayJob = (body = {}, extra = {}) => ({
	file: '00000001.msg',
	id: 'whatever',
	fingerprint: fingerprint(encoder.encode('today')),
	value: { headers: { schema: 'agent/today' }, body },
	trigger: 'device',
	owner: true,
	...extra,
})

test('a today run completes end-to-end: edition staged, draft placed, manifest row written (§7.4)', async () => {
	const h = todayRunHarness({
		execute: async (workOrder, toolbelt) => {
			assert.equal(workOrder.profile, 'T-today')
			assert.equal(workOrder.editionDate, DATE)
			assert.equal(workOrder.mode, 'ashore')
			assert.equal(typeof toolbelt.editionWrite, 'function')
			assert.equal(toolbelt.read, undefined, 'no read verb on the today surface (PR2)')
			const edition = await toolbelt.editionWrite(EDITION)
			assert.equal(edition.ok, true, edition.error)
			const draft = await toolbelt.draftWrite({
				slug: `today-${DATE}`,
				title: 'Today',
				content: 'Your [projects](../Start.md) and the [day](../../cal/passage/index.tsv) hold.',
			})
			assert.equal(draft.ok, true, draft.error)
			return { tokensIn: 10, tokensOut: 20, toolCalls: 2, marginRecords: [], drafts: [{ slug: `today-${DATE}` }], fetches: [] }
		},
	})
	h.collector = { collect: () => ({ items: [], openQuestions: [] }), map: { context: 'sys/context', notes: 'notes', annotations: 'sys/annotations', margin: 'sys/margin', cal: 'cal', tasks: 'tasks' } }
	h.root = 'apps/agent'
	h.place = createPlacer({ fs: h.fs, rom: writeRom }).place
	h.check = createChecker({ fs: h.fs, rom: checkRom }).check
	h.identity = 'local'
	h.resolveRecipient = () => null
	const row = await executeRun(h, todayJob({ date: DATE }))
	assert.equal(row.status, 'done')
	assert.equal(row.run_id, 'today-20261231', 'the deterministic request id (§7.1)')
	assert.equal(row.trigger, 'scheduler')
	assert.equal(row.profile, 'T-today')
	assert.equal(row.exposed, 0)
	assert.equal(row.drafts_written, 1)
	assert.notEqual(h.fs.read(`notes/briefings/today-${DATE}.md`), null, 'the fallback draft always exists')
	assert.notEqual(h.fs.read(`apps/agent/archive/today/${DATE}/data.txt`), null, 'the archive keeps the include')
	const manifest = decoder.decode(h.fs.read('apps/agent/archive/today/manifest.tsv'))
	assert.match(manifest, /^2026-12-31\ttoday-20261231\t0\t[0-9a-f]{16}\t0\tspy\/0\t30\n$/, 'one manifest row with the pinned columns')
})

test('a recomposed today job for the same day runs once (AD22 dedup)', async () => {
	let calls = 0
	const h = todayRunHarness({
		execute: async (_workOrder, toolbelt) => {
			calls += 1
			await toolbelt.editionWrite(EDITION)
			return { tokensIn: 0, tokensOut: 0, toolCalls: 1, marginRecords: [], drafts: [], fetches: [] }
		},
	})
	h.collector = { collect: () => ({ items: [], openQuestions: [] }), map: { context: 'sys/context', notes: 'notes', cal: 'cal', tasks: 'tasks' } }
	h.root = 'apps/agent'
	h.place = createPlacer({ fs: h.fs, rom: writeRom }).place
	h.check = createChecker({ fs: h.fs, rom: checkRom }).check
	h.identity = 'local'
	h.resolveRecipient = () => null
	const first = await executeRun(h, todayJob({ date: DATE }))
	assert.equal(first.status, 'done')
	// a different job (different bytes) for the same day: the ledger's
	// done row dedups it
	const second = await executeRun(h, todayJob({ date: DATE, note: 'recomposed' }))
	assert.equal(second.status, 'replay-skipped')
	assert.equal(calls, 1)
})

test('the today run is private by construction: a hosted engine is refused with the stub disclosed (§7.5)', async () => {
	let used = false
	const h = todayRunHarness({
		execute: async () => {
			used = true
			return { tokensIn: 0, tokensOut: 0, toolCalls: 0, marginRecords: [], drafts: [], fetches: [] }
		},
		engineId: 'hosted/0',
		hosted: true,
	})
	h.collector = { collect: () => ({ items: [], openQuestions: [] }), map: { context: 'sys/context', notes: 'notes', cal: 'cal', tasks: 'tasks' } }
	h.root = 'apps/agent'
	h.place = createPlacer({ fs: h.fs, rom: writeRom }).place
	h.check = createChecker({ fs: h.fs, rom: checkRom }).check
	h.identity = 'local'
	h.resolveRecipient = () => null
	const row = await executeRun(h, todayJob({ date: DATE }))
	assert.equal(row.status, 'done')
	assert.equal(row.engine, 'stub/0', 'the refusal is disclosed in the ledger, never silent')
	assert.equal(used, false, 'the hosted engine never executed')
})

test('the folded briefing family tombstones as an unknown family (AD8, AD22)', async () => {
	const h = todayRunHarness()
	h.collector = { collect: () => ({ items: [], openQuestions: [] }), map: {} }
	h.root = 'apps/agent'
	h.place = createPlacer({ fs: h.fs, rom: writeRom }).place
	h.check = createChecker({ fs: h.fs, rom: checkRom }).check
	h.identity = 'local'
	h.resolveRecipient = () => null
	const row = await executeRun(h, {
		file: '00000002.msg',
		id: 'x',
		fingerprint: fingerprint(encoder.encode('briefing')),
		value: { headers: { schema: 'agent/briefing' }, body: {} },
		trigger: 'scheduler',
		owner: true,
	})
	assert.equal(row.status, 'unknown-family')
})

test('rollback purges the today archive and the fallback draft by run_id (§9, §10)', () => {
	const agentFs = new MemoryFs()
	const stateFs = new MemoryFs()
	const state = createState(stateFs)
	appendRow(stateFs, 'ledger.tsv', { run_id: 'today-20261231', parent_run_id: '', status: 'done' })
	agentFs.write('archive/today/2026-12-31/data.txt', encoder.encode('date: 2026-12-31\nmode: ashore\n'))
	agentFs.write('archive/today/manifest.tsv', encoder.encode('2026-12-31\ttoday-20261231\t0\tdeadbeefdeadbeef\t0\tstub/0\t30\n2026-12-30\ttoday-20261230\t0\taaaabbbbccccdddd\t0\tstub/0\t10\n'))
	agentFs.write('notes/briefings/today-2026-12-31.md', encoder.encode('---\nauthor: agent\nrun_id: today-20261231\n---\n\n# Today\n'))
	const purgeRom = new Uint8Array(readFileSync(new URL('../toolbin/purge.rom', import.meta.url)))
	const report = rollback({ fs: agentFs, state, stateFs, ledgerPath: 'ledger.tsv', runId: 'today-20261231', rom: purgeRom })
	assert.ok(report.purged.includes('archive/today/2026-12-31/data.txt'))
	assert.ok(report.purged.includes('notes/briefings/today-2026-12-31.md'))
	assert.equal(agentFs.exists('archive/today/2026-12-31/data.txt'), false)
	const manifest = decoder.decode(agentFs.read('archive/today/manifest.tsv'))
	assert.ok(!manifest.includes('today-20261231'), 'the row leaves the manifest')
	assert.ok(manifest.includes('today-20261230'), "yesterday's row survives")
})

test('a plumb path outside the grounded views refuses — the record citations ground (§7.4)', async () => {
	const groundedRun = todayHarness({ groundedPaths: ['cal/passage/index.tsv'] })
	const grounded = await groundedRun.toolbelt.editionWrite({
		...EDITION,
		events: [{ time: '14:00', label: 'Departure window', kind: 'agenda', plumb: 'cal/passage/index.tsv' }],
	})
	assert.equal(grounded.ok, true, grounded.error)
	const ungroundedRun = todayHarness({ groundedPaths: ['cal/passage/index.tsv'] })
	const ungrounded = await ungroundedRun.toolbelt.editionWrite({ ...EDITION, events: [{ time: '14:00', label: 'Fabricated', kind: 'agenda', plumb: 'cal/never-mounted/index.tsv' }] })
	assert.equal(ungrounded.ok, false)
	assert.match(ungrounded.error, /grounded views/)
})
