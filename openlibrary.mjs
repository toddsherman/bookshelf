// Open Library is a free public catalog. These requests carry a cover number or the words being
// searched for, and nothing about the reader.
const headers = { "User-Agent": "bookshelf/1.0" };

export async function fetchCover(id, small, request = fetch) {
  try {
    const url = `https://covers.openlibrary.org/b/id/${id}-${small ? "M" : "L"}.jpg?default=false`;
    const response = await request(url, { headers, signal: AbortSignal.timeout(10000) });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/jpeg")) return null;
    return Buffer.from(await response.arrayBuffer());
  } catch {
    return null;
  }
}

// The whole catalog includes adult books. This leaves out the ones that say so, but nobody has checked the rest.
const adult = /erotic|\bsex|smut|\brape|porn|new adult|incest|prostitut/i;
const forKids = /juvenile|children|young adult/i;
const suits = (subjects) =>
  !subjects.some((s) => adult.test(s)) &&
  (subjects.some((s) => forKids.test(s)) || !subjects.some((s) => /romance|love stories/i.test(s)));
export async function searchOnline(words, request = fetch) {
  const url = "https://openlibrary.org/search.json?";
  const query = { q: words + " language:eng", fields: "title,author_name,first_publish_year,subject", limit: 20 };
  const response = await request(url + new URLSearchParams(query), { headers, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error("Open Library answered " + response.status);
  const { docs } = await response.json();
  return docs
    .filter((book) => book.title && book.author_name?.length && suits(book.subject ?? []))
    .slice(0, 6)
    .map((book) => ({ title: book.title, author: book.author_name[0], year: book.first_publish_year ?? null }));
}
