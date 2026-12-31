// SPDX-License-Identifier: EUPL-1.2
// Tool field schemas (SPEC.md §6, S1–S5): loads schemas/*.json, resolves
// $refs, and validates composed tool calls before the harness stages
// anything. Zero-dependency draft-07 subset — exactly the keywords the
// nine spec schemas use.
//
// S1 is also a build check: assertAnchored() fails on a pattern without
// ^…$ anchors or one that does not compile under the u flag.

// @ts-check

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** @typedef {Record<string, any>} Schema */

/** The ten spec schemas, in the pinned order (schemas.test.js). */
export const SCHEMA_ORDER = [
	'common.json',
	'read.json',
	'list.json',
	'search.json',
	'margin_write.json',
	'draft_write.json',
	'fetch_enqueue.json',
	'outbound_stage.json',
	'edition_write.json',
	'run_tool.json',
]

/**
 * Resolve a $ref to its target node and the document that owns it —
 * internal refs ("#/$defs/x") resolve against the ref's own document,
 * cross-document refs against the target file, so a resolved subtree's own
 * internal refs stay in their owner: an internal ref inside common.json
 * never resolves against a caller's document.
 *
 * @param {string} ref
 * @param {Schema} doc
 * @param {Map<string, Schema>} schemas
 * @returns {{ node: Schema, doc: Schema }}
 */
function resolveRef(ref, doc, schemas) {
	const hash = ref.indexOf('#')
	const file = ref.slice(0, hash)
	const pointer = ref.slice(hash + 1)
	const target = file === '' ? doc : schemas.get(file)
	if (!target) throw new Error(`unresolvable $ref: ${ref}`)
	/** @type {any} */
	let node = target
	for (const seg of pointer.split('/').filter(Boolean)) {
		node = node?.[seg]
	}
	if (!node || typeof node !== 'object') throw new Error(`unresolvable $ref: ${ref}`)
	return { node: /** @type {Schema} */ (node), doc: target }
}

/**
 * Deep-resolve $refs into a plain schema tree.
 *
 * @param {unknown} schema
 * @param {Schema} doc
 * @param {Map<string, Schema>} schemas
 * @returns {unknown}
 */
export function deref(schema, doc, schemas) {
	if (Array.isArray(schema)) return schema.map((sub) => deref(sub, doc, schemas))
	if (!schema || typeof schema !== 'object') return schema
	if (typeof /** @type {Schema} */ (schema).$ref === 'string') {
		const resolved = resolveRef(/** @type {Schema} */ (schema).$ref, doc, schemas)
		return deref(resolved.node, resolved.doc, schemas)
	}
	/** @type {Schema} */
	const out = {}
	for (const [key, value] of Object.entries(schema)) {
		out[key] = value && typeof value === 'object' ? deref(value, doc, schemas) : value
	}
	return out
}

/**
 * Validate a value against a resolved schema. Returns the JSON-pointer
 * paths of every violation — honest reasons for a rejection, never
 * booleans. Empty list when valid.
 *
 * @param {Schema} schema
 * @param {unknown} value
 * @param {string} [path]
 * @returns {string[]}
 */
