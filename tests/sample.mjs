import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { picks } from "../recommendations/catalog.mjs";
import { createLibrary } from "../scripts/create-library.mjs";

// An invented family library, so the tests never touch a real one. The reader has rated some catalog
// books and some made-up ones. Someone else has read others, and a few haven't been read by anyone.
export const readerName = "Robin Sample";
export const hasCovers = picks.every((pick) => pick.cover);

export function sampleLibrary() {
  const dir = mkdtempSync(join(tmpdir(), "bookshelf-sample-"));
  const path = join(dir, "books.db");
  const db = createLibrary(path, ["Alex Sample", readerName]);
  db.exec("ALTER TABLE books ADD COLUMN order_date TEXT; ALTER TABLE books ADD COLUMN full_title TEXT");
  const addBook = db.prepare(`INSERT INTO books
    (title,author,series,series_number,audience,format,first_purchased,product_asin,notes,order_date,full_title)
    VALUES(?,?,?,?,?,'print',?,?,'A private note',?,?)`);
  const addRead = db.prepare(
    "INSERT INTO reads(book_id,reader_id,status,rating,rated_on,finished_on,notes) VALUES(?,?,'read',?,?,?,?)",
  );
  const add = (book, i) => {
    const bought = `202${4 + (i % 2)}-0${1 + (i % 9)}-15`;
    const { title, author, series = null, number = null, audience = "Middle Grade" } = book;
    return addBook.run(
      title,
      author,
      series,
      number,
      audience,
      bought,
      "B0SAMPLE" + (10 + i),
      bought,
      title + ": Private Edition",
    ).lastInsertRowid;
  };
  const lion = picks.find((pick) => pick.id === "pick:lion");
  const starts = picks.filter((pick) => !(pick.number > 1) && !["pick:lion", "pick:testing"].includes(pick.id));
  const ratings = ["double_up", "up", "up", "double_up", "down"];
  starts.slice(0, 20).forEach((book, i) => {
    const finished = i % 4 ? null : "2025-08-20";
    addRead.run(add(book, i), 2, ratings[i % 5], "2026-01-05", finished, "A private thought");
  });
  for (let i = 1; i <= 12; i++) {
    const book = { title: `The Paper Harbor ${i}`, author: "Jo Invented", series: "Paper Harbor", number: i };
    addRead.run(add(book, 20 + i), 2, "up", "2026-01-06", null, null);
  }
  for (let i = 0; i < 5; i++)
    addRead.run(
      add({ title: `Someone Else’s Book ${i}`, author: "Lee Made-Up" }, 33 + i),
      1,
      "up",
      "2026-01-07",
      null,
      null,
    );
  add(lion, 40);
  add({ title: "Nobody Has Read This", author: "Pat Pretend" }, 41);
  db.close();
  return { path, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
