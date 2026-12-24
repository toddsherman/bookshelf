import { normalize } from "./identity.mjs";
import { shelfSeries } from "./shelf-series.mjs";
import { timestamp } from "./taste.mjs";

// Shown as filters in this order when the reading history gives no preference.
export const genreList = [
  "Adventure",
  "Animals",
  "Dystopian",
  "Fantasy",
  "Funny",
  "Graphic novel",
  "Historical",
  "Mystery",
  "Mythology",
  "Nonfiction",
  "Realistic",
  "Sci-fi",
  "Spies & heists",
  "Spooky",
  "Superpowers",
  "Survival",
];

export function parseGenres(text) {
  const genres = (text ?? "").split(",").filter(Boolean);
  if (!genres.length || genres.length > 3 || new Set(genres).size !== genres.length)
    throw Error("Give each book one to three genres");
  for (const genre of genres) if (!genreList.includes(genre)) throw Error("Unknown genre: " + genre);
  return genres;
}

// Books on the shelf that aren't in picks.txt, by series or by title for a standalone book.
const shelf = new Map(
  Object.entries(shelfSeries.genres).map(([name, genres]) => [normalize(name), parseGenres(genres)]),
);

// Books added by hand have topics instead of genres. Use only the topics that settle the question.
const fromTopic = {
  adventure: "Adventure",
  journey: "Adventure",
  animals: "Animals",
  rebellion: "Dystopian",
  fantasy: "Fantasy",
  dragons: "Fantasy",
  humor: "Funny",
  illustrated: "Graphic novel",
  mystery: "Mystery",
  space: "Sci-fi",
  invasion: "Sci-fi",
  powers: "Superpowers",
  survival: "Survival",
};
// `listed` holds the genres from the search list, for a book that's on it.
export function shelfGenres(book, listed) {
  const known = shelf.get(normalize(book.series)) ?? shelf.get(normalize(book.title)) ?? listed;
  if (known) return known;
  return [...new Set((book.tags ?? []).map((tag) => fromTopic[tag]).filter(Boolean))].slice(0, 3);
}

const recentDays = 730;
const likes = { double_up: 3, up: 1, down: -2 };

// Genres from the last two years of reading, best liked first. A series gets one vote per genre,
// so a long series can't outvote everything else. Keep those scoring at least a third of the top one.
export function favoriteGenres(history, today, limit = 8) {
  const since = Date.parse(today) - recentDays * 86_400_000;
  const series = new Map();
  for (const book of history) {
    const weight = likes[book.rating];
    const time = timestamp(book);
    if (book.status !== "read" || !weight || time === null || time < since) continue;
    const group = normalize(book.series) || book.id;
    const best = series.get(group);
    if (!best || weight > best.weight) series.set(group, { weight, genres: book.genres });
  }
  const scores = new Map();
  for (const { weight, genres } of series.values())
    for (const genre of genres) scores.set(genre, (scores.get(genre) ?? 0) + weight);
  const enough = Math.max(1, Math.max(0, ...scores.values()) / 3);
  return genreList
    .filter((genre) => scores.get(genre) >= enough)
    .sort((a, b) => scores.get(b) - scores.get(a))
    .slice(0, limit);
}
