import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const load = (file) => import(pathToFileURL(resolve(process.argv[2] || ".", "recommendations", file + ".mjs")));
const { eligible, key } = await load("identity"),
  { affinity } = await load("taste"),
  { recommend } = await load("rank");
const b = (title, extra = {}) => ({ title, author: "Writer " + title, tags: ["space"], ...extra });
const first = b("Earth!", {
  author: "A. B.",
  series: "Solar",
  number: 1,
  status: "read",
  rating: "double_up",
  finished: "2026-01-01",
});
const next = b("Moon", { author: "A. B.", series: "Solar", number: 2 });
const final = b("Mars", { author: "A. B.", series: "Solar", number: 3 });
const other = b("Earth!", { author: "C" });
assert.deepEqual(
  eligible([first, { ...first, title: "ÉARTH ", author: "ab" }, other, next, final, next], [first]),
  [other, next],
);
for (const mod of [{ status: "want" }, { status: "reading" }, { status: "nope", rating: null }, { rating: "down" }])
  assert.deepEqual(eligible([next, final], [{ ...first, ...mod }]), []);
const past = { ...first, finished: "2018-01-01", purchased: "2026-02-01", rated: "2026-02-01" };
const p = b("Explorer");
assert.equal(affinity(p, [past, first]).because, first);
assert.ok(affinity(p, Array(50).fill(past).concat(first)).score < 3 * affinity(p, [first]).score);
assert.equal(affinity(p, [{ ...first, rating: "down" }]).because, null);
// A Nope pulls similar books down, but less than a thumbs down. It never explains a pick, counts once
// per series and doesn't make his reading look older, however long ago that was.
const turned = b("Comet", { series: "Comets", status: "nope", rating: null, rated: "2026-12-23" });
const disliked = { ...turned, status: "read", rating: "down", finished: "2026-01-01" };
const liked = affinity(p, [first]).score;
const afterNope = affinity(p, [first, turned]).score;
assert.ok(afterNope < liked && afterNope > affinity(p, [first, disliked]).score);
assert.equal(affinity(p, [turned]).because, null);
assert.equal(affinity(p, [first, turned, { ...turned, title: "Comet 2" }]).score, afterNope);
assert.equal(affinity(b("Pirates", { tags: ["sea"] }), [first, turned]).score, 0);
assert.equal(liked - afterNope, 0.5);
const pool = Array.from({ length: 17 }, (_, i) => b("x" + i, i < 5 ? { author: "X" } : {}));
const seen = [first];
const snap = structuredClone([pool, seen]);
const rec = () => recommend(pool, seen);
const batch = rec();
assert.deepEqual(rec(), batch);
assert.deepEqual([pool, seen], snap);
assert.ok(batch.filter((x) => x.book.author === "X").length <= 2);
while (pool.length > seen.length - 1) {
  const old = rec();
  assert.equal(old.length, Math.min(10, pool.length + 1 - seen.length));
  assert.ok(old.every(({ book }) => !seen.some((p) => key(book) === key(p))));
  seen.push({ ...old[0].book, status: "read", rating: "up" });
}
assert.deepEqual(rec(), []);
console.log("Additional checks passed");
