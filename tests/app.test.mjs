import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { discoveryList } from "../library.mjs";
import { favoriteGenres, genreList, parseGenres } from "../recommendations/genres.mjs";
import { similarBooks } from "../recommendations/similar.mjs";
import { eligible, key } from "../recommendations/identity.mjs";
import { start } from "../server.mjs";
import { picks, topicsList } from "../recommendations/catalog.mjs";
import { bookList, searchRows } from "../recommendations/booklist.mjs";
import { affinity } from "../recommendations/taste.mjs";
import { createRanker } from "../recommendations/claude.mjs";
import { hasCovers, readerName, sampleLibrary } from "./sample.mjs";

async function fixture(t) {
  const { path: dbPath, remove } = sampleLibrary();
  const dir = dirname(dbPath);
  const db = new DatabaseSync(dbPath);
  let app;
  // Open Library, played by whatever a test puts in `answer`.
  const online = { asked: [], answer: () => assert.fail("Unplanned request") };
  const request = async (url) => {
    online.asked.push(String(url));
    return online.answer(String(url));
  };
  const restart = async () => {
    if (app) await new Promise((ok) => app.server.close(ok));
    const ranker = createRanker({
      configured: () => false,
      getKey: () => "",
      request: () => assert.fail("Unplanned API request"),
    });
    app = await start({ port: 0, dbPath, readerName, ranker, request });
  };
  t.after(async () => {
    if (app) await new Promise((ok) => app.server.close(ok));
    db.close();
    remove();
  });
  await restart();
  const get = async () => {
    const r = await fetch(app.url + "/api/shelf");
    assert.equal(r.status, 200);
    return r.json();
  };
  const initial = await get();
  const post = async (body, code = 200, headers = {}) => {
    const res = await fetch(app.url + "/api/books", {
      method: "POST",
      headers: { origin: app.url, "x-bookshelf": initial.token, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, code);
    return res.json();
  };
  return { db, dir, dbPath, initial, get, post, restart, online, url: app.url };
}
const review = { status: "read", rating: "up" };
const user = (db) => db.prepare("SELECT id FROM readers WHERE name=?").get(readerName).id;
const others = (db) =>
  db.prepare("SELECT * FROM reads WHERE reader_id<>? ORDER BY book_id,reader_id").all(user(db));
const count = (db) => db.prepare("SELECT count(*) AS n FROM books").get().n;
test("the discovery pool offers 100 different picks and replenishes them as reviews arrive", () => {
  const options = Array.from({ length: 125 }, (_, i) => ({
    id: "pick:" + i,
    title: "Story " + i,
    author: "Writer " + i,
    tags: ["mystery"],
  }));
  const custom = { id: "suggestion:1", title: "A family suggestion", author: "Someone", tags: [] };
  const history = [];
  const catalog = [...options, options[0], custom];
  for (let i = 0; i < 28; i++) {
    const list = discoveryList(catalog, history).map(({ book }) => book);
    assert.equal(list.length, Math.min(100, 126 - i));
    assert.equal(new Set(list.map(key)).size, list.length);
    assert.ok(list.includes(custom));
    assert.ok(!list.some((b) => history.some((h) => h.id === b.id)));
    history.push({ ...list[0], status: i % 2 ? "want" : "read", rating: i % 2 ? null : "up" });
  }
});
test("a book marked as read by mistake can be taken off the shelf", async (t) => {
  const { db, initial, post, get } = await fixture(t);
  const before = { books: count(db), others: others(db) };
  const { id: pick, title, author } = initial.recommendations[0];
  const { id } = (await post({ id: pick, ...review, finishWindow: "week" })).history.find((b) => b.title === title);
  const next = initial.recommendations[1];
  const saved = (await post({ id: next.id, status: "want" })).history.find((b) => b.title === next.title);
  for (const wrong of [saved.id, "book:999999", pick, undefined])
    await post({ id: wrong, status: "not_read" }, 409);
  await post({ id, status: "not_read", finishWindow: "week" }, 400);

  // The rating and dates go, and an unread catalog book can be recommended again.
  const after = await post({ id, status: "not_read" });
  assert(!after.history.some((b) => b.id === id));
  assert((await get()).recommendations.some((b) => b.id === pick));
  const bid = Number(id.slice(5));
  for (const table of ["reads", "shelf_local", "shelf_finishes"])
    assert.equal(
      db.prepare(`SELECT count(*) AS n FROM ${table} WHERE book_id=? AND reader_id=?`).get(bid, user(db)).n,
      0,
      table,
    );
  await post({ id, status: "not_read" }, 409);
  // The book's own record and everyone else's reading stay.
  assert(count(db) >= before.books && db.prepare("SELECT 1 FROM books WHERE id=?").get(bid));
  assert.deepEqual(others(db), before.others);
  // It can go back on the shelf later, as the same book.
  const again = (await post({ title, author, ...review })).history.find((b) => b.title === title);
  assert.equal(again.id, id);
  assert.equal(again.finishWindow, null);
});
test("a book he doesn't want to read moves to Nope and can come back", async (t) => {
  const { db, initial, post, get } = await fixture(t);
  const before = { others: others(db), rated: initial.history.filter((b) => b.rating).length };
  const [first, second] = initial.recommendations;
  const find = (shelf, book) => shelf.history.find((b) => b.title === book.title && b.author === book.author);
  const listed = (shelf, book) => shelf.recommendations.some((b) => b.id === book.id);

  // From Discover, and from Saved.
  let shelf = await post({ id: first.id, status: "nope" });
  const nope = find(shelf, first);
  assert.equal(nope.status, "nope");
  assert.equal(nope.rating, null);
  assert.equal(nope.canUnsave, false);
  assert(Array.isArray(nope.similar));
  assert(!listed(shelf, first));
  assert.equal(shelf.recommendations.length, initial.recommendations.length);
  const saved = find(await post({ id: second.id, status: "want" }), second);
  shelf = await post({ id: saved.id, status: "nope" });
  assert.equal(find(shelf, second).status, "nope");
  assert.equal(shelf.history.filter((b) => b.title === second.title).length, 1);
  assert(!listed(await get(), first) && !listed(await get(), second));

  // It isn't a rating, and only an unread book already in the app can be one.
  assert.equal(shelf.history.filter((b) => b.rating).length, before.rated);
  const read = initial.history.find((b) => b.status === "read");
  for (const [body, code] of [
    [{ id: read.id, status: "nope" }, 409],
    [{ id: nope.id, status: "nope" }, 409],
    [{ id: nope.id, status: "want" }, 409],
    [{ id: nope.id, status: "unsave" }, 409],
    [{ id: nope.id, status: "not_read" }, 409],
    [{ id: read.id, status: "unnope" }, 409],
    [{ title: "Anything", author: "Anyone", status: "nope" }, 400],
    [{ id: initial.recommendations[2].id, status: "nope", rating: "down" }, 400],
    [{ id: initial.recommendations[2].id, status: "nope", finishWindow: "week" }, 400],
  ])
    await post(body, code);
  assert.match((await post({ title: first.title, author: first.author, ...review }, 409)).error, /Open Nope/);

  // Changing his mind puts it back. So does reading it after all, which makes it an ordinary rating.
  shelf = await post({ id: nope.id, status: "unnope" });
  assert(listed(shelf, first) && !find(shelf, first));
  await post({ id: nope.id, status: "unnope" }, 409);
  shelf = await post({ id: saved.id, ...review });
  assert.equal(find(shelf, second).status, "read");
  assert.equal(find(shelf, second).rating, "up");
  assert.deepEqual(others(db), before.others);

  // A suggestion added by hand comes back as the same kind of suggestion.
  const idea = { title: "A Family Idea", author: "Someone Close" };
  shelf = await post({ ...idea, tags: ["space"], status: "suggest", reviewed: true });
  const suggestion = shelf.recommendations.find((b) => b.title === idea.title);
  const turned = find(await post({ id: suggestion.id, status: "nope" }), idea);
  assert.equal(turned.status, "nope");
  shelf = await post({ id: turned.id, status: "unnope" });
  assert.match(shelf.recommendations.find((b) => b.title === idea.title).id, /^suggestion:/);
});
test("the published catalog has enough distinct books and unique source records", () => {
  assert.ok(eligible(picks, []).length >= 100);
  assert.ok(picks.filter((b) => b.audience === "Young Adult").length >= 30);
  assert.ok(picks.every((b) => ["Young Adult", "Middle Grade"].includes(b.audience)));
  assert.equal(new Set(picks.map((p) => p.work)).size, picks.length);
  for (const p of picks) {
    assert.ok(p.description && p.tags.length);
    assert.match(p.work, /^OL\d+W$/);
  }
});
test("local pages expose only approved assets, same-origin saves and the selected reader", async (t) => {
  const { db, initial, url, dir, post } = await fixture(t);
  assert(!JSON.stringify(initial).includes(readerName));
  assert.equal(
    initial.history.length,
    db.prepare("SELECT count(*) as n FROM reads WHERE reader_id=?").get(user(db)).n,
  );
  assert.equal(existsSync(join(dir, ".backups")), false);
  for (const path of [
    "/books.db",
    "/data/",
    "/../settings.json",
    "/history-covers/999999.jpg",
    "/covers/../books.db",
    "/ratings-page/index.html",
  ])
    assert.equal((await fetch(url + path)).status, 404);
  assert.equal((await fetch(url + "/api/shelf", { headers: { Origin: "https://example.org" } })).status, 403);
  assert.equal((await fetch(url + "/")).status, 200);
  assert.deepEqual(Object.keys(initial.claude).sort(), ["message", "ranked", "status"]);
  assert.equal(initial.claude.status, "off");
  const rank = async (headers, body = {}) =>
    (
      await fetch(url + "/api/claude", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      })
    ).status;
  const valid = { origin: url, "x-bookshelf": initial.token };
  assert.equal(await rank({}), 403);
  assert.equal(await rank({ ...valid, origin: "https://example.org" }), 403);
  assert.equal(await rank({ ...valid, "x-bookshelf": "fake" }), 403);
  assert.equal(await rank(valid, { history: [] }), 400);
  assert.equal(await rank(valid, []), 400);
  assert.equal(await rank(valid), 503);
  // Covers are downloaded separately, so a fresh checkout has none.
  for (const pick of hasCovers ? picks : []) {
    const response = await fetch(url + pick.cover);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    await response.arrayBuffer();
  }
  const id = initial.recommendations[0].id;
  await post({ id, ...review }, 403, { origin: "https://example.org" });
  await post({ id, ...review }, 403, { "x-bookshelf": "wrong" });
  await post({ id, ...review, finished: "2026-02-31" }, 400);
  await post({ id, ...review, finished: "2999-11-01" }, 400);
  await post({ id, ...review, rating: "great" }, 400);
  await post({ id: "book:999999", ...review }, 404);
  await post({ id: "pick:bad", ...review }, 400);
  await post({ title: "  ", author: "Example", ...review }, 400);
  await post({ title: "Test", author: "Example", tags: ["unknown"], ...review }, 400);
  assert.equal((await (await fetch(url + "/api/shelf")).json()).history.length, initial.history.length);
});
test("rate and replace, restart, preserve other people, real dates and notes, reject duplicates", async (t) => {
  const { db, dir, initial, post, restart, get } = await fixture(t);
  const previous = others(db);
  const oldCount = count(db);
  const book = initial.recommendations[0];
  const updated = await post({ id: book.id, ...review, rating: "double_up", finished: "2024-02-29" });
  const after = updated.history.find((b) => b.id === updated.changed);
  assert.equal(after.title, book.title);
  assert.equal(after.finished, "2024-02-29");
  assert.equal(after.rating, "double_up");
  assert.equal(after.rated, initial.today);
  assert.equal(updated.recommendations.length, Math.min(100, eligible(picks, updated.history).length));
  assert(!updated.recommendations.some((b) => b.id === book.id));
  await post({ id: book.id, ...review }, 409);
  const backup = join(dir, ".backups");
  assert.equal(readdirSync(backup).length, 1);
  const snapshot = new DatabaseSync(join(backup, readdirSync(backup)[0]), { readOnly: true });
  assert.equal(count(snapshot), oldCount);
  assert.equal(snapshot.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  snapshot.close();
  const bid = Number(after.id.slice(5));
  db.prepare("UPDATE reads SET notes='Test notes' WHERE book_id=? AND reader_id=?").run(bid, user(db));
  const revised = await post({ id: after.id, ...review, rating: "down" });
  assert.equal(revised.history.find((b) => b.id === after.id).finished, "2024-02-29");
  assert.equal(
    db.prepare("SELECT notes FROM reads WHERE book_id=? AND reader_id=?").get(bid, user(db)).notes,
    "Test notes",
  );
  await post({ id: after.id, status: "want" }, 409);
  await restart();
  const restored = (await get()).history.find((b) => b.id === after.id);
  assert.equal(restored.rating, "down");
  assert.equal(restored.finished, "2024-02-29");
  assert.deepEqual(previous, others(db));
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
test("relative finishes survive a restart and rating edits without inventing dates", async (t) => {
  const { db, initial, post, restart, get } = await fixture(t);
  const original = others(db);
  const manual = { title: "Test the finish choices", author: "Sample Author", ...review };
  for (const finishWindow of ["tomorrow", "constructor", [], 0]) await post({ ...manual, finishWindow }, 400);
  await post({ ...manual, finished: "2025-06-01", finishWindow: "year" }, 400);
  await post({ ...manual, rating: null, status: "want", finishWindow: "week" }, 400);
  const created = await post({ ...manual, finishWindow: "week" });
  const id = created.changed;
  const entry = (state) => state.history.find((b) => b.id === id);
  assert.deepEqual(
    initial.finishWindows.map((w) => w.value),
    ["week", "month", "six_months", "year", "older"],
  );
  for (const { value } of initial.finishWindows) {
    const updated = entry(await post({ id, ...review, finishWindow: value }));
    assert.equal(updated.finishWindow, value);
    assert.equal(updated.finishAsOf, initial.today);
    assert.equal(updated.finished, null);
  }
  db.prepare("UPDATE shelf_finishes SET as_of='2025-01-02' WHERE reader_id=? AND book_id=?").run(
    user(db),
    Number(id.slice(5)),
  );
  const edited = entry(await post({ id, ...review, rating: "down" }));
  assert.equal(edited.finishAsOf, "2025-01-02");
  assert.equal(edited.finishWindow, "older");
  const cleared = entry(await post({ id, ...review, finishWindow: null }));
  assert.equal(cleared.finishWindow, null);
  assert.equal(cleared.finishAsOf, null);
  const pick = initial.recommendations[0];
  const rated = await post({ id: pick.id, ...review, finishWindow: "six_months" });
  await restart();
  const reloaded = (await get()).history.find((b) => b.id === rated.changed);
  assert.equal(reloaded.finishWindow, "six_months");
  assert.equal(reloaded.finished, null);
  assert.equal(reloaded.finishAsOf, initial.today);
  assert.deepEqual(others(db), original);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
test("a reported finish window outweighs purchase and review dates in recency scoring", () => {
  const candidate = { title: "New", author: "Writer", tags: ["space"] };
  const recent = {
    author: "A",
    tags: ["space"],
    ...review,
    finishWindow: "week",
    finishAsOf: "2025-06-01",
    purchased: "2018-01-01",
  };
  const older = { ...recent, author: "B", finishWindow: "year", purchased: "2025-06-01", rated: "2026-11-02" };
  assert.equal(affinity(candidate, [older, recent]).because, recent);
});
test("a book the family already owns is reused without changing purchase data", async (t) => {
  const { db, post } = await fixture(t);
  const original = db
    .prepare("SELECT * FROM books WHERE title=? AND author=?")
    .get("The Lion of Mars", "Jennifer L. Holm");
  // Set up the precondition on the disposable copy regardless of later ratings.
  db.prepare("DELETE FROM reads WHERE reader_id=? AND book_id=?").run(user(db), original.id);
  const n = count(db);
  const result = await post({ id: "pick:lion", status: "want" });
  assert.equal(count(db), n);
  assert.equal(result.changed, "book:" + original.id);
  assert.equal(result.history.find((b) => b.id === result.changed).rating, null);
  assert(!result.recommendations.some((b) => b.id === "pick:lion"));
  const undone = await post({ id: result.changed, status: "unsave" });
  assert(undone.recommendations.some((b) => b.id === "pick:lion"));
  await post({ id: "pick:lion", status: "want" });
  await post({ id: result.changed, ...review });
  await post({ id: result.changed, status: "unsave" }, 409);
  assert.deepEqual(db.prepare("SELECT * FROM books WHERE id=?").get(original.id), original);
});
test("a YA read leaves Discover and the next book points to its immediate predecessor", async (t) => {
  const { db, post, get } = await fixture(t);
  db.prepare("DELETE FROM reads WHERE reader_id=?").run(user(db));
  const state = await post({ id: "pick:testing", ...review });
  assert.equal(state.history.find((b) => b.id === state.changed).audience, "Young Adult");
  assert(!state.recommendations.some((b) => b.id === "pick:testing"));
  await post({ id: "pick:spacecase", ...review, rating: "double_up" });
  await post({ id: "pick:spaced-out", ...review });
  const next = (await get()).recommendations.find((b) => b.id === "pick:waste-of-space");
  assert.equal(next?.follows, "Spaced Out");
  assert(!next.similar.includes("Moon Base Alpha"));
});
test("every catalog book has one to three known genres", () => {
  for (const pick of picks) {
    assert.ok(pick.genres.length >= 1 && pick.genres.length <= 3);
    assert.ok(pick.genres.every((genre) => genreList.includes(genre)));
  }
  assert.throws(() => parseGenres(""));
  assert.throws(() => parseGenres("Fantasy,Unknown"));
  assert.throws(() => parseGenres("Fantasy,Fantasy"));
});
test("favorite genres come from the last two years, with one vote for a whole series", () => {
  const read = (id, genres, extra = {}) => ({
    id,
    genres,
    status: "read",
    rating: "up",
    finished: "2026-06-01",
    ...extra,
  });
  const saga = Array.from({ length: 20 }, (_, i) => read("s" + i, ["Fantasy"], { series: "Saga" }));
  const history = [
    ...saga,
    read("a", ["Mystery"], { rating: "double_up" }),
    read("b", ["Mystery"]),
    read("c", ["Spooky"], { finished: "2020-01-01", rating: "double_up" }),
    read("d", ["Funny"], { rating: "down" }),
    read("e", ["Animals"], { status: "want", rating: null }),
  ];
  assert.deepEqual(favoriteGenres(history, "2026-12-23"), ["Mystery"]);
  assert.deepEqual(favoriteGenres([...saga, read("a", ["Mystery"])], "2026-12-23"), ["Fantasy", "Mystery"]);
  assert.deepEqual(favoriteGenres([], "2026-12-23"), []);
});
test("similar books are ones the reader liked, with a series listed once and never the book's own series", () => {
  const book = { title: "New", author: "N", series: "Own", genres: ["Dystopian"], tags: ["society", "survival"] };
  const like = { ...book, status: "read", rating: "up", series: null };
  const history = [
    { ...like, id: "1", title: "Same series", author: "A", series: "Own" },
    { ...like, id: "2", title: "First", author: "B", series: "Club: One" },
    { ...like, id: "3", title: "Second", author: "B", series: "Club: Two" },
    { ...like, id: "4", title: "Alone", author: "C" },
    { ...like, id: "5", title: "Disliked", author: "D", rating: "down" },
    { ...like, id: "6", title: "Saved", author: "E", status: "want", rating: null },
    { ...like, id: "7", title: "Unrelated", author: "F", genres: ["Funny"], tags: ["humor"] },
  ];
  assert.deepEqual(similarBooks(book, history).toSorted(), ["Alone", "Club"]);
});
test("the shelf reports genres for every book and splits the filters into favorites and others", async (t) => {
  const { initial, post } = await fixture(t);
  const { favorites, others } = initial.genres;
  assert.deepEqual([...favorites, ...others].toSorted(), genreList);
  assert.ok(initial.recommendations.every((b) => b.genres.length && Array.isArray(b.similar) && !("reason" in b)));
  const added = await post({ ...review, title: "A Test Mystery", author: "Example", tags: ["mystery", "humor"] });
  assert.deepEqual(added.history.find((b) => b.id === added.changed).genres, ["Mystery", "Funny"]);
  const saved = await post({ id: initial.recommendations[0].id, status: "want" });
  const entry = saved.history.find((b) => b.id === saved.changed);
  assert.deepEqual(entry.genres, initial.recommendations[0].genres);
  assert.deepEqual(entry.similar, initial.recommendations[0].similar);
  assert.equal(entry.canUnsave, true);
});
test("personal suggestions require review and stay separate until selected", async (t) => {
  const { db, initial, post } = await fixture(t);
  const suggestion = { status: "suggest", title: "A Test on Mars", author: "M. Example", tags: ["space"] };
  const n = count(db);
  await post(suggestion, 400);
  const data = await post({ ...suggestion, reviewed: true });
  assert.equal(data.history.length, initial.history.length);
  assert.equal(count(db), n);
  const b = data.recommendations.find((b) => b.title === suggestion.title);
  assert.ok(b);
  assert.deepEqual(b.tags, ["space"]);
  await post({ ...suggestion, reviewed: true }, 409);
  const after = await post({ id: b.id, ...review });
  assert(!after.recommendations.some((book) => book.title === b.title));
  assert.equal(after.history.find((book) => book.id === after.changed).purchased, null);
  assert.equal(db.prepare("SELECT count(*) AS n FROM shelf_suggestions WHERE title=?").get(b.title).n, 0);
});
test("school books can be added once, with no invented dates", async (t) => {
  const { post } = await fixture(t);
  const manual = { ...review, title: "An Example!", author: "A Test", tags: ["mystery", "space"] };
  const state = await post(manual);
  const added = state.history.find((b) => b.id === state.changed);
  assert.equal(added.purchased, null);
  assert.equal(added.finished, null);
  assert.deepEqual(added.tags, manual.tags);
  await post({ ...manual, title: "An Example", author: "A. Test" }, 409);
  await post({ ...manual, author: "Other writer" });
});

test("the search list has thousands of different books that the shelf can describe", () => {
  assert(bookList.length > 4000);
  const catalog = new Set(picks.map(key));
  for (const book of bookList) {
    assert(!catalog.has(key(book)), book.title);
    assert(book.title.length <= 120 && book.author.length <= 80, book.title);
    assert(book.genres.length && book.genres.every((genre) => genreList.includes(genre)), book.title);
    assert(
      book.tags.every((tag) => topicsList.includes(tag)),
      book.title,
    );
    assert(book.number === null || (book.series && Number.isInteger(book.number) && book.number > 0), book.title);
  }
});

test("a book from the search list can be rated, saved or turned down like any other", async (t) => {
  const { db, get, post } = await fixture(t);
  const [first, second, third] = bookList.filter((book) => book.number);
  const saved = await post({ id: first.id, ...review, finishWindow: "week" });
  const entry = saved.history.find((book) => book.id === saved.changed);
  for (const field of ["title", "author", "series", "number", "audience"])
    assert.deepEqual(entry[field], first[field], field);
  // A cover saved on this computer comes first.
  if (!entry.cover.startsWith("/history-covers/")) assert.equal(entry.cover, first.cover);
  assert.deepEqual([entry.status, entry.rating, entry.finishWindow], ["read", "up", "week"]);
  assert(entry.genres.length > 0);
  // Adding it again, from the list or by hand, points to the one that's there.
  assert.match((await post({ id: first.id, ...review }, 409)).error, /Open My books/);
  await post({ title: first.title, author: first.author, ...review }, 409);
  assert.equal((await post({ id: entry.id, ...review, rating: "down" })).changed, entry.id);

  // Taking back a bookmark or a Nope leaves nothing behind. Discover never picks from this list.
  for (const [book, status, undo] of [
    [second, "want", "unsave"],
    [third, "nope", "unnope"],
  ]) {
    const { changed } = await post({ id: book.id, status });
    await post({ id: changed, status: undo });
    const shelf = await get();
    assert(!shelf.history.some((entry) => key(entry) === key(book)));
    assert(shelf.recommendations.every(({ id }) => id.startsWith("pick:")));
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM shelf_suggestions").get().n, 0);
  await post({ id: "list:OL0W", ...review }, 400);
});

test("the search list, its covers and online searches come through the bookshelf", async (t) => {
  const { initial, url, online } = await fixture(t);
  const list = await fetch(url + initial.bookList);
  assert.match(list.headers.get("cache-control"), /^private, .*immutable/);
  assert.equal(await list.text(), searchRows);
  assert.equal(JSON.parse(searchRows).length, picks.length + bookList.length);

  // Only covers in the list are fetched, by number.
  assert.equal((await fetch(url + "/list-covers/OL0W.jpg")).status, 404);
  assert.deepEqual(online.asked, []);
  const book = bookList.find(({ cover }) => cover);
  online.answer = () => new Response("a cover", { headers: { "Content-Type": "image/jpeg" } });
  for (const [path, size] of [
    [book.cover, "L"],
    [book.cover.replace(".jpg", "-small.jpg"), "M"],
  ]) {
    const cover = await fetch(url + path);
    assert.equal(await cover.text(), "a cover");
    assert.match(cover.headers.get("cache-control"), /^private/);
    assert.equal(
      online.asked.pop(),
      `https://covers.openlibrary.org/b/id/${book.coverId}-${size}.jpg?default=false`,
    );
  }
  online.answer = () => new Response("missing", { status: 404 });
  assert.equal((await fetch(url + book.cover)).status, 404);

  // Books that say they're for adults are left out. A children's classic with a romance in it isn't.
  const search = (words) => fetch(url + "/api/search?" + new URLSearchParams({ q: words }));
  online.answer = () =>
    Response.json({
      docs: [
        { title: "Harbor Lights", author_name: ["Jo Invented", "Someone"], first_publish_year: 2011 },
        { title: "Harbor Nights", author_name: ["Jo Invented"], subject: ["Contemporary Romance"] },
        { title: "Harbor Girls", author_name: ["Jo Invented"], subject: ["Romance", "Juvenile fiction"] },
        { title: "Harbor Heat", author_name: ["Jo Invented"], subject: ["Erotic fiction", "Young adult"] },
        { title: "Harbor Sights" },
      ],
    });
  assert.deepEqual(await (await search("harbor")).json(), {
    books: [
      { title: "Harbor Lights", author: "Jo Invented", year: 2011 },
      { title: "Harbor Girls", author: "Jo Invented", year: null },
    ],
  });
  assert.equal(new URL(online.asked.at(-1)).searchParams.get("q"), "harbor language:eng");
  const before = online.asked.length;
  assert.equal((await search(" h ")).status, 400);
  assert.equal(online.asked.length, before);
  online.answer = () => new Response("", { status: 503 });
  const failed = await search("harbor");
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /type the book in/);
});
