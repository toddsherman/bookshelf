import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { byKey as picksByKey, picks } from "./catalog.mjs";
import { parseGenres } from "./genres.mjs";
import { key } from "./identity.mjs";

// Popular children's and young adult books to search when adding one that's already been read, most
// popular first. Discover never picks from these, because nobody has checked them for that.
// The list was gathered from Open Library in December 2026 and sorted by age and genre with a language
// model. Each line is work ID|title|author|series|number|genres|YA|cover ID, and can be edited by hand.
const topic = {
  Adventure: "adventure",
  Animals: "animals",
  Dystopian: "society",
  Fantasy: "fantasy",
  Funny: "humor",
  "Graphic novel": "illustrated",
  Mystery: "mystery",
  Mythology: "fantasy",
  Nonfiction: "science",
  Realistic: "family",
  "Sci-fi": "science",
  "Spies & heists": "strategy",
  Superpowers: "powers",
  Survival: "survival",
};
const text = readFileSync(new URL("./booklist.txt", import.meta.url), "utf8");
export const bookList = text
  .trim()
  .split(/\r?\n/)
  .map((line) => {
    const [work, title, author, series, number, genres, band, coverId] = line.split("|");
    if (!/^OL\d+W$/.test(work) || !title || !author || !/^\d*$/.test(coverId)) throw Error("Invalid book: " + line);
    const known = parseGenres(genres);
    return {
      id: "list:" + work,
      title,
      author,
      series: series || null,
      number: number ? Number(number) : null,
      genres: known,
      tags: [...new Set(known.map((genre) => topic[genre]).filter(Boolean))],
      audience: band === "YA" ? "Young Adult" : "Middle Grade",
      cover: coverId ? `/list-covers/${work}.jpg` : null,
      coverId,
    };
  })
  .filter((book) => !picksByKey.has(key(book)));
export const listById = new Map(bookList.map((book) => [book.id, book]));
export const listByKey = new Map(bookList.map((book) => [key(book), book]));
if (listById.size !== bookList.length || listByKey.size !== bookList.length)
  throw Error("Duplicate book in the list");

// What the page searches, as short rows to keep the download small. The catalog's own books come first.
export const searchRows = JSON.stringify(
  [...picks, ...bookList].map(({ id, title, author, series, number, genres, audience, cover, description }) => [
    id,
    title,
    author,
    series ?? "",
    number ?? "",
    genres.join(","),
    audience === "Young Adult" ? 1 : 0,
    cover ? 1 : 0,
    ...(description ? [description] : []),
  ]),
);
export const searchVersion = createHash("sha256").update(searchRows).digest("hex").slice(0, 12);
