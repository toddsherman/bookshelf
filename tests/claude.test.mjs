import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyOrder, createRanker, dailyLimit, pickCount, rankingFile } from "../recommendations/claude.mjs";
import { picks } from "../recommendations/catalog.mjs";
import { discoveryList } from "../library.mjs";

const read = {
  title: "The Shared Title",
  author: "Shared Writer",
  series: "Shared Series",
  number: 2,
  purchased: "2024-12-14",
  notes: "PRIVATE-NOTES",
  tags: ["space", "science"],
  status: "read",
  rating: "double_up",
};
const history = [read];
const other = [{ ...read, title: "Another Story" }];
const third = [{ ...read, title: "A Third Story" }];
const ids = (opts) => JSON.parse(opts.body).output_config.format.schema.properties.picks.items.properties.id.enum;
const answer = (list) => ({ picks: list.map((id, i) => ({ rank: i + 1, id })) });
// Pick the last 100 books in the catalog, in reverse, so the order differs from the local one.
const choose = (opts) => ids(opts).toReversed().slice(0, pickCount);
const send = (data, stop_reason = "end_turn") =>
  Response.json({
    stop_reason,
    usage: { input_tokens: 5 },
    content: [{ type: "text", text: JSON.stringify(data) }],
  });
const good = (opts) => send(answer(choose(opts)));
function fake(respond, { path, ...options } = {}) {
  const ranker = createRanker({
    configured: () => true,
    getKey: () => "FAKE-KEY",
    request: async (url, opts) => {
      ranker.calls++;
      return respond(opts, url);
    },
    storage: path ? rankingFile(path) : null,
    ...options,
  });
  ranker.calls = 0;
  return ranker;
}
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "claude-ranking-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "claude-ranking.json");
}

test("one request sends reviews with dates and the eligible catalog, and gets 100 picks back", async () => {
  const already = picks[0];
  const turnedDown = picks.find((b) => b.id !== already.id && !b.series);
  const shelf = [
    { ...read, finished: "2025-03-09" },
    { ...read, title: "A Window", series: null, finishWindow: "older", finishAsOf: "2026-12-01" },
    { ...read, title: "Bought Only", rating: "up" },
    { ...read, title: "Undated", purchased: null, rated: "2026-12-02", rating: "down" },
    { ...already, status: "read", rating: "up" },
    { ...read, title: "PRIVATE-BOOKMARK", status: "want", rating: null },
    { ...turnedDown, status: "nope", rating: null, rated: "2026-12-23" },
  ];
  const ranker = fake((opts, url) => {
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers["x-api-key"], "FAKE-KEY");
    assert.doesNotMatch(opts.body, /PRIVATE-|FAKE-KEY|suggestion:/);
    const body = JSON.parse(opts.body);
    assert.equal(body.model, "claude-sonnet-5-6");
    assert.match(body.system, /exactly 100 different books/);
    assert.match(body.system, /Never include a book with overtly sexual themes/);
    const lines = body.messages[0].content.split("\n");
    for (const line of [
      "The Shared Title by Shared Writer (Shared Series #2) | two thumbs up | finished 2025-03",
      "A Window by Shared Writer | two thumbs up | read about 2025-06",
      "Bought Only by Shared Writer (Shared Series #2) | one thumb up | bought 2024-12",
      "Undated by Shared Writer (Shared Series #2) | thumbs down | date unknown",
    ])
      assert(lines.includes(line), line);
    // Books he turned down are their own milder signal, not ratings, and can't be picked.
    const from = lines.indexOf("<turned_down>"),
      to = lines.indexOf("</turned_down>");
    assert.deepEqual(lines.slice(from + 2, to), [`${turnedDown.title} by ${turnedDown.author}`]);
    assert(from > lines.indexOf("</books_read>") && to < lines.indexOf("<catalog>"));
    assert(!ids(opts).includes(turnedDown.id.slice("pick:".length)));
    assert.match(body.system, /weaker than a thumbs down/);
    // A book he has read is in the history and can't be picked again.
    const slug = already.id.slice("pick:".length);
    assert(!lines.some((line) => line.startsWith(slug + " | ")));
    assert(!ids(opts).includes(slug));
    assert(ids(opts).length > pickCount);
    return good(opts);
  });
  assert.deepEqual(ranker.describe(shelf), { status: "due", ranked: false, message: null });
  assert.equal(ranker.order(), null);
  await Promise.all([ranker.refresh(shelf), ranker.refresh(shelf)]);
  await ranker.refresh(shelf);
  assert.equal(ranker.calls, 1);
  assert.deepEqual(ranker.describe(shelf), { status: "current", ranked: true, message: null });
  assert.equal(new Set(ranker.order()).size, pickCount);
  assert(ranker.order().every((id) => picks.some((b) => b.id === id)));
});

