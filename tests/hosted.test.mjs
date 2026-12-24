import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { openLibrary } from "../library.mjs";
import { attemptLimit, newAccess, sessionCookie, sessionLeft, shortestCode, tidyCode } from "../hosted/access.mjs";
import { oneReaderOnly, setCode, upload } from "../hosted/admin.mjs";
import { createSite } from "../hosted/site.mjs";
import { createStore } from "../hosted/store.mjs";
import { bookList, searchRows } from "../recommendations/booklist.mjs";
import { hasCovers, readerName, sampleLibrary } from "./sample.mjs";

const origin = "https://www.todd.sh";
const base = "/bookrecs/App";
const code = "purple otter lantern";
const { path: dbPath, remove } = sampleLibrary();
after(remove);

// Set TEST_DATABASE_URL, with the pg package available, to run everything on a real Postgres too.
const { TEST_DATABASE_URL: databaseUrl } = process.env;
let pool;
if (databaseUrl) {
  const pg = createRequire(import.meta.url)("pg");
  pool = new pg.Pool({ connectionString: databaseUrl });
  after(() => pool.end());
}
function memoryStore() {
  const rows = new Map();
  return () => ({
    read: async (...names) => names.map((name) => rows.get(name) ?? { version: 0, value: null }),
    async write(name, value, version) {
      if ((rows.get(name)?.version ?? 0) !== version) return false;
      rows.set(name, { version: version + 1, value });
      return true;
    },
  });
}
// Returns a function that opens the same data the way a second server would.
async function database() {
  if (!pool) return memoryStore();
  await pool.query("DROP TABLE IF EXISTS bookshelf");
  return () => createStore(async (text, values = []) => (await pool.query(text, values)).rows);
}

async function fixture({ ranker = { configured: () => false } } = {}) {
  const connect = await database();
  const store = connect();
  await upload(store, { dbPath, readerName });
  await setCode(store, code);
  const device = (options = ranker) => {
    const request = () => assert.fail("Unplanned request");
    const site = createSite({ store: connect(), origin, base, ranker: options, request });
    let cookie = "";
    let token = "";
    const get = (path = "", headers = {}) =>
      site(new Request(origin + base + path, { headers: { cookie, ...headers } }));
    const post = (path, body, headers = {}) =>
      site(
        new Request(origin + base + path, {
          method: "POST",
          headers: { origin, cookie, "content-type": "application/json", "x-bookshelf": token, ...headers },
          body: JSON.stringify(body),
        }),
      );
    return {
      site,
      get,
      post,
      async signIn(attempt = code) {
        const response = await post("/api/sign-in", { code: attempt });
        if (response.ok) {
          cookie = response.headers.get("set-cookie").split(";")[0];
          token = (await (await get("/api/shelf")).json()).token;
        }
        return response;
      },
      shelf: async () => (await get("/api/shelf")).json(),
    };
  };
  return { store, device };
}

