import { eligible, normalize } from "./identity.mjs";
import { affinity } from "./taste.mjs";

export function recommend(catalog, history, limit = 10) {
  const count = Math.max(0, Math.trunc(limit));
  if (!count) return [];
  const ranked = eligible(catalog, history)
    .map((book, index) => ({
      book,
      index,
      ...affinity(book, history),
      author: normalize(book.author),
      series: normalize(book.series),
      topics: new Set(book.tags.map(normalize).filter(Boolean)),
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  const authors = new Map();
  const series = new Set();
  const topics = new Set();
  const inspirations = new Map();
  const result = [];
  while (result.length < count) {
    let best = -1;
    let bestScore = -Infinity;
    for (const [index, item] of ranked.entries()) {
      if (series.has(item.series) || authors.get(item.author) >= 2) continue;
      // A small overlap penalty favors new topics among similarly scored books.
      let repeated = 0;
      for (const tag of item.topics) if (topics.has(tag)) repeated++;
      // A favorite can explain more than one choice, but give other favorites a turn.
      const prior = item.because ? (inspirations.get(item.because.id ?? item.because) ?? 0) : 0;
      const adjusted =
        item.score -
        (1.5 * repeated) / (item.topics.size || 1) -
        prior * Math.min(6, Math.max(0, item.score * 0.22));
      if (adjusted > bestScore) {
        best = index;
        bestScore = adjusted;
      }
    }
    if (best < 0) break;
    const [item] = ranked.splice(best, 1);
    result.push({ book: item.book, because: item.because });
    if (item.because) {
      const source = item.because.id ?? item.because;
      inspirations.set(source, (inspirations.get(source) ?? 0) + 1);
    }
    authors.set(item.author, (authors.get(item.author) ?? 0) + 1);
    if (item.series) series.add(item.series);
    for (const tag of item.topics) topics.add(tag);
  }

  // Remaining entries retain their original score and editorial ordering.
  for (const { book, because } of ranked) {
    if (result.length >= count) break;
    result.push({ book, because });
  }
  return result;
}
