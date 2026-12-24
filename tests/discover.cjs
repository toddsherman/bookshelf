// Optional UI check. Run with Playwright and Chrome available on the test machine.
const { chromium } = require("playwright");
const { DatabaseSync } = require("node:sqlite");
const assert = require("node:assert/strict");
const test = require("node:test");

test("Discover displays 100 picks in one list and keeps the current row after a review or bookmark", async (t) => {
  const { start } = await import("../server.mjs");
  const { hasCovers, readerName, sampleLibrary } = await import("./sample.mjs");
  const { path: dbPath, remove } = sampleLibrary();
  let browser, server;
  t.after(async () => {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    remove();
  });
  // Start with nothing read, so every pick is available.
  const library = new DatabaseSync(dbPath);
  library.prepare("DELETE FROM reads WHERE reader_id=(SELECT id FROM readers WHERE name=?)").run(readerName);
  library.close();
  const { createRanker } = await import("../recommendations/claude.mjs");
  let calls = 0;
  let enabled = false;
  let clock = 0;
  let release;
  const ranker = createRanker({
    configured: () => enabled,
    getKey: () => (enabled ? "test-key" : ""),
    now: () => Date.now() + clock,
    request: async (_url, { body }) => {
      calls++;
      if (calls === 1) return new Response(null, { status: 429 });
      const call = calls;
      const { id } = JSON.parse(body).output_config.format.schema.properties.picks.items.properties;
      await new Promise((resolve) => (release = resolve));
      const picks = id.enum.toSorted((a, b) => (call % 2 ? a.localeCompare(b) : b.localeCompare(a))).slice(0, 100);
      return Response.json({
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify({ picks: picks.map((id, i) => ({ rank: i + 1, id })) }) }],
      });
    },
  });
  const app = await start({ dbPath, port: 0, readerName, ranker });
  server = app.server;
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const cards = page.locator("#grid article");
  async function checkGrid() {
    await page.waitForSelector("#grid .rank");
    const bar = await page.locator(".return-bar").boundingBox();
    assert.equal(bar.height, 40);
    assert.equal(bar.y, 0);
    assert.equal(await cards.count(), 100);
    assert.equal(new Set(await cards.evaluateAll((nodes) => nodes.map((n) => n.dataset.id))).size, 100);
    assert.deepEqual(
      (await page.locator(".rank").allTextContents()).map(Number),
      Array.from({ length: 100 }, (_, i) => i + 1),
    );
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  }
  await page.goto(app.url);
  const titles = () => page.locator("article .title").allTextContents();
  const layout = (choice) => page.locator(`[data-layout="${choice}"]`);
  const inView = () =>
    cards.evaluateAll(
      (items) =>
        items.filter((n) => {
          const rect = n.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= innerHeight;
        }).length,
    );
  await page.setViewportSize({ width: 1250, height: 830 });
  await checkGrid();
  const original = await titles();
  assert.equal(await layout("thumbnails").getAttribute("aria-pressed"), "true");
  const largeCount = await inView();
  await layout("list").click();
  assert((await inView()) > largeCount);
  assert.deepEqual(await titles(), original);
  await layout("thumbnails").click();
  assert.deepEqual(await titles(), original);
  // Each pick opens an Amazon book search in a new tab, from the card and from its details.
  const amazon = await cards.evaluateAll((ns) =>
    ns.map((n) => {
      const link = n.querySelector(".amazon");
      return { url: link.href, target: link.target, rel: link.rel, title: n.querySelector(".title").textContent };
    }),
  );
  for (const { url, target, rel, title } of amazon) {
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin + pathname, "https://www.amazon.com/s");
    assert(searchParams.get("k").startsWith(title + " "));
    assert.equal(target, "_blank");
    assert.match(rel, /noreferrer/);
  }
  await cards.first().locator(".title").click();
  assert.equal(await page.locator("dialog .amazon").getAttribute("href"), amazon[0].url);
  await page.click("#close");
  const status = page.locator("#ranking-status");
  const showsStatus = (pattern) =>
    page.waitForFunction(
      (source) => new RegExp(source).test(document.querySelector("#ranking-status").textContent),
      pattern.source,
    );
  for (const [width, slot, rate, view] of [
    [390, 90, true, "thumbnails"],
    [1280, 64, false, "thumbnails"],
    [390, 85, true, "list"],
    [1280, 65, false, "list"],
  ]) {
    await page.setViewportSize({ width, height: 850 });
    await layout(view).click();
    await checkGrid();
    const card = cards.nth(slot);
    await card.evaluate((n) => n.scrollIntoView({ block: "center" }));
    const before = await card.boundingBox();
    const id = await card.getAttribute("data-id");
    if (rate) {
      await card.locator(".read").click();
      await page.locator("#review").getByText("Two thumbs up", { exact: true }).click();
      await page.locator(".finish").getByText("In the last month").click();
      await page.click("button[type=submit]");
    } else await card.locator(".save").click();
    await page.waitForFunction(
      (previous) => ![...document.querySelectorAll("article")].some((n) => n.dataset.id === previous),
      id,
    );
    assert(Math.abs((await card.boundingBox()).y - before.y) < 3);
    await checkGrid();
    await page.reload();
    await checkGrid();
    assert.equal(await layout(view).getAttribute("aria-pressed"), "true");
    assert(!(await cards.evaluateAll((ns, previous) => ns.some((n) => n.dataset.id === previous), id)));
  }
  await page.click("#back-top");
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.click("#books");
  await page.waitForSelector("#query");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await layout("list").getAttribute("aria-pressed"), "true");
  // My books has only the two rated books. The two bookmarks are in Saved.
  assert.equal(await cards.count(), 2);
  assert.equal(await cards.locator(".save").count(), 0);
  assert((await page.locator(".search svg").boundingBox()).width < 30);
  await page.selectOption("#filter", "down");
  assert.equal(await cards.count(), 0);
  assert.equal(await page.locator("#saved .count").textContent(), "2");
  await page.click("#saved");
  await page.waitForFunction(() => document.querySelector("#saved").getAttribute("aria-current") === "page");
  assert.equal(await cards.count(), 2);
  await layout("thumbnails").click();
  assert.equal(await cards.count(), 2);
  assert.equal((await cards.first().locator(".genres li").count()) > 0, true);
  await layout("list").click();
  const kept = await cards.nth(1).locator(".title").textContent();
  await cards.first().locator(".saved").click();
  await page.waitForFunction(() => document.querySelectorAll("#grid article").length === 1);
  assert.deepEqual(await titles(), [kept]);
  await cards.first().locator(".read").click();
  await page.locator("#review").getByText("Thumbs up", { exact: true }).click();
  await page.click("button[type=submit]");
  await page.waitForSelector("#grid .empty");
  assert.equal(await page.locator("#saved .count").count(), 0);
  await page.click("#books");
  await page.waitForSelector("#query");
  assert.equal(await cards.count(), 3);
  // Only books already in My books offer "Didn't read", and nothing changes until the button is pressed.
  const unread = page.locator("#review").getByText("Didn’t read", { exact: true });
  const primary = page.locator("#review .primary");
  const mistake = await cards.first().locator(".title").textContent();
  await cards.first().locator(".read").click();
  await unread.click();
  assert.equal(await primary.textContent(), "Remove from My books");
  assert.equal(await page.locator("#finish").isVisible(), false);
  await page.locator("#review").getByText("Thumbs up", { exact: true }).click();
  assert.equal(await primary.textContent(), "Update rating");
  assert.equal(await page.locator("#finish").isVisible(), true);
  await unread.click();
  await page.click("#close");
  assert.equal(await cards.count(), 3);
  await cards.first().locator(".read").click();
  await unread.click();
  await primary.click();
  await page.waitForFunction(() => document.querySelectorAll("#grid article").length === 2);
  assert(!(await titles()).includes(mistake));
  await page.click("#discover");
  await cards.first().locator(".read").click();
  await page.waitForSelector("#review");
  assert.equal(await unread.count(), 0);
  // "I don't want to read this" shows only once a book is open. It moves the book to Nope, where it can
  // be taken back.
  const turnedDown = await cards.first().getAttribute("data-id");
  const turnedTitle = await cards.first().locator(".title").textContent();
  const decline = page.getByRole("button", { name: "I don’t want to read this", exact: true });
  assert((await decline.boundingBox()).y + 44 <= page.viewportSize().height);
  await decline.click();
  await page.waitForFunction((id) => document.querySelector("article").dataset.id !== id, turnedDown);
  assert.equal(await decline.isVisible(), false);
  await checkGrid();
  assert.equal(await page.locator("#nope .count").textContent(), "1");
  await page.reload();
  await checkGrid();
  assert(!(await titles()).includes(turnedTitle));
  await page.click("#nope");
  await page.waitForFunction(() => document.querySelector("#nope").getAttribute("aria-current") === "page");
  assert.deepEqual(await titles(), [turnedTitle]);
  await cards.first().locator(".title").click();
  assert.equal(await decline.count(), 0);
  await page.click("#unnope");
  await page.waitForSelector("#grid .empty");
  assert.equal(await page.locator("#nope .count").count(), 0);
  await page.click("#discover");
  await checkGrid();
  assert((await titles()).includes(turnedTitle));
  await checkGrid();
  // Genre pills narrow the list, keep each book's overall rank and stay on after a save.
  const pill = (genre) => page.locator(`[data-genre="${genre}"]`);
  const everyCardHas = async (...genres) => {
    const lists = await cards.evaluateAll((ns) =>
      ns.map((n) => [...n.querySelectorAll(".genres li")].map((li) => li.textContent)),
    );
    return lists.length > 0 && lists.every((list) => genres.every((genre) => list.includes(genre)));
  };
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    const expected = Number(await pill("Mystery").locator("span").textContent());
    await pill("Mystery").click();
    assert.equal(await cards.count(), expected);
    assert(await everyCardHas("Mystery"));
    const ranks = (await page.locator(".rank").allTextContents()).map(Number);
    assert.deepEqual(
      ranks,
      ranks.toSorted((a, b) => a - b),
    );
    assert(ranks.at(-1) > ranks.length);
    const both = Number(await pill("Funny").locator("span").textContent());
    await pill("Funny").click();
    assert.equal(await cards.count(), both);
    assert(await everyCardHas("Mystery", "Funny"));
    assert.match(await page.locator(".filter-status").textContent(), /Mystery \+ Funny/);
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    await pill("Funny").click();
    const first = await cards.first().getAttribute("data-id");
    await cards.first().locator(".save").click();
    await page.waitForFunction((id) => document.querySelector("article").dataset.id !== id, first);
    assert(await everyCardHas("Mystery"));
    assert.equal(await pill("Mystery").getAttribute("aria-pressed"), "true");
    await page.click("#clear-genres");
    await checkGrid();
  }
  // Covers are downloaded separately, so a fresh checkout has none.
  if (hasCovers)
    await page.waitForFunction(() => {
      const visible = [...document.querySelectorAll("article img")].filter(
        (n) => n.getBoundingClientRect().top < innerHeight,
      );
      return visible.length > 3 && visible.every((n) => n.complete && n.naturalWidth > 0);
    });
  assert.equal(await layout("list").getAttribute("aria-pressed"), "true");
  // Without a key the page explains how to set one up and never sends a request.
  await showsStatus(/Set Up Claude/);
  assert.equal(await page.getByRole("button", { name: /Claude/ }).count(), 0);
  assert.equal(calls, 0);
  // Claude ranks without being asked. A failure explains itself, keeps the order and waits to try again.
  const local = await titles();
  enabled = true;
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await showsStatus(/usage limit.*own order/);
    assert.deepEqual(await titles(), local);
    assert.equal(calls, 1);
  }
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  clock = 16 * 60 * 1000;
  await page.reload();
  await showsStatus(/Claude is ranking/);
  await checkGrid();
  assert.deepEqual(await titles(), local);
  const isRanked = () =>
    page.waitForFunction(() => /Ranked by Claude/.test(document.querySelector("#heading").textContent));
  release();
  await isRanked();
  await checkGrid();
  assert.equal(await status.textContent(), "");
  const ranked = await titles();
  assert.notDeepEqual(ranked, local);
  await layout("thumbnails").click();
  assert.deepEqual(await titles(), ranked);
  await layout("list").click();
  await page.reload();
  await checkGrid();
  assert.deepEqual(await titles(), ranked);
  // A bookmark isn't a rating, so it needs no new ranking.
  await cards.first().locator(".save").click();
  await page.waitForFunction((title) => document.querySelector("article .title").textContent !== title, ranked[0]);
  await page.clock.fastForward(60_000);
  await isRanked();
  assert.equal(calls, 2);
  // Several ratings in a row lead to one request after a pause, and books stay put while someone reads.
  for (const slot of [50, 51]) {
    const id = await cards.nth(slot).getAttribute("data-id");
    await cards.nth(slot).locator(".read").click();
    await page.locator("#review").getByText("Thumbs down", { exact: true }).click();
    await page.click("button[type=submit]");
    await page.waitForFunction(
      (previous) => ![...document.querySelectorAll("article")].some((n) => n.dataset.id === previous),
      id,
    );
    await page.clock.fastForward(20_000);
    assert.equal(calls, 2);
  }
  const reading = await titles();
  await page.clock.fastForward(11_000);
  await showsStatus(/Claude is updating/);
  assert.equal(calls, 3);
  const finished = page.waitForResponse((r) => r.url().endsWith("/api/claude"));
  release();
  await (await finished).finished();
  await page.waitForTimeout(200);
  assert(await page.evaluate(() => scrollY > 200));
  assert.deepEqual(await titles(), reading);
  await page.click("#back-top");
  await page.waitForFunction((title) => document.querySelector("article .title").textContent !== title, reading[0]);
  await checkGrid();
  await page.clock.fastForward(60_000);
  assert.equal(calls, 3);
  // Turning a book down also leads to a request after a pause, unless it's taken back first.
  const first = await cards.first().getAttribute("data-id");
  const turnDown = async () => {
    await cards.first().locator(".read").click();
    await decline.click();
    await page.waitForFunction((id) => document.querySelector("article").dataset.id !== id, first);
  };
  await turnDown();
  await page.click("#nope");
  await cards.first().locator(".title").click();
  await page.click("#unnope");
  await page.waitForSelector("#grid .empty");
  await page.click("#discover");
  await checkGrid();
  assert.equal(await cards.first().getAttribute("data-id"), first);
  await page.clock.fastForward(60_000);
  assert.equal(calls, 3);
  await turnDown();
  await page.clock.fastForward(20_000);
  assert.equal(calls, 3);
  const before = await titles();
  await page.clock.fastForward(11_000);
  await showsStatus(/Claude is updating/);
  assert.equal(calls, 4);
  release();
  await page.waitForFunction((title) => document.querySelector("article .title").textContent !== title, before[0]);
  await checkGrid();
  assert.deepEqual(errors, []);
});

