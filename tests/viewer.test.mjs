// The built page, driven end to end in jsdom: start screen, opening a file,
// parsing, expanding classes, enumeration values, search and path finding.
// vis-network is swapped for tests/vis-network-stub.js, so these checks are
// about the tool's own logic, not the rendering library.

import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {JSDOM} from "jsdom";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadPage() {
  const vis = readFileSync(join(ROOT, "vendor", "vis-network.min.js"), "utf8");
  const stub = readFileSync(join(ROOT, "tests", "vis-network-stub.js"), "utf8");
  const html = readFileSync(join(ROOT, "index.html"), "utf8");
  assert.ok(html.includes(vis), "index.html inlines vendor/vis-network.min.js");
  const dom = new JSDOM(html.replace(vis, () => stub), {
    runScripts: "dangerously", pretendToBeVisual: true, url: "http://localhost/",
  });
  const errors = [];
  dom.window.addEventListener("error", (event) => errors.push(event.message));
  return {window: dom.window, doc: dom.window.document, errors};
}

async function openExample(name) {
  const page = loadPage();
  page.doc.querySelector(`[data-example="${name}"]`).click();
  await wait(50);
  return {...page, ov: page.window.ontovis};
}

const click = (ov, id) => ov.network.emit("click", {nodes: [id], edges: []});
const idOf = (ov, label) => ov.payload.classes.find((c) => c.label === label).id;

test("start screen is shown and the viewer waits for a file", () => {
  const {doc, window, errors} = loadPage();
  assert.equal(doc.getElementById("launch").hidden, false);
  assert.equal(window.ontovis, undefined);
  assert.equal(doc.querySelectorAll("[data-example]").length, 3);
  assert.deepEqual(errors, []);
});

test("an invalid file shows an error and stays on the start screen", async () => {
  const {doc, window} = loadPage();
  const file = new window.File(["this is { not turtle"], "broken.ttl", {type: "text/turtle"});
  const input = doc.getElementById("file-input");
  Object.defineProperty(input, "files", {value: [file], configurable: true});
  input.dispatchEvent(new window.Event("change"));
  await wait(150);
  assert.equal(doc.getElementById("launch").hidden, false);
  assert.match(doc.getElementById("launch-error").textContent, /broken\.ttl: .*valid Turtle\/RDF/s);
});

test("choosing a file parses it and opens the viewer", async () => {
  const {doc, window} = loadPage();
  const text = readFileSync(join(ROOT, "examples", "valuation.ttl"), "utf8");
  const input = doc.getElementById("file-input");
  Object.defineProperty(input, "files", {value: [new window.File([text], "valuation.ttl")], configurable: true});
  input.dispatchEvent(new window.Event("change"));
  await wait(200);
  assert.equal(doc.getElementById("launch").hidden, true);
  assert.equal(doc.getElementById("btn-open").hidden, false);
  const ov = window.ontovis;
  assert.equal(ov.nodes.length, 12);
  assert.ok(doc.getElementById("ontology-source").textContent.startsWith("valuation.ttl"));
});

test("clicking a class opens its attributes, clicking again closes them", async () => {
  const {ov} = await openExample("valuation");
  const company = idOf(ov, "Company");
  const before = [ov.nodes.length, ov.edges.length];
  click(ov, company);
  assert.ok(ov.nodes.get().some((n) => n.group === "attribute" && n.owner === company));
  for (let i = 0; i < 10; i++) { click(ov, company); click(ov, company); }
  click(ov, company);
  assert.deepEqual([ov.nodes.length, ov.edges.length], [...before]);
});

test("enumeration values open and close on click, in owl:oneOf order", async () => {
  const {ov, doc} = await openExample("research_catalogue_dcam");
  const status = idOf(ov, "Publication Status");
  const access = idOf(ov, "Access Level");
  const enums = () => ov.nodes.get().filter((n) => n.group === "enum");
  click(ov, status);
  assert.equal(enums().length, 5);
  assert.match(doc.getElementById("details").textContent, /Enumeration values.*Retracted/s);
  click(ov, status);
  assert.equal(enums().length, 0);
  click(ov, access);
  assert.deepEqual([...enums().map((n) => n.label)], ["Open", "Embargoed", "Restricted", "Closed"]);
});

test("DCAM domainIncludes / rangeIncludes give a connected graph", async () => {
  const {ov} = await openExample("research_catalogue_dcam");
  assert.equal(ov.payload.stats.objectRelations, 15);
  assert.equal(ov.payload.unattachedProperties.length, 0);
});

test("search groups results and path finding highlights a route", async () => {
  const {ov, doc, window} = await openExample("valuation");
  const search = doc.getElementById("search");
  search.value = "valuation";
  search.dispatchEvent(new window.Event("input"));
  await wait(200);
  const results = doc.getElementById("search-results").textContent;
  assert.match(results, /Classes/);
  assert.match(results, /Object properties/);

  doc.getElementById("path-source").value = idOf(ov, "Company");
  doc.getElementById("path-target").value = idOf(ov, "Valuation Method");
  doc.getElementById("btn-find").click();
  const chain = doc.getElementById("path-output").textContent;
  assert.match(chain, /hasValuation/);
  assert.match(chain, /usesMethod/);
  const highlighted = ov.edges.get().filter((e) => e.color && e.color.color === "#C0405E");
  assert.equal(highlighted.length, 2);
});

test("open all / close all", async () => {
  const {ov, doc} = await openExample("research_catalogue_dcam");
  const base = ov.nodes.length;
  doc.getElementById("btn-expand-all").click();
  assert.equal(ov.nodes.get().filter((n) => n.group === "enum").length, 9);
  doc.getElementById("btn-collapse-all").click();
  assert.equal(ov.nodes.length, base);
});