test("only a new or changed rating or Nope calls for another request", async () => {
  const ranker = fake(good);
  await ranker.refresh(history);
  const before = ranker.order();
  const status = (shelf) => ranker.describe(shelf).status;
  const extra = { ...read, title: "One More" };
  assert.equal(status([...history, { ...extra, status: "want", rating: null }]), "current");
  // Turning a book down counts too. Taking it back before Claude is asked costs nothing.
  const nope = { ...extra, status: "nope", rating: null, rated: "2026-12-23" };
  assert.equal(status([...history, nope]), "due");
  assert.equal(status(history), "current");
  assert.equal(status([{ ...read, finished: "2026-01-05" }]), "current");
  assert.equal(status([{ ...read, finishWindow: "week", finishAsOf: "2026-12-23" }]), "current");
  assert.equal(status([...history, extra]), "due");
  assert.equal(status([{ ...read, rating: "up" }]), "due");
  assert.deepEqual(ranker.describe(other), { status: "due", ranked: true, message: null });
  assert.equal(ranker.order(), before);
  await ranker.refresh([...history, extra]);
  assert.equal(status([extra, ...history]), "current");
  assert.equal(ranker.calls, 2);
  await ranker.refresh([...history, nope]);
  assert.equal(status([nope, ...history]), "current");
  assert.equal(status([{ ...nope, rated: "2026-12-24" }, ...history]), "current");
  assert.equal(status(history), "due");
  assert.equal(status([...history, { ...nope, status: "read", rating: "up" }]), "due");
  assert.equal(ranker.calls, 3);
});

test("Claude's picks lead, local books fill the gaps and family suggestions stay put", () => {
  const entry = (id) => ({ book: { id } });
  const local = ["a", "suggestion:88", "b", "c", "d"].map(entry);
  const order = (list) => applyOrder(local, list).map(({ book }) => book.id);
  assert.deepEqual(order(null), ["a", "suggestion:88", "b", "c", "d"]);
  assert.deepEqual(order(["d", "gone", "b"]), ["d", "suggestion:88", "b", "a", "c"]);
  const catalog = Array.from({ length: 130 }, (_, i) => ({
    id: "pick:" + i,
    title: "Story " + i,
    author: "Writer " + i,
    tags: ["mystery"],
  }));
  const custom = { id: "suggestion:1", title: "A family suggestion", author: "Someone", tags: [] };
  const chosen = catalog.slice(30).map((b) => b.id);
  const list = discoveryList([...catalog, custom], [], chosen).map(({ book }) => book.id);
  assert.equal(list.length, 100);
  assert(list.includes("suggestion:1"));
  assert.deepEqual(
    list.filter((id) => id !== "suggestion:1"),
    chosen.slice(0, 99),
  );
  // Bookmarking a pick leaves the rest in Claude's order and adds one local book at the end.
  const saved = [{ ...catalog[30], status: "want" }];
  const after = discoveryList(catalog, saved, chosen).map(({ book }) => book.id);
  assert.deepEqual(after.slice(0, 99), chosen.slice(1));
  assert.equal(after.length, 100);
});

test("a slightly short or repetitive list is kept, and unknown books are dropped", async () => {
  for (const [change, expected] of [
    [(list) => list.slice(0, 95), 95],
    [(list) => [...list.slice(0, 97), list[0], list[1], "not-in-the-catalog"], 97],
    [(list, all) => all, 100],
  ]) {
    const ranker = fake((opts) => send(answer(change(choose(opts), ids(opts)))));
    await ranker.refresh(history);
    assert.equal(ranker.order().length, expected);
    assert.equal(new Set(ranker.order()).size, expected);
  }
});

test("a saved ranking survives a restart, and a damaged file is replaced", async (t) => {
  const path = folder(t);
  const first = fake(good, { path });
  await first.refresh(history);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(path, "utf8"), /PRIVATE-|FAKE-KEY/);
  const second = fake(() => assert.fail("Unneeded request"), { path });
  assert.equal(second.describe(history).status, "current");
  assert.deepEqual(second.order(), first.order());
  t.mock.method(console, "error", () => {});
  for (const damaged of ["{", "null", '{"ranking":{"order":[5]},"requests":"no"}', '{"ranking":{"scores":{}}}']) {
    writeFileSync(path, damaged);
    const next = fake(good, { path });
    assert.deepEqual(next.describe(history), { status: "due", ranked: false, message: null });
    await next.refresh(history);
    assert.equal(next.describe(history).status, "current");
  }
});

test("a result that arrives after another rating is kept and a newer one becomes due", async () => {
  let finish;
  const ranker = fake((opts) => new Promise((resolve) => (finish = () => resolve(good(opts)))));
  const first = ranker.refresh(history);
  const second = ranker.refresh(other);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ranker.describe(history).status, "busy");
  finish();
  await Promise.all([first, second]);
  assert.equal(ranker.calls, 1);
  assert.deepEqual(ranker.describe(other), { status: "due", ranked: true, message: null });
});