test("My books is one full list that sorts by title", async (t) => {
  const { start } = await import("../server.mjs");
  const { createRanker } = await import("../recommendations/claude.mjs");
  const { readerName, sampleLibrary } = await import("./sample.mjs");
  const { path: dbPath, remove } = sampleLibrary();
  const app = await start({ dbPath, port: 0, readerName, ranker: createRanker({ configured: () => false }) });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(async () => {
    await browser.close();
    await new Promise((resolve) => app.server.close(resolve));
    remove();
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(app.url + "/#books");
  await page.waitForSelector("#grid article");
  const titles = () => page.locator("article .title").allTextContents();
  // Every book is there from the start, latest rating first.
  const { history } = await (await fetch(app.url + "/api/shelf")).json();
  const rated = history.filter((b) => b.status === "read").map((b) => b.title);
  assert(rated.length > 30);
  assert.deepEqual(await titles(), rated);
  assert.equal(await page.locator("#total").textContent(), rated.length + " books");
  assert.equal(await page.getByText("Show more").count(), 0);
  await page.click("#back-top");
  assert.equal(await page.evaluate(() => scrollY), 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), "books");
  // "The" doesn't count, and book 2 comes before book 10.
  await page.selectOption("#sort", "title");
  const sorted = await titles();
  assert.deepEqual(sorted.toSorted(), rated.toSorted());
  const letters = sorted.map((title) => title.replace(/^(The|An?) /, "").replace(/\d+/, (n) => n.padStart(3, "0")));
  assert.deepEqual(
    letters,
    letters.toSorted((a, b) => a.localeCompare(b, "en", { ignorePunctuation: true })),
  );
  // It works with the rating filter and search, and the choice stays after a reload.
  await page.selectOption("#filter", "up");
  await page.fill("#query", "paper harbor");
  assert.deepEqual(
    await titles(),
    Array.from({ length: 12 }, (_, i) => `The Paper Harbor ${i + 1}`),
  );
  await page.reload();
  await page.waitForSelector("#grid article");
  assert.equal(await page.locator("#sort").inputValue(), "title");
  assert.deepEqual(await titles(), sorted);
  await page.selectOption("#sort", "rated");
  assert.deepEqual(await titles(), rated);
});
