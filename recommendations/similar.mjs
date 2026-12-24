import { picks } from "./catalog.mjs";
import { normalize } from "./identity.mjs";
import { timestamp } from "./taste.mjs";

// Sharing "survival" says more about two books than sharing "adventure", so weigh each genre and
// topic by how rare it is in the catalog. Genres count double.
const traits = (book) => [...book.genres.map((genre) => "genre:" + genre), ...book.tags];
const seen = new Map();
for (const pick of picks) for (const trait of traits(pick)) seen.set(trait, (seen.get(trait) ?? 0) + 1);
const weigh = (trait) =>
  (trait.startsWith("genre:") ? 2 : 1) * Math.log((picks.length + 1) / ((seen.get(trait) ?? 1) + 1));
const strength = (book) => Math.sqrt(traits(book).reduce((sum, trait) => sum + weigh(trait), 0)) || 1;

const closeEnough = 0.55;

// Liked books that have the most in common with this one. A series appears once, under its
// series name when he liked more than one of its books.
export function similarBooks(book, history, limit = 3) {
  const wanted = new Set(traits(book));
  const groups = new Map();
  for (const source of history) {
    if (source.status !== "read" || !["up", "double_up"].includes(source.rating)) continue;
    if (source.series && normalize(source.series) === normalize(book.series)) continue;
    const shared = traits(source).reduce((sum, trait) => sum + (wanted.has(trait) ? weigh(trait) : 0), 0);
    const match =
      shared / (strength(book) * strength(source)) +
      (normalize(source.author) === normalize(book.author) ? 0.2 : 0) +
      (source.rating === "double_up" ? 0.05 : 0);
    // "Warriors: Power of Three" and "Warriors Graphic Novels" are one choice.
    const name = source.series?.split(":")[0].replace(/ (Graphic Novels|Collector's Edition)$/, "");
    const group = normalize(name) || source.id;
    const entry = groups.get(group) ?? { match: 0, books: 0, name };
    entry.books++;
    if (match > entry.match) Object.assign(entry, { match, title: source.title, time: timestamp(source) ?? 0 });
    groups.set(group, entry);
  }
  return [...groups.values()]
    .filter((entry) => entry.match >= closeEnough)
    .sort((a, b) => b.match - a.match || b.time - a.time)
    .slice(0, limit)
    .map((entry) => (entry.books > 1 ? entry.name : entry.title));
}