test("no key, no evidence or too many requests in a day never makes a paid request", async (t) => {
  const path = folder(t);
  const unconfigured = fake(() => assert.fail("Unneeded request"), { configured: () => false, path });
  assert.equal(unconfigured.describe(history).status, "off");
  assert.match(unconfigured.describe(history).message, /Set Up Claude/);
  await assert.rejects(unconfigured.refresh(history), (e) => e.status === 503);
  const missing = fake(() => assert.fail("Unneeded request"), { getKey: () => "", path });
  await assert.rejects(missing.refresh(history), (e) => e.status === 503);
  assert.equal(missing.describe([]).status, "waiting");
  await assert.rejects(missing.refresh([]), (e) => e.status === 429);
  assert.equal(existsSync(path), false);

  let time = Date.parse("2026-12-23T09:00:00Z");
  const options = { path, now: () => time };
  let ranker = fake(good, options);
  for (let i = 0; i < dailyLimit; i++) {
    time += 60_000;
    await ranker.refresh(i % 2 ? other : history);
  }
  assert.equal(ranker.calls, dailyLimit);
  // The limit holds across a restart, and the last ranking stays in use.
  ranker = fake(good, options);
  const { status, ranked, message } = ranker.describe(third);
  assert.deepEqual([status, ranked], ["waiting", true]);
  assert.match(message, /limit/);
  await assert.rejects(ranker.refresh(third), (e) => e.status === 429);
  assert.equal(ranker.calls, 0);
  time += 24 * 60 * 60 * 1000;
  await ranker.refresh(third);
  assert.equal(ranker.calls, 1);
});

test("a bad or failed answer changes nothing, hides details and waits before trying again", async () => {
  for (const [respond, billed] of [
    [(opts) => send(answer(choose(opts).slice(0, 80))), true],
    [(opts) => send(answer(Array(100).fill(ids(opts)[0]))), true],
    [() => send({ picks: "all of them" }), true],
    [() => send(null), true],
    [(opts) => send(answer(choose(opts)), "max_tokens"), true],
    [(opts) => send(answer(choose(opts)), "refusal"), true],
    [(opts) => send(answer(choose(opts)), "schema_enforcement_failed"), true],
    [() => Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: "not json" }] }), true],
    [() => Response.json({}), true],
    [() => new Response("SECRET", { status: 429 }), false],
    [() => new Response("SECRET", { status: 500 }), false],
    [() => Promise.reject(Error("SECRET")), true],
  ]) {
    let time = Date.parse("2026-12-23T09:00:00Z");
    let broken = false;
    const ranker = fake((opts) => (broken ? respond(opts) : good(opts)), { now: () => time });
    await ranker.refresh(history);
    const before = ranker.order();
    broken = true;
    await assert.rejects(ranker.refresh(other), (e) => e.status >= 400 && !e.message.includes("SECRET"));
    assert.equal(ranker.order(), before);
    assert.equal(ranker.describe(history).status, "current");
    assert.equal(ranker.describe(other).status, "waiting");
    await assert.rejects(ranker.refresh(other));
    assert.equal(ranker.calls, 2);
    // Only requests Anthropic might bill count toward the daily limit.
    broken = false;
    let more = 0;
    for (;;) {
      time += 16 * 60_000;
      const next = more % 2 ? other : third;
      if (ranker.describe(next).status !== "due") break;
      await ranker.refresh(next);
      more++;
    }
    assert.equal(more, dailyLimit - (billed ? 2 : 1));
  }
});

test("a rejected key can be replaced without waiting", async () => {
  let status = 401;
  const ranker = fake((opts) => (status ? new Response("SECRET", { status }) : good(opts)));
  for (status of [401, 403])
    await assert.rejects(ranker.refresh(history), (e) => e.status === 503 && /Set Up Claude/.test(e.message));
  assert.equal(ranker.describe(history).status, "due");
  status = 0;
  await ranker.refresh(history);
  assert.equal(ranker.describe(history).status, "current");
});

test("the timeout aborts the provider request", async () => {
  let aborted = false;
  const ranker = fake(
    ({ signal }) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("timeout was not applied")), 1500);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          aborted = true;
          reject(signal.reason);
        });
      }),
    { timeoutMs: 10 },
  );
  await assert.rejects(ranker.refresh(history), (e) => e.status === 502);
  assert(aborted);
  assert.equal(ranker.order(), null);
});

test("a request another copy of the server started is left to finish, then given up on", async (t) => {
  const path = folder(t);
  let time = Date.parse("2026-12-23T09:00:00Z");
  const now = () => time;
  let finish;
  const first = fake((opts) => new Promise((resolve) => (finish = () => resolve(good(opts)))), { path, now });
  const working = first.refresh(history);
  await new Promise((resolve) => setImmediate(resolve));
  const second = fake(good, { path, now });
  assert.equal(second.describe(history).status, "busy");
  await second.refresh(history);
  assert.equal(second.calls, 0);
  time += 5 * 60_000;
  assert.equal(second.describe(history).status, "due");
  finish();
  await working;
  assert.equal(fake(good, { path, now }).describe(history).status, "current");
});

test("a failure is remembered across a restart", async (t) => {
  const path = folder(t);
  await assert.rejects(fake(() => new Response("SECRET", { status: 500 }), { path }).refresh(history));
  const next = fake(good, { path });
  assert.equal(next.describe(history).status, "waiting");
  assert.doesNotMatch(readFileSync(path, "utf8"), /SECRET/);
});