export function validate(schema, value, path = '') {
	/** @type {string[]} */
	const errors = []
	const fail = (message) => errors.push(path === '' ? message : `${path}: ${message}`)
	if (schema === true) return errors
	if (schema === false || schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
		fail('schema is not an object')
		return errors
	}
	if (Array.isArray(schema.allOf)) {
		for (const sub of schema.allOf) errors.push(...validate(sub, value, path))
	}
	if (Array.isArray(schema.anyOf) && !schema.anyOf.some((sub) => validate(sub, value, path).length === 0)) {
		fail('does not match any of anyOf')
	}
	if (schema.if) {
		const matches = validate(schema.if, value, path).length === 0
		if (matches && schema.then && validate(schema.then, value, path).length !== 0) {
			fail('violates the if/then condition')
		}
	}
	if (schema.not && validate(schema.not, value, path).length === 0) {
		fail('matches a forbidden not schema')
	}
	if (typeof schema.type === 'string') {
		switch (schema.type) {
			case 'string':
				if (typeof value !== 'string') fail('must be a string')
				break
			case 'integer':
				if (typeof value !== 'number' || !Number.isInteger(value)) fail('must be an integer')
				break
			case 'object':
				if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('must be an object')
				break
			case 'array':
				if (!Array.isArray(value)) fail('must be an array')
				break
		}
	}
	// draft-07 keywords bind by instance type, never by a declared type —
	// a subschema with only `pattern` still binds when the value is a string
	if (typeof value === 'string') {
		const text = value
		if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(text)) {
			fail(`does not match ${schema.pattern}`)
		}
		// string bounds count Unicode code points (§6 field bounds) —
		// multi-byte characters (Ø, ā) cannot fail a cap on bytes
		if (schema.minLength !== undefined && [...text].length < schema.minLength) {
			fail(`shorter than ${schema.minLength} code points`)
		}
		if (schema.maxLength !== undefined && [...text].length > schema.maxLength) {
			fail(`longer than ${schema.maxLength} code points`)
		}
	}
	if (typeof value === 'number' && Number.isInteger(value)) {
		if (schema.minimum !== undefined && value < schema.minimum) fail(`below ${schema.minimum}`)
		if (schema.maximum !== undefined && value > schema.maximum) fail(`above ${schema.maximum}`)
	}
	if (Array.isArray(value)) {
		if (schema.minItems !== undefined && value.length < schema.minItems) {
			fail(`fewer than ${schema.minItems} items`)
		}
		if (schema.maxItems !== undefined && value.length > schema.maxItems) {
			fail(`more than ${schema.maxItems} items`)
		}
		if (schema.uniqueItems === true) {
			const seen = new Set(value.map((item) => JSON.stringify(item)))
			if (seen.size !== value.length) fail('items are not unique')
		}
	}
	// object keywords apply by instance type (draft-07) — a bare `required`
	// with no type keyword still binds when the value is an object
	if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
		const record = /** @type {Record<string, unknown>} */ (value)
		const props = schema.properties ?? {}
		if (Array.isArray(schema.required)) {
			for (const key of schema.required) {
				if (!(key in record)) fail(`missing required key ${key}`)
			}
		}
		for (const [key, sub] of Object.entries(props)) {
			if (key in record) errors.push(...validate(sub, record[key], path === '' ? key : `${path}.${key}`))
		}
		if (schema.additionalProperties === false) {
			for (const key of Object.keys(record)) {
				if (!(key in props)) fail(`additional key ${key} is not allowed`)
			}
		}
	}
	if (Array.isArray(value)) {
		if (schema.items) {
			value.forEach((item, i) => errors.push(...validate(schema.items, item, `${path}/${i}`)))
		}
	}
	if (schema.const !== undefined && JSON.stringify(value) !== JSON.stringify(schema.const)) {
		fail('does not equal the const value')
	}
	if (Array.isArray(schema.enum) && !schema.enum.some((option) => JSON.stringify(option) === JSON.stringify(value))) {
		fail('is not one of the enum values')
	}
	return errors
}

/**
 * S1 (build check): every pattern is explicitly ^…$ and compiles under the
 * u flag. Throws with the offending pattern.
 *
 * @param {Schema[]} schemas
 */
export function assertAnchored(schemas) {
	let count = 0
	const walk = (node) => {
		if (!node || typeof node !== 'object') return
		if (Array.isArray(node)) return node.forEach(walk)
		for (const [key, value] of Object.entries(node)) {
			if (key === 'pattern' && typeof value === 'string') {
				count++
				if (!value.startsWith('^') || !value.endsWith('$')) {
					throw new Error(`pattern not anchored: ${value}`)
				}
				try {
					new RegExp(value, 'u')
				} catch {
					throw new Error(`pattern fails u-mode: ${value}`)
				}
			} else walk(value)
		}
	}
	schemas.forEach(walk)
	if (count < 20) throw new Error(`expected >= 20 patterns, found ${count}`)
}

