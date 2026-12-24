import { normalize } from "./identity.mjs";

// Approximate age only for scoring. Keep the original answer and its reference
// day separate so a later rating edit cannot make an old read seem recent.
export const finishWindows = {
  week: { label: "In the last week", days: 3.5 },
  month: { label: "In the last month", days: 15 },
  six_months: { label: "In the last 6 months", days: 91 },
  year: { label: "In the last year", days: 182.5 },
  older: { label: "Over a year ago", days: 548 },
};

export function timestamp(book) {
  const window = finishWindows[book.finishWindow];
  for (const [date, ageDays] of [
    [book.finished, 0],
    [book.finishAsOf, window?.days],
    [book.purchased, 0],
    [book.rated, 0],
  ]) {
    if (ageDays == null) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const time = Date.parse(date);
    // Reject calendar overflow such as February 30.
    if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date)
      return time - ageDays * 86_400_000;
  }
  return null;
}

// The best available answer to when a book was read, to the month. A rating date only says when
// someone reviewed it, so it isn't offered as a reading date.
export function readDate(book) {
  const month = (time) => new Date(time).toISOString().slice(0, 7);
  const { finished, finishWindow, finishAsOf, purchased } = book;
  for (const [kind, source] of [
    ["finished", { finished }],
    ["read about", { finishWindow, finishAsOf }],
    ["bought", { purchased }],
  ]) {
    const time = timestamp(source);
    if (time !== null) return { kind, month: month(time) };
  }
  return null;
}

// Turning a book down unread says less than a thumbs down, so it counts half as much.
const nopeWeight = -0.5;
const weights = { double_up: 3, up: 1, down: -1 };
function weigh(source) {
  if (source.status === "nope") return nopeWeight;
  return source.status === "read" ? (weights[source.rating] ?? 0) : 0;
}

export function affinity(book, history) {
  const tags = new Set(book.tags.map(normalize).filter(Boolean));
  const author = normalize(book.author);
  const series = normalize(book.series);
  const evidence = [];
  let latest = -Infinity;
  for (const source of history) {
    const weight = weigh(source);
    if (!weight) continue;
    // A Nope happened on the day he chose it, whenever the book was bought. It doesn't move "latest",
    // because turning a book down shouldn't make everything he has read seem older.
    const nope = source.status === "nope";
    const time = timestamp(nope ? { rated: source.rated } : source);
    if (time !== null && !nope) latest = Math.max(latest, time);
    evidence.push({ source, time, weight });
  }

  let score = 0;
  let strongest = 0;
  let because = null;
  const groups = new Map();
  for (const { source, time, weight } of evidence) {
    const group = normalize(source.series);
    let overlap = 0;
    for (const tag of new Set(source.tags.map(normalize))) {
      if (tags.has(tag)) overlap++;
    }
    if (author && author === normalize(source.author)) overlap += 2;
    if (series && series === group) overlap += 3;
    if (!overlap) continue;

    const ageYears = time === null ? null : Math.max(0, latest - time) / 31_557_600_000;
    const recency = ageYears === null ? 0.5 : 1 / (1 + ageYears);
    const contribution = weight * overlap * recency;
    if (contribution > strongest) {
      strongest = contribution;
      because = source;
    }
    if (!group) {
      score += contribution;
      continue;
    }
    // Keep one strongest vote per direction so a series can express mixed taste.
    const votes = groups.get(group) ?? { positive: 0, negative: 0 };
    votes.positive = Math.max(votes.positive, contribution);
    votes.negative = Math.min(votes.negative, contribution);
    groups.set(group, votes);
  }
  for (const votes of groups.values()) score += votes.positive + votes.negative;
  return { score, because };
}
