import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { createApp, json } from "./app.mjs";
import { defaultPath, openLibrary } from "./library.mjs";
import { createRanker, rankingFile } from "./recommendations/claude.mjs";

// The version that runs on your own computer. It answers only on 127.0.0.1 and needs no sign-in.
export async function start({
  dbPath = defaultPath,
  port = 43117,
  readerName,
  request,
  ranker = createRanker({ storage: rankingFile(join(dirname(dbPath), "claude-ranking.json")) }),
} = {}) {
  const library = openLibrary(dbPath, ranker.order, readerName);
  const app = createApp({ library, ranker, token: randomUUID(), request });
  async function handle(req) {
    const host = "127.0.0.1:" + server.address().port;
    const { origin } = req.headers;
    const post = req.method === "POST";
    if (req.headers.host !== host || (origin && origin !== "http://" + host) || (post && !origin))
      return json(403, { error: "Open the local bookshelf to continue." });
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 16384) return json(413, { error: "The entry is too long." });
      chunks.push(chunk);
    }
    const request = new Request("http://" + host + req.url, {
      method: req.method,
      headers: req.headers,
      body: post ? Buffer.concat(chunks) : undefined,
    });
    return app(request, new URL(request.url).pathname);
  }
  const server = createServer(async (req, res) => {
    let response;
    try {
      response = await handle(req);
    } catch {
      response = json(400, { error: "Reload the bookshelf and try again." });
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.once("close", () => library.close());
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", ok);
  });
  return { server, url: "http://127.0.0.1:" + server.address().port };
}
if (import.meta.main) {
  process.umask(0o077);
  const { url } = await start();
  console.log("Bookshelf is running at " + url + "\nPress Control-C to stop.");
}
