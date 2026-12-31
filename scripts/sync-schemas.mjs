#!/usr/bin/env node
// Syncs schemas/*.json into SPEC.md's fenced json blocks, in order.
// Source of truth: schemas/. Run after editing a schema, then `npm test`
// (which asserts SPEC.md matches the files byte for byte).
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const order = ["common.json", "read.json", "list.json", "search.json", "margin_write.json", "draft_write.json", "fetch_enqueue.json", "outbound_stage.json", "edition_write.json", "run_tool.json"];
const files = readdirSync(join(root, "schemas")).sort((a, b) => order.indexOf(a) - order.indexOf(b));
if (files.join() !== order.join()) throw new Error(`schemas/ contents [${files}] do not match the expected set/order [${order}]`);
const contents = order.map((f) => readFileSync(join(root, "schemas", f), "utf8"));

const specPath = join(root, "SPEC.md");
const spec = readFileSync(specPath, "utf8");
const re = /```json\n([\s\S]*?)```/g;
let i = 0;
const out = spec.replace(re, (_m, _body) => {
  if (i >= contents.length) throw new Error("more fenced json blocks in SPEC.md than schema files");
  return "```json\n" + contents[i++] + "```";
});
if (i !== contents.length) throw new Error(`expected ${contents.length} fenced json blocks in SPEC.md, found ${i}`);
writeFileSync(specPath, out);
console.log(`synced ${i} schema blocks from schemas/ into SPEC.md`);