test("without signing in, no book, cover or page code can be reached", async () => {
  const { device } = await fixture();
  const { get, post } = device();
  const page = await get();
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Secret code/);
  assert.match(html, /href="https:\/\/www\.todd\.sh\/">← todd\.sh<\/a>/);
  assert.doesNotMatch(html, /app\.js|\{\{/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(page.headers.get("x-robots-tag"), /noindex/);
  for (const path of [
    "/api/shelf",
    "/app.js",
    "/index.html",
    "/covers/pax.jpg",
    "/history-covers/1.jpg",
    "/book-list.json",
    bookList[0].cover,
    "/api/search?q=harbor",
    "/books.db",
    "/hosted/site.mjs",
  ])
    assert.equal((await get(path)).status, 401, path);
  for (const path of ["/api/books", "/api/claude"]) assert.equal((await post(path, {})).status, 401, path);
  for (const path of ["/icon-180.png", "/icon-512.png", "/icon.svg", "/style.css", "/sign-in.js"])
    assert.equal((await get(path)).status, 200, path);
  const manifest = await (await get("/manifest.webmanifest")).json();
  assert.equal(manifest.start_url, base);
  assert.equal(manifest.scope, base);
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.theme_color, "#f4f1ea");
  for (const { src } of manifest.icons) assert(src.startsWith(base + "/icon-"));
});

test("the reader's name appears nowhere in the app", async () => {
  const { device } = await fixture();
  const ipad = device();
  const nameless = async (path) => assert(!(await (await ipad.get(path)).text()).includes(readerName), path);
  for (const path of ["", "/sign-in.js", "/style.css", "/icon.svg", "/manifest.webmanifest"]) await nameless(path);
  await ipad.signIn("purple otter lantern");
  for (const path of ["", "/app.js", "/api/shelf", "/book-list.json"]) await nameless(path);
  assert.equal(await (await ipad.get((await ipad.shelf()).bookList)).text(), searchRows);
});

test("the code opens the bookshelf for a year, whatever its capitals and spaces", async () => {
  const { device } = await fixture();
  const ipad = device();
  assert.equal((await ipad.signIn("purple otter")).status, 401);
  const response = await ipad.signIn("  Purple otter  LANTERN ");
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie");
  for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=" + base, "Max-Age=31536000"])
    assert(cookie.includes("; " + part), part);
  const html = await (await ipad.get()).text();
  assert.match(html, /href="https:\/\/www\.todd\.sh\/">← todd\.sh<\/a>/);
  assert(html.includes(`src="${base}/app.js"`));
  assert((await (await ipad.get("/app.js")).text()).includes(`const base = "${base}";`));
  const shelf = await ipad.shelf();
  assert.equal(shelf.recommendations.length, 100);
  if (hasCovers) {
    const image = await ipad.get(shelf.recommendations[0].cover);
    assert.equal(image.headers.get("content-type"), "image/jpeg");
    assert.match(image.headers.get("cache-control"), /private/);
  }
  assert.equal((await ipad.get("/history-covers/999999.jpg")).status, 404);
});

test("forged, altered and expired sessions fail, and a new code signs everyone out", async () => {
  const { store, device } = await fixture();
  const ipad = device();
  await ipad.signIn();
  const access = JSON.parse((await store.read("access"))[0].value);
  const good = sessionCookie(access, base).split(";")[0];
  assert.equal((await device().get("/api/shelf", { cookie: "other=1; " + good })).status, 200);
  const later = good.replace(/=(\d+)\./, (_, time) => `=${Number(time) + 9}.`);
  const expired = sessionCookie(access, base, Date.now() - 366 * 24 * 60 * 60 * 1000).split(";")[0];
  const forged = sessionCookie(await newAccess(code), base).split(";")[0];
  for (const cookie of [later, expired, forged, "bookshelf=", "bookshelf=1.x", good.slice(0, -1)])
    assert.equal((await device().get("/api/shelf", { cookie })).status, 401, cookie);
  await setCode(store, "a different secret");
  assert.equal((await ipad.get("/api/shelf")).status, 401);
  assert.equal((await ipad.signIn()).status, 401);
  assert.equal((await ipad.signIn("a different secret")).status, 200);
  await assert.rejects(setCode(store, " x".repeat(shortestCode - 5) + "     "), /at least/);
});

test("a session renews itself in its second half", async () => {
  const { store, device } = await fixture();
  const access = JSON.parse((await store.read("access"))[0].value);
  const at = (days) => sessionCookie(access, base, Date.now() - days * 24 * 60 * 60 * 1000).split(";")[0];
  const renewed = async (cookie) => (await device().get("/api/shelf", { cookie })).headers.get("set-cookie");
  assert.equal(await renewed(at(100)), null);
  assert(sessionLeft(access, (await renewed(at(300))).split(";")[0]) > 360 * 24 * 60 * 60);
});

test("guessing is limited, even when guesses arrive together", async (t) => {
  const { device } = await fixture();
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const burst = await Promise.all(Array.from({ length: 30 }, () => device().signIn("wrong wrong wrong")));
  assert(burst.every(({ status }) => [401, 409, 429].includes(status)));
  assert(burst.filter(({ status }) => status === 401).length <= attemptLimit);
  for (let i = 0; i < attemptLimit; i++) await device().signIn("wrong wrong wrong");
  assert.equal((await device().signIn()).status, 429);
  time += 16 * 60_000;
  assert.equal((await device().signIn()).status, 200);
});

test("other sites can't sign in or save, and other addresses lead to the app", async () => {
  const { device } = await fixture();
  const ipad = device();
  await ipad.signIn();
  const { recommendations } = await ipad.shelf();
  const body = { id: recommendations[0].id, status: "want" };
  for (const from of ["https://example.org", "https://bookshelf.example", "null"]) {
    assert.equal((await ipad.post("/api/books", body, { origin: from })).status, 403);
    assert.equal((await ipad.post("/api/sign-in", { code }, { origin: from })).status, 403);
  }
  assert.equal((await ipad.post("/api/books", body, { "x-bookshelf": "wrong" })).status, 403);
  assert.equal((await ipad.post("/api/sign-in", { code: "x".repeat(2000) })).status, 413);
  for (const address of ["/", "/api", "/bookrecs", "/bookrecs/Apple", "/api/index.mjs"]) {
    const response = await ipad.site(new Request("https://bookshelf.example" + address));
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("location"), origin + base);
  }
});

