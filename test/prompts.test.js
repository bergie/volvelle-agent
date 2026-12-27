// Node tests for mechanical prompt selection (§7.5, AD16): one asset per
// family, chosen from the trigger's schema — never model-chosen.
//
// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadPrompts } from '../lib/prompts.js'

const dir = new URL('../prompts', import.meta.url).pathname

test('selection is mechanical from the trigger schema (AD16)', () => {
	const prompts = loadPrompts(dir)
	const review = prompts.select('agent/review')
	const ask = prompts.select('agent/ask')
	const briefing = prompts.select('agent/briefing')
	assert.ok(review !== null && review !== ask && review !== briefing, 'three distinct assets')
	assert.ok(ask !== null && briefing !== null)
	assert.match(review ?? '', /Triage the work order's items in order/)
	assert.match(ask ?? '', /Answer only from cited material/)
	assert.match(briefing ?? '', /Emit exactly one `draft_write`/)
})

test('each asset carries the §7.5 duties: caps restated, output shapes, conservative defaults', () => {
	const prompts = loadPrompts(dir)
	for (const schema of ['agent/review', 'agent/ask', 'agent/briefing']) {
		const asset = prompts.select(schema)
		assert.ok(asset !== null, `${schema} has its asset`)
		assert.match(asset, /enforce/, `${schema} restates the caps`)
		assert.match(asset, /Emit one JSON object per line/, `${schema} pins the output shape`)
	}
	// AA6: operating procedures, not philosophy
	assert.ok(!prompts.select('agent/review')?.match(/you are|philosophy|meaning of/))
})

test('a family whose asset is missing has no run, honestly', () => {
	const broken = loadPrompts('/nonexistent')
	assert.equal(broken.select('agent/review'), null)
	assert.equal(broken.select('agent/ask'), null)
	assert.equal(broken.select('agent/briefing'), null)
})
