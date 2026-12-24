// Optional UI check for adding a book. Run with Playwright and Chrome available on the test machine.
const { chromium } = require("playwright");
const { DatabaseSync } = require("node:sqlite");
const assert = require("node:assert/strict");
const test = require("node:test");

const jpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
  "base64",
);

test("Adding a book finds it as he types, then saves his rating and shows the dates he meant", async (t) => {
  const { start } = await import("../server.mjs");
  const { bookList } = await import("../recommendations/booklist.mjs");
  const { readerName, sampleLibrary } = await import("./sample.mjs");
  const { path: dbPath, remove } = sampleLibrary();
  let browser, server;
  t.after(async () => {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    remove();
  });
  const outside = [];
  let failing = false;
  const request = async (url) => {
    outside.push(String(url));
    if (failing) return new Response("", { status: 500 });
    if (String(url).startsWith("https://covers.openlibrary.org/"))
      return new Response(jpeg, { headers: { "Content-Type": "image/jpeg" } });
    return Response.json({
      docs: [
        { title: "The Zyxwv Lighthouse", author_name: ["Mo Pretend"], first_publish_year: 2019 },
        { title: "Zyxwv After Dark", author_name: ["Mo Pretend"], subject: ["Erotic fiction"] },
      ],
    });
  };
  const { createRanker } = await import("../recommendations/claude.mjs");
  const ranker = createRanker({ configured: () => false });
  const app = await start({ dbPath, port: 0, readerName, ranker, request });
  server = app.server;
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 820, height: 1180 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const found = page.locator("#found button");
  const shelfRow = (title) => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db
      .prepare(
        `SELECT b.author,b.series,b.series_number AS number,b.audience,r.status,r.rating,f.period FROM reads r
         JOIN books b ON b.id=r.book_id LEFT JOIN shelf_finishes f ON f.book_id=b.id AND f.reader_id=r.reader_id
         WHERE b.title=? AND r.reader_id=2`,
      )
      .get(title);
    db.close();
    return row && { ...row };
  };
  await page.goto(app.url + "/#books");
  await page.waitForSelector("#query");
  const cards = page.locator("#grid article");
  const count = await cards.count();

  // A numbered book from the list, found by the start of its title.
  const book = bookList.find((b) => b.number && b.title.length > 12 && /^[A-Za-z ]+$/.test(b.title));
  await page.click("#add");
  await page.locator("#find").pressSequentially(book.title.slice(0, -2).toLowerCase());
  const result = found.filter({ has: page.getByText(book.title, { exact: true }) }).first();
  await result.waitFor();
  assert((await found.count()) <= 8);
  assert.equal(await result.locator("b").textContent(), book.title);
  assert((await result.locator("small").textContent()).startsWith(book.author));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await result.click();
  assert.equal(await page.locator("#dialog-title").textContent(), book.title);
  await page.click("#back");
  assert.equal(await page.inputValue("#find"), book.title.slice(0, -2).toLowerCase());
  await result.click();
  await page.locator("#review").getByText("Two thumbs up", { exact: true }).click();

  // Choosing a time replaces the choices with the dates, and Change brings them back.
  const choices = page.locator(".choices.finish");
  const dates = page.locator("#finish-dates");
  await choices.getByText("In the last month").click();
  assert.equal(await choices.isVisible(), false);
  assert.match(await dates.textContent(), /^Around \w{3} \d+(, \d{4})? – \w{3} \d+, \d{4}$/);
  await page.click("#change-finish");
  assert.equal(await dates.isVisible(), false);
  assert.equal(await page.locator('[name="finishWindow"]:checked').inputValue(), "month");
  await choices.getByText("In the last week").click();
  assert.match(await dates.textContent(), /^Around \w{3} \d+(, \d{4} – \w{3} \d+| – (\w{3} )?\d+), \d{4}$/);
  await page.click("button[type=submit]");
  await page.locator("#added").getByText(`${book.title} is in My books. Add another?`).waitFor();
  assert.deepEqual(shelfRow(book.title), {
    author: book.author,
    series: book.series,
    number: book.number,
    audience: book.audience,
    status: "read",
    rating: "double_up",
    period: "week",
  });

  // It's now marked as his, and opening it shows what he said.
  await page.fill("#find", book.title);
  assert.equal(await result.locator("em").textContent(), "In My books");
  await result.click();
  assert.equal(await page.locator('[name="rating"]:checked').inputValue(), "double_up");
  assert.match(await dates.textContent(), /^Around /);
  await page.click("#close");
  assert.equal(await cards.count(), count + 1);
  assert.equal(await cards.first().locator(".title").textContent(), book.title);

  // Months later the dates still mean the day he answered, and saving a new rating keeps them.
  const db = new DatabaseSync(dbPath);
  db.exec("UPDATE shelf_finishes SET as_of='2026-03-04'");
  db.close();
  await page.reload();
  await page.waitForSelector("#query");
  await cards.first().locator(".read").click();
  assert.equal(await dates.textContent(), "Around Feb 25 – Mar 4, 2026");
  await page.locator("#review").getByText("Thumbs up", { exact: true }).click();
  await page.click("button[type=submit]");
  await page.waitForFunction(() => !document.querySelector("dialog").open);
  assert.equal(shelfRow(book.title).rating, "up");
  await cards.first().locator(".read").click();
  assert.equal(await dates.textContent(), "Around Feb 25 – Mar 4, 2026");
  await page.click("#change-finish");
  await choices.getByText("Not sure").click();
  await page.click("button[type=submit]");
  await page.waitForFunction(() => !document.querySelector("dialog").open);
  assert.equal(shelfRow(book.title).period, null);

  // Books already on the shelf turn up as well, even if the list doesn't have them.
  await page.click("#add");
  await page.fill("#find", "paper harbor 7");
  await found.first().waitFor();
  assert.equal(await found.first().locator("em").textContent(), "In My books");
  await page.click("#close");

  // One slip in a long word still finds the book.
  const word = book.title
    .split(" ")
    .toSorted((a, b) => b.length - a.length)[0]
    .toLowerCase();
  await page.click("#add");
  assert.equal(await page.inputValue("#find"), "");
  await page.fill("#find", book.title.toLowerCase().replace(word, word[0] + word[2] + word[1] + word.slice(3)));
  await result.waitFor();
  const asked = () => outside.filter((url) => url.startsWith("https://openlibrary.org/")).length;
  assert.equal(asked(), 0);

  // A book the list doesn't have is looked up online, without the ones for adults.
  await page.fill("#find", "zyxwv light");
  await page.locator(".online").waitFor();
  assert.equal(asked(), 1);
  assert.equal(await found.count(), 1);
  await found.first().click();
  assert.equal(await page.inputValue('[name="title"]'), "The Zyxwv Lighthouse");
  assert.equal(await page.inputValue('[name="author"]'), "Mo Pretend");
  await page.locator("#review").getByText("Thumbs down", { exact: true }).click();
  await page.click("button[type=submit]");
  await page.locator("#added").getByText("The Zyxwv Lighthouse is in My books. Add another?").waitFor();
  assert.equal(shelfRow("The Zyxwv Lighthouse").rating, "down");

  // He can also ask for the online results when the list has other matches.
  await page.fill("#find", book.title);
  await result.waitFor();
  await page.click("#look-online");
  await page.locator(".online").waitFor();
  assert.equal(asked(), 2);
  assert.equal(await found.last().locator("em").textContent(), "In My books");

  // With nothing online either, he can type it in.
  failing = true;
  await page.fill("#find", "qqqq wwww");
  await page
    .locator("#searching")
    .getByText(/Couldn’t look online/)
    .waitFor();
  await page.click("#by-hand");
  await page.fill('[name="title"]', "The Qqqq Wwww");
  await page.fill('[name="author"]', "Sal Imaginary");
  await page.locator("#review").getByText("Thumbs up", { exact: true }).click();
  await page.click("button[type=submit]");
  await page.locator("#added").getByText("The Qqqq Wwww is in My books. Add another?").waitFor();
  await page.click("#close");
  assert.equal(await cards.count(), count + 3);
  assert.deepEqual(errors, []);
});
