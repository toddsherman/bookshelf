import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, failure, file, json, publicFiles, readJson } from "../app.mjs";
import { openLibrary } from "../library.mjs";
import { createRanker, RankingError } from "../recommendations/claude.mjs";
import { needsRenewal, pageToken, sessionCookie, sessionLeft, signIn } from "./access.mjs";

// The bookshelf behind a sign-in. The shelf is the same SQLite database the Mac version uses,
// kept as one value in Postgres and opened from a temporary file for each request.
export function createSite({ store, origin, base, ranker: rankerOptions = {}, request: online }) {
  const signedOut = () => json(401, { error: "Sign in again to open the bookshelf." });

  async function open(request, path, access) {
    const [books, claude] = await store.read("books", "claude");
    if (!books.value) return json(503, { error: "The books haven’t been added yet." });
    const saving = request.method === "POST" && path === "/api/books";
    let { version } = claude;
    const ranker = createRanker({
      setupHelp: "Its API key needs to be added in Vercel.",
      ...rankerOptions,
      storage: {
        load: () => JSON.parse(claude.value ?? "null"),
        async save(state) {
          if (!(await store.write("claude", JSON.stringify(state), version)))
            throw new RankingError("Claude is already ranking on another device.", 409);
          version++;
        },
      },
    });
    const temporary = join(tmpdir(), `bookshelf-${randomUUID()}.db`);
    writeFileSync(temporary, Buffer.from(books.value, "base64"), { mode: 0o600 });
    let library;
    try {
      library = openLibrary(temporary, ranker.order);
      const response = await createApp({ library, ranker, token: pageToken(access), base, request: online })(
        request,
        path,
      );
      if (!saving || !response.ok) return response;
      library.close();
      library = null;
      const saved = await store.write("books", readFileSync(temporary).toString("base64"), books.version);
      return saved ? response : null;
    } finally {
      library?.close();
      for (const end of ["", "-journal", "-wal", "-shm"]) rmSync(temporary + end, { force: true });
    }
  }

  async function respond(request) {
    const { pathname } = new URL(request.url);
    if (pathname !== base && !pathname.startsWith(base + "/"))
      return new Response(null, { status: 307, headers: { Location: origin + base } });
    const path = pathname.slice(base.length) || "/";
    if (request.method === "GET" && publicFiles.has(path)) return file(publicFiles.get(path), base);
    if (request.method === "POST" && request.headers.get("origin") !== origin)
      return json(403, { error: `Open ${origin}${base} to continue.` });

    if (request.method === "POST" && path === "/api/sign-in") {
      const body = await readJson(request, 1024);
      if (typeof body?.code !== "string") return json(400, { error: "Enter the code." });
      const { status, error, access } = await signIn(store, body.code);
      if (error) return json(status, { error });
      return json(200, { ok: true }, { "Set-Cookie": sessionCookie(access, base) });
    }
    const [{ value }] = await store.read("access");
    const access = value && JSON.parse(value);
    const left = access ? sessionLeft(access, request.headers.get("cookie")) : 0;
    if (!left) return path === "/" ? file(["sign-in.html", "text/html"], base) : signedOut();

    // Another device may save at the same moment. Apply this change to the newer shelf instead.
    for (let tries = 0; tries < 3; tries++) {
      const response = await open(request.clone(), path, access);
      if (!response) continue;
      if (path === "/api/shelf" && needsRenewal(left))
        response.headers.append("Set-Cookie", sessionCookie(access, base));
      return response;
    }
    return json(409, { error: "Another device is saving. Try again." });
  }

  return async (request) => {
    let response;
    try {
      response = await respond(request);
    } catch (e) {
      response = failure(e);
    }
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    return response;
  };
}