/**
 * Load schemas/*.json in the pinned order, resolve $refs, and fail on an
 * unanchored pattern (S1). The harness validates every call before
 * composing (§6) — schema narrowing is defense in depth (S3): the mounts
 * remain the authority.
 *
 * @param {string} dir
 * @returns {{ ids: string[], compile: (id: string) => (value: unknown) => string[] }}
 */
export function loadSchemas(dir) {
	/** @type {Map<string, Schema>} */
	const raw = new Map()
	for (const name of SCHEMA_ORDER) {
		raw.set(name, JSON.parse(readFileSync(join(dir, name), 'utf8')))
	}
	assertAnchored([...raw.values()])
	/** @type {Map<string, Schema>} */
	const resolved = new Map()
	for (const [name, schema] of raw) resolved.set(name, deref(schema, schema, raw))
	/**
	 * @param {string} id
	 * @returns {(value: unknown) => string[]}
	 */
	function compile(id) {
		const schema = resolved.get(id)
		if (!schema) throw new Error(`unknown schema: ${id}`)
		return (value) => validate(schema, value)
	}
	return {
		ids: [...raw.keys()],
		compile,
		describe: (verbs) => describeVerbSurface(resolved, verbs.map((verb) => WIRE_NAMES[verb] ?? verb)),
	}
}

/** The toolbelt's camelCase verb names → the wire names the model emits. */
const WIRE_NAMES = {
	read: 'read',
	list: 'list',
	search: 'search',
	marginWrite: 'margin_write',
	draftWrite: 'draft_write',
	fetchEnqueue: 'fetch_enqueue',
	outboundStage: 'outbound_stage',
	editionWrite: 'edition_write',
	runTool: 'run_tool',
}

/**
 * The wire-verb → schema-id map (§6): the model emits the wire names; the
 * toolbelt resolves the camelCase twins.
 */
const WIRE_SCHEMAS = {
	read: 'read.json',
	list: 'list.json',
	search: 'search.json',
	margin_write: 'margin_write.json',
	draft_write: 'draft_write.json',
	fetch_enqueue: 'fetch_enqueue.json',
	outbound_stage: 'outbound_stage.json',
	edition_write: 'edition_write.json',
	run_tool: 'run_tool.json',
}

/**
 * The exact output shapes for the run's verb surface (§6, §7.5): rendered
 * mechanically from the field schemas — the same authority the first gate
 * enforces — so the model proposes against the real field names and
 * bounds instead of inventing them. Compact JSON, one entry per verb:
 * field → { type, enum?, maxLength?, one-line? }, required fields marked.
 *
 * @param {Map<string, Schema>} resolved the resolved schemas from loadSchemas
 * @param {string[]} verbs the profile's WIRE verb names (§3 PR2)
 * @returns {Record<string, unknown>}
 */
export function describeVerbSurface(resolved, verbs) {
	/** @type {Record<string, unknown>} */
	const out = {}
	for (const verb of verbs) {
		const id = WIRE_SCHEMAS[verb]
		const schema = resolved.get(id)
		if (schema === undefined || schema.type !== 'object') continue
		/** @type {Record<string, unknown>} */
		const fields = {}
		for (const [name, prop] of Object.entries(/** @type {any} */ (schema).properties ?? {})) {
			/** @type {Record<string, unknown>} */
			const field = {}
			field.type = Array.isArray(prop.type) ? prop.type.join('|') : prop.type ?? 'any'
			if (Array.isArray(prop.enum)) field.enum = prop.enum
			if (prop.maxLength !== undefined) field.maxLength = prop.maxLength
			if (prop.minimum !== undefined) field.minimum = prop.minimum
			if (prop.maximum !== undefined) field.maximum = prop.maximum
			if (prop.maxItems !== undefined) field.maxItems = prop.maxItems
			if (name === 'body' || name === 'content') field.note = 'single line: no embedded newlines'
			fields[name] = field
		}
		const required = /** @type {any} */ (schema).required ?? []
		out[verb] = { required, fields }
	}
	return out
}
