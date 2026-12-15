// The parser must produce the payload the reference implementation produces.
//
// tests/fixtures/expected/*.json were recorded from the Python parser in
// https://github.com/MuhammadAbdullah10/ontology-visualiser, for each bundled
// example and an edge-case ontology, in Turtle, RDF/XML and N-Triples form.
// If you change the parser on purpose, re-record them there.

import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync, existsSync} from "node:fs";
import {createRequire} from "node:module";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const parser = require(join(ROOT, "src", "ontology-parser.js"));
const FIXTURES = join(ROOT, "tests", "fixtures");

/** Stable JSON with sorted keys, used as a sort key for lists of objects. */
function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}
const byCanonical = (a, b) => (canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0);

/** What defines the drawing, in an order-independent form. */
function comparable(payload) {
  return {
    title: payload.meta.title,
    warnings: payload.meta.warnings,
    stats: payload.stats,
    classes: payload.classes,
    relations: [...payload.relations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    search: [...payload.searchIndex].sort(byCanonical),
    unattached: payload.unattachedProperties,
  };
}

/** N-Triples has no prefixes, so CURIEs are compared loosely there. */
function stripCuries(value) {
  if (Array.isArray(value)) {
    value.forEach(stripCuries);
    if (value.length && value.every((v) => v && typeof v === "object" && !Array.isArray(v))) {
      value.sort(byCanonical);
    }
  } else if (value && typeof value === "object") {
    for (const key of Object.keys(value)) {
      if (key === "curie" || key === "range") value[key] = null;
      else stripCuries(value[key]);
    }
  }
  return value;
}

function inputPath(name) {
  const example = join(ROOT, "examples", name);
  return existsSync(example) ? example : join(FIXTURES, "inputs", name);
}

const cases = readdirSync(join(FIXTURES, "expected")).filter((f) => f.endsWith(".json")).sort();

for (const fixture of cases) {
  const input = fixture.replace(/\.json$/, "");
  test(`matches the reference parser: ${input}`, () => {
    const text = readFileSync(inputPath(input), "utf8");
    const actual = comparable(parser.parse(text, {sourceName: input}));
    const expected = JSON.parse(readFileSync(join(FIXTURES, "expected", fixture), "utf8"));
    expected.search = [...expected.search].sort(byCanonical);
    if (input.endsWith(".nt")) {
      stripCuries(actual);
      stripCuries(expected);
    }
    for (const key of Object.keys(expected)) {
      assert.deepEqual(actual[key], expected[key], `${input}: '${key}' differs`);
    }
  });
}

test("invalid input raises a readable OntologyParseError", () => {
  assert.throws(
    () => parser.parse("this is definitely not turtle {{{", {sourceName: "broken.ttl"}),
    (error) => error.name === "OntologyParseError" && /valid Turtle\/RDF/.test(error.message),
  );
});

test("a file with no classes parses to an empty graph, not an error", () => {
  const payload = parser.parse('@prefix ex: <http://example.org/> . ex:a ex:b "c" .');
  assert.equal(payload.stats.classes, 0);
  assert.equal(payload.classes.length, 0);
});
