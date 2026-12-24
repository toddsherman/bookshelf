import { readFileSync, existsSync } from "node:fs";
import { key, normalize } from "./identity.mjs";
import { parseGenres } from "./genres.mjs";
import { shelfSeries } from "./shelf-series.mjs";

const groups = shelfSeries.topics.map(([pattern, labels]) => [new RegExp(pattern, "i"), labels]);
export function topics(book) {
  return groups.find(([re]) => re.test(book.series || book.title))?.[1].split(" ") ?? [];
}

const source = JSON.parse(readFileSync(new URL("./sources.json", import.meta.url), "utf8"));
export const picks = readFileSync(new URL("./picks.txt", import.meta.url), "utf8")
  .trim()
  .split(/\r?\n/)
  .map((line) => {
    const [slug, title, author, series, n, labels, genres, description, band] = line.split("|");
    if (band && band !== "YA") throw Error("Unknown catalog audience");
    const number = n ? Number(n) : null;
    if (!/^[a-z0-9-]+$/.test(slug) || !title || !author || !description || !labels)
      throw Error("Invalid suggestion data");
    const cover = existsSync(new URL("../bookshelf/covers/" + slug + ".jpg", import.meta.url))
      ? "/covers/" + slug + ".jpg"
      : null;
    return {
      id: "pick:" + slug,
      title,
      author,
      series: series || null,
      number,
      tags: labels.split(" "),
      genres: parseGenres(genres),
      audience: band === "YA" ? "Young Adult" : "Middle Grade",
      description,
      cover,
      work: source[slug]?.[0] ?? null,
    };
  });
export const byId = new Map(picks.map((p) => [p.id, p]));
export const byKey = new Map(picks.map((p) => [key(p), p]));
// Later volumes that aren't in the catalog share the genres of the volumes that are.
export const seriesGenres = new Map(picks.filter((p) => p.series).map((p) => [normalize(p.series), p.genres]));
if (byId.size !== picks.length || byKey.size !== picks.length) throw Error("Duplicate suggestion");
export const topicsList = [...new Set(picks.flatMap((b) => b.tags))].sort();
