import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[2] || ".";
const part = process.argv[3] || "all";
const load = (f) => import(pathToFileURL(resolve(root, "recommendations", f + ".mjs")));
const book = (title, tags = [], author = "A " + title, extra = {}) => ({ title, tags, author, ...extra });
const love = book("Orbit", ["space", "survival"], "Nova", {
  rating: "double_up",
  status: "read",
  purchased: "2025-04-01",
});
const down = book("Haunted", ["horror"], "Other", { rating: "down", status: "read" });
const related = book("Lunar", ["space", "survival"], "Nova");
const unrelated = book("Plains", ["west"]);
if (part === "all" || part === "identity") {
  const { key, eligible } = await load("identity");
  assert.equal(key(book("CAFÉ! ", [], "A. B.")), key(book("cafe", [], "a b")));
  assert.notEqual(key(book("Twin", [], "A")), key(book("Twin", [], "B")));
  const s = book("Sequel", [], "Z", { series: "X", number: 2 });
  assert.deepEqual(eligible([love, s, related, related], [love]), [related]);
  assert.deepEqual(
    eligible([s], [book("Start", [], "Z", { series: "X", number: 1, status: "read", rating: "up" })]),
    [s],
  );
}
if (part === "all" || part === "taste") {
  const { affinity } = await load("taste");
  const rate = (candidate, history) => affinity(candidate, history).score;
  assert.ok(rate(related, [love]) > rate(unrelated, [love]));
  assert.ok(rate(related, [love]) > rate(related, [{ ...love, rating: "up" }]));
  assert.ok(rate(book("Scary", ["horror"]), [down]) < rate(unrelated, [down]));
  assert.equal(affinity(related, [love, down]).because?.title, love.title);
  assert.equal(affinity(unrelated, [love, down]).because, null);
}
if (part === "all") {
  const { recommend } = await load("rank");
  const options = [love, related, ...Array.from({ length: 20 }, (_, i) => book("T" + i))];
  const orig = structuredClone(options);
  const result = recommend(options, [love, down]);
  assert.equal(result.length, 10);
  assert.equal(result[0].book.title, "Lunar");
  assert.equal(result[0].because.title, love.title);
  assert.equal(new Set(result.map((r) => r.book.title)).size, 10);
  assert.ok(!result.some((r) => r.book.title === "Orbit"));
  assert.deepEqual(options, orig);
  assert.deepEqual(recommend(options, [love, down]), result);
  assert.equal(recommend(options, [love], 3).length, 3);
  assert.ok(
    !recommend(options, [love, { ...related, status: "read", rating: "up" }]).some((r) => r.book.title === "Lunar"),
  );
}
console.log(part + " checks passed");
