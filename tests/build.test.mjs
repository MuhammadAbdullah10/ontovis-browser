// index.html is generated: it must match what build.mjs produces now.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "../build.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("index.html is up to date with src/ (run `npm run build`)", () => {
  assert.equal(readFileSync(join(ROOT, "index.html"), "utf8"), build());
});

test("index.html is self-contained", () => {
  const html = readFileSync(join(ROOT, "index.html"), "utf8");
  assert.ok(html.includes("vis-network"), "vis-network is inlined");
  assert.ok(html.includes("var N3="), "N3.js is inlined");
  assert.ok(!/<script[^>]+src=/.test(html), "no external <script src>");
});