test("saves last, and two devices saving at once both keep their change", async () => {
  const { device } = await fixture();
  const devices = [device(), device(), device()];
  for (const each of devices) await each.signIn();
  const [first, second, third] = (await devices[0].shelf()).recommendations;
  const saves = await Promise.all([
    devices[0].post("/api/books", { id: first.id, status: "read", rating: "double_up", finishWindow: "week" }),
    devices[1].post("/api/books", { id: second.id, status: "want" }),
    devices[2].post("/api/books", { id: third.id, status: "read", rating: "down" }),
  ]);
  assert.deepEqual(
    saves.map(({ status }) => status),
    [200, 200, 200],
  );
  const fresh = device();
  await fresh.signIn();
  const { history } = await fresh.shelf();
  const find = ({ title }) => history.find((b) => b.title === title);
  assert.deepEqual([find(first).rating, find(first).finishWindow], ["double_up", "week"]);
  assert.equal(find(second).status, "want");
  assert.equal(find(third).rating, "down");
  assert.equal((await fresh.post("/api/books", { id: first.id, status: "read", rating: "up" })).status, 409);
});

test("one device's request to Claude serves them all", async () => {
  let calls = 0;
  let finish;
  const { device } = await fixture({
    ranker: {
      configured: () => true,
      getKey: () => "FAKE-KEY",
      async request(url, { body }) {
        calls++;
        assert(!body.includes(readerName));
        const { id } = JSON.parse(body).output_config.format.schema.properties.picks.items.properties;
        await new Promise((resolve) => (finish = resolve));
        const list = id.enum.toReversed().slice(0, 100);
        const text = JSON.stringify({ picks: list.map((id, i) => ({ rank: i + 1, id })) });
        return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text }] });
      },
    },
  });
  const [ipad, phone] = [device(), device()];
  await ipad.signIn();
  await phone.signIn();
  assert.equal((await ipad.shelf()).claude.status, "due");
  const asked = ipad.post("/api/claude", {});
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await phone.shelf()).claude.status, "busy");
  assert.equal((await phone.post("/api/claude", {})).status, 200);
  finish();
  assert.equal((await asked).status, 200);
  assert.equal(calls, 1);
  const { claude, recommendations } = await phone.shelf();
  assert.deepEqual(claude, { status: "current", ranked: true, message: null });
  assert(recommendations[0].id > recommendations[90].id);
});

test("only one person's reading goes online, with the same shelf and picks", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bookshelf-only-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const copy = join(dir, "copy.db");
  oneReaderOnly(dbPath, copy, readerName);
  const [full, small] = [openLibrary(dbPath, () => null, readerName), openLibrary(copy)];
  assert.deepEqual(small.shelf(), full.shelf());
  full.close();
  small.close();
  const db = new DatabaseSync(copy, { readOnly: true });
  const source = new DatabaseSync(dbPath, { readOnly: true });
  const count = (from, sql) => from.prepare(`SELECT count(*) AS n FROM ${sql}`).get().n;
  assert.equal(count(db, "readers"), 1);
  assert.equal(count(db, "books"), count(db, "reads"));
  assert(count(source, "books WHERE full_title IS NOT NULL AND notes IS NOT NULL") > 0);
  assert.equal(count(db, "reads WHERE notes IS NOT NULL"), 0);
  assert.equal(count(db, "books WHERE full_title IS NOT NULL OR order_date IS NOT NULL OR notes IS NOT NULL"), 0);
  assert(count(source, "books") > count(db, "books"));
  db.close();
  source.close();
});

test("an upload never replaces online books by accident", async () => {
  const { store } = await fixture();
  await assert.rejects(upload(store, { dbPath, readerName }), /already has books/);
  await upload(store, { dbPath, readerName, replace: true });
  assert.equal(tidyCode(" Ａ  b "), "a b");
});
