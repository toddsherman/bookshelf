export function normalize(value = "") {
  return (value ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}\p{P}\s]/gu, "");
}

export function key(book) {
  return JSON.stringify([normalize(book.title), normalize(book.author)]);
}

function position(book) {
  const series = normalize(book.series);
  return series && Number.isInteger(book.number) && book.number > 0 ? JSON.stringify([series, book.number]) : null;
}

export function eligible(catalog, history) {
  const excluded = new Set(history.map(key));
  const occupied = new Set();
  const approved = new Set();
  for (const book of history) {
    const slot = position(book);
    if (!slot) continue;
    occupied.add(slot);
    if (book.status === "read" && book.rating !== "down") approved.add(slot);
  }

  return catalog.filter((book) => {
    const id = key(book);
    const slot = position(book);
    if (excluded.has(id) || occupied.has(slot)) return false;
    if (slot && book.number > 1) {
      const previous = JSON.stringify([normalize(book.series), book.number - 1]);
      if (!approved.has(previous)) return false;
    }
    // Only accepted candidates can reserve a key or position.
    excluded.add(id);
    if (slot) occupied.add(slot);
    return true;
  });
}
