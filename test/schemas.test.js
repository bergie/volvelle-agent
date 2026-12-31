import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const spec = readFileSync(join(root, "SPEC.md"), "utf8");

const specBlocks = [...spec.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);
const schemaFiles = readdirSync(join(root, "schemas")).sort((a, b) => {
  const order = ["common.json", "read.json", "list.json", "search.json", "margin_write.json", "draft_write.json", "fetch_enqueue.json", "outbound_stage.json", "edition_write.json", "run_tool.json"];
  return order.indexOf(a) - order.indexOf(b);
});

const expectedNames = ["common.json", "read.json", "list.json", "search.json", "margin_write.json", "draft_write.json", "fetch_enqueue.json", "outbound_stage.json", "edition_write.json", "run_tool.json"];
assert.deepEqual(schemaFiles, expectedNames, "schemas/ contains exactly the nine spec schemas");

const schemas = schemaFiles.map((f) => JSON.parse(readFileSync(join(root, "schemas", f), "utf8")));
const common = schemas[0].$defs;

test("SPEC.md json blocks match schemas/ byte for byte", () => {
  assert.equal(specBlocks.length, 10);
  schemaFiles.forEach((f, i) => {
    assert.equal(specBlocks[i], readFileSync(join(root, "schemas", f), "utf8"), `${f} diverges from SPEC.md`);
  });
});

test("every pattern is anchored (S1) and compiles under the u flag", () => {
  let count = 0;
  const walk = (o) => {
    if (typeof o === "string") return;
    if (Array.isArray(o)) return o.forEach(walk);
    for (const [k, v] of Object.entries(o)) {
      if (k === "pattern" && typeof v === "string") {
        count++;
        assert.ok(v.startsWith("^") && v.endsWith("$"), `pattern not anchored: ${v}`);
        assert.doesNotThrow(() => new RegExp(v, "u"), `pattern fails u-mode: ${v}`);
      } else walk(v);
    }
  };
  schemas.forEach(walk);
  assert.ok(count >= 20, `expected >= 20 patterns, found ${count}`);
});

const compile = (pattern) => new RegExp(pattern, "u");

test("line/multiline reject control, C1, LS/PS and bidi characters (S2)", () => {
  const line = compile(common.line.pattern);
  const multiline = compile(common.multiline.pattern);
  for (const ch of ["\n", "\r", "\t", "\0", "\u000b", "\u001f", "\u007f", "\u0085", "\u2028", "\u2029", "\u202E", "\u2066"]) {
    assert.ok(!line.test(ch), `line must reject ${JSON.stringify(ch)}`);
    if (ch !== "\n" && ch !== "\t") assert.ok(!multiline.test(ch), `multiline must reject ${JSON.stringify(ch)}`);
  }
  assert.ok(line.test("plain text ✓"), "line accepts plain text");
  assert.ok(multiline.test("para\nline\ttab"), "multiline accepts LF and TAB");
  assert.ok(!multiline.test("no\rCR"), "multiline rejects CR");
});

test("path fields reject traversal, empty segments and backslashes (S3)", () => {
  const read = schemas.find((s) => s.properties?.path).properties.path.pattern;
  const re = compile(read);
  assert.ok(re.test("notes/klubblogg.md"), "accepts normal path");
  assert.ok(re.test("var/cache/works.tsv"), "accepts var/cache file");
  for (const bad of ["notes/../factotum/keyring", "notes/./x", "notes//x", "notes/a\\b", "/notes/x"]) {
    assert.ok(!re.test(bad), `rejects ${bad}`);
  }
});

test("https_url rejects userinfo, IP hosts, localhost, non-443 ports, trailing dots", () => {
  const url = compile(common.https_url.pattern);
  for (const bad of ["https://user@evil.example/", "https://1.2.3.4/x", "https://localhost/x", "https://evil.example:8080/", "https://evil.com./x", "https://[::1]/"]) {
    assert.ok(!url.test(bad), `rejects ${bad}`);
  }
  assert.ok(url.test("https://example.com/deep/article?q=1"), "accepts normal url");
  assert.ok(url.test("https://example.com"), "accepts bare host");
  assert.equal(common.https_url.maxLength, 512, "url length cap is a schema keyword");
});

test("doi charset rejects probes; isbn13 rejects ISBN-10", () => {
  const doi = compile(common.work_uri.anyOf.find((a) => a.pattern?.startsWith("^doi")).pattern);
  for (const bad of ["doi:10.1234/a?b", "doi:10.1234/a%b", "doi:10.1234/a&b", 'doi:10.1234/a"b']) {
    assert.ok(!doi.test(bad), `rejects ${bad}`);
  }
  assert.ok(doi.test("doi:10.1234/zenodo.1234567"), "accepts real doi");
  const isbn = compile(common.work_uri.anyOf[0].pattern);
  assert.ok(isbn.test("urn:isbn:978-0-306-40615-7"), "accepts isbn13");
  assert.ok(!isbn.test("urn:isbn:0-306-40615-2"), "rejects isbn10");
});

test("citation accepts exactly the four templated forms", () => {
  const citation = common.citation.anyOf.map((a) => compile(a.pattern));
  const ok = (s) => citation.some((r) => r.test(s));
  assert.ok(ok("doi:10.1234/zenodo.1234567"), "doi citation");
  assert.ok(ok("urn:ietf:rfc:4838"), "rfc citation");
  assert.ok(ok("urn:isbn:978-0-306-40615-7"), "isbn citation");
  assert.ok(ok("arXiv:2401.12345v2"), "arxiv citation");
  for (const bad of ["https://evil.example/?d=secret", "work:le-guin/dispossessed", "arXiv:math.GT/0309136", "urn:isbn:0-306-40615-2"]) {
    assert.ok(!ok(bad), `citation must reject ${bad}`);
  }
});

test("target2 (xref) accepts UTF-8 vault names, rejects traversal", () => {
  const xrefAlts = common.xref.anyOf;
  const ok = (s) =>
    xrefAlts.some((a) => {
      if (a.$ref) {
        const def = a.$ref.split("/").pop();
        const defn = common[def];
        return defn.pattern ? compile(defn.pattern).test(s) : defn.anyOf.some((x) => x.pattern && compile(x.pattern).test(s));
      }
      return compile(a.pattern).test(s);
    });
  assert.ok(ok("notes/Lille Ø refit.md"), "accepts UTF-8 + spaces");
  assert.ok(ok("notes/Käyttöönotto.md"), "accepts Finnish");
  assert.ok(ok('work:bergie/rrcp-spec#"ephemeral relay nodes"'), "accepts work uri + fragment");
  assert.ok(!ok("notes/../secrets.md"), "rejects traversal");
});

test("fetch_enqueue takes exactly one of url or citation", () => {
  const fe = schemas.find((s) => s.properties?.citation);
  assert.deepEqual(fe.required, ["reason"]);
  const [cond1, cond2] = fe.allOf;
  assert.deepEqual(cond1.if.required, ["citation"]);
  assert.deepEqual(cond1.then.not.required, ["url"]);
  assert.deepEqual(cond2.if.not.required, ["citation"]);
  assert.deepEqual(cond2.then.required, ["url"]);
});
