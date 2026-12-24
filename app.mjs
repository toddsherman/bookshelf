import { readFileSync } from "node:fs";
import { InputError } from "./library.mjs";
import { fetchCover, searchOnline } from "./openlibrary.mjs";
import { listById, searchRows, searchVersion } from "./recommendations/booklist.mjs";
import { byId } from "./recommendations/catalog.mjs";
import { RankingError } from "./recommendations/claude.mjs";

const pages = new Map([
  ["/", ["index.html", "text/html"]],
  ["/app.js", ["app.js", "text/javascript"]],
]);
// These hold nothing personal. The hosted version serves them before sign-in too.
export const publicFiles = new Map([
  ["/style.css", ["style.css", "text/css"]],
  ["/icon.svg", ["icon.svg", "image/svg+xml"]],
  ["/icon-180.png", ["icon-180.png", "image/png"]],
  ["/icon-512.png", ["icon-512.png", "image/png"]],
  ["/manifest.webmanifest", ["manifest.webmanifest", "application/manifest+json"]],
  ["/sign-in.js", ["sign-in.js", "text/javascript"]],
]);
const secured = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; connect-src 'self'",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
};
export const json = (status, data, headers = {}) =>
  Response.json(data, { status, headers: { ...secured, ...headers } });

// Text files carry {{base}} wherever they need the address the app is served under, and {{home}} for
// the page itself. That address has no trailing slash because todd.sh removes it.
export function file([name, type], base, headers = {}) {
  let data = readFileSync(new URL("./bookshelf/" + name, import.meta.url));
  if (/html|json|javascript/.test(type))
    data = data
      .toString("utf8")
      .replaceAll("{{base}}", base)
      .replaceAll("{{home}}", base || "/");
  const charset = type.startsWith("image/") ? "" : "; charset=utf-8";
  return new Response(data, { headers: { ...secured, "Content-Type": type + charset, ...headers } });
}

export async function readJson(request, limit = 16384) {
  const text = await request.text();
  if (Buffer.byteLength(text) > limit) throw new InputError("The entry is too long.", 413);
  try {
    return JSON.parse(text);
  } catch {
    throw new InputError("Check the form and try again.");
  }
}

// The same app for your own computer and for the hosted copy. `path` is the address below `base`.
export function createApp({ library, ranker, token, base = "", request: online = fetch }) {
  const forClient = (state) => ({
    ...state,
    token,
    claude: ranker.describe(state.history),
    bookList: `/book-list.json?v=${searchVersion}`,
  });
  async function respond(request, path) {
    if (request.method === "POST" && (path === "/api/books" || path === "/api/claude")) {
      if (
        request.headers.get("x-bookshelf") !== token ||
        request.headers.get("content-type")?.split(";")[0] !== "application/json"
      )
        return json(403, { error: "Reload the bookshelf and try again." });
      const body = await readJson(request);
      if (path === "/api/books") return json(200, forClient(library.save(body)));
      // The server decides what to send to Claude. The page can only ask for an update.
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length)
        throw new InputError("Reload the bookshelf and try again.");
      await ranker.refresh(library.shelf().history);
      return json(200, { ok: true });
    }
    if (request.method !== "GET") return json(405, { error: "Unsupported method." });
    if (path === "/api/shelf") return json(200, forClient(library.shelf()));
    if (path === "/api/search") {
      const words = (new URL(request.url).searchParams.get("q") ?? "").trim();
      if (words.length < 2 || words.length > 100) throw new InputError("Type a title or an author first.");
      try {
        return json(200, { books: await searchOnline(words, online) });
      } catch {
        return json(502, { error: "Couldn’t look online just now. Try again, or type the book in." });
      }
    }
    // The address changes whenever the list does, so a device can keep its copy.
    if (path === "/book-list.json")
      return new Response(searchRows, {
        headers: {
          ...secured,
          "Content-Type": "application/json",
          "Cache-Control": "private, max-age=31536000, immutable",
        },
      });
    const listed = /^\/list-covers\/(OL\d+W)(-small)?\.jpg$/.exec(path);
    if (listed) {
      const id = listById.get("list:" + listed[1])?.coverId;
      const data = id && (await fetchCover(id, listed[2], online));
      if (!data) return json(404, { error: "Not found." });
      return new Response(data, {
        headers: { ...secured, "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=2592000" },
      });
    }
    const page = pages.get(path) ?? publicFiles.get(path);
    if (page) return file(page, base);
    const cover = /^\/covers\/([a-z0-9-]+)\.jpg$/.exec(path);
    const history = /^\/history-covers\/(\d+)\.jpg$/.exec(path);
    let image;
    if (cover && byId.has("pick:" + cover[1])) image = "./bookshelf" + path;
    if (history && library.hasCover(path)) image = "./ratings-page/covers/" + history[1] + ".jpg";
    if (!image) return json(404, { error: "Not found." });
    return new Response(readFileSync(new URL(image, import.meta.url)), {
      headers: { ...secured, "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=604800" },
    });
  }
  return async (request, path) => {
    try {
      return await respond(request, path);
    } catch (e) {
      return failure(e);
    }
  };
}
export function failure(e) {
  if (e instanceof InputError || e instanceof RankingError) return json(e.status, { error: e.message });
  console.error("Request failed", e.code || e.name);
  return json(500, { error: "Could not access the bookshelf. Reload and check your books." });
}
