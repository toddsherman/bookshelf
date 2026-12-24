import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { defaultPath, findReader } from "../library.mjs";
import { newAccess, shortestCode, tidyCode } from "./access.mjs";
import { createStore } from "./store.mjs";

// The only details about a book that the app shows.
const shown = [
  "id",
  "title",
  "author",
  "series",
  "series_number",
  "audience",
  "format",
  "first_purchased",
  "product_asin",
];

// Copy the library without anyone else's reading, private notes or details the app doesn't show.
export function oneReaderOnly(source, target, readerName) {
  const from = new DatabaseSync(source, { readOnly: true });
  try {
    from.prepare("VACUUM INTO ?").run(target);
  } finally {
    from.close();
  }
  const db = new DatabaseSync(target);
  try {
    const { id } = findReader(db, readerName);
    db.exec("PRAGMA foreign_keys=OFF; BEGIN");
    for (const table of ["reads", "shelf_local", "shelf_suggestions", "shelf_finishes"])
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
        db.prepare(`DELETE FROM ${table} WHERE reader_id<>?`).run(id);
    db.prepare("DELETE FROM readers WHERE id<>?").run(id);
    db.exec(`DELETE FROM books WHERE id NOT IN (SELECT book_id FROM reads);
      UPDATE reads SET notes=NULL`);
    for (const { name, notnull } of db.prepare("PRAGMA table_info(books)").all())
      if (!notnull && !shown.includes(name)) db.exec(`UPDATE books SET "${name}"=NULL`);
    db.exec("COMMIT; VACUUM");
  } finally {
    db.close();
  }
}

export async function upload(store, { dbPath = defaultPath, rankingPath, readerName, replace = false } = {}) {
  const [books, claude] = await store.read("books", "claude");
  if (books.value && !replace)
    throw Error("The hosted bookshelf already has books. Add --replace to overwrite them with this Mac’s copy.");
  const dir = mkdtempSync(join(tmpdir(), "bookshelf-upload-"));
  try {
    oneReaderOnly(dbPath, join(dir, "books.db"), readerName);
    const copy = readFileSync(join(dir, "books.db")).toString("base64");
    if (!(await store.write("books", copy, books.version))) throw Error("Someone saved a book. Try again.");
  } finally {
    rmSync(dir, { recursive: true });
  }
  if (rankingPath && existsSync(rankingPath))
    await store.write("claude", readFileSync(rankingPath, "utf8"), claude.version);
}

export async function setCode(store, code) {
  const access = JSON.stringify(await newAccess(code));
  const [{ version }] = await store.read("access");
  if (!(await store.write("access", access, version))) throw Error("Someone is signing in. Try again.");
}

function askHidden(question) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) throw Error("Run this in a terminal window.");
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve) => {
    let answer = "";
    const listen = (text) => {
      for (const key of text) {
        if (key === "\u0003") process.exit(1);
        if (key === "\r" || key === "\n") {
          stdin.off("data", listen);
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write("\n");
          return resolve(answer);
        }
        answer = key === "\u007f" ? answer.slice(0, -1) : answer + key;
      }
    };
    stdin.on("data", listen);
  });
}

const commands = {
  async upload(store) {
    const rankingPath = fileURLToPath(new URL("../claude-ranking.json", import.meta.url));
    await upload(store, { rankingPath, replace: process.argv.includes("--replace") });
    console.log("The books, ratings and current ranking are online.");
  },
  async download(store) {
    const [{ value }] = await store.read("books");
    if (!value) throw Error("The hosted bookshelf has no books yet.");
    const dir = fileURLToPath(new URL("../.backups", import.meta.url));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `hosted-${new Date().toISOString().replaceAll(":", "-")}.db`);
    writeFileSync(path, Buffer.from(value, "base64"), { mode: 0o600 });
    chmodSync(path, 0o600);
    console.log("Saved " + path);
  },
  async code(store) {
    console.log(`Choose a code of at least ${shortestCode} characters. Three or four plain words work well.`);
    console.log("Capitals and extra spaces won’t matter. Setting a new code signs every device out.");
    const code = await askHidden("Code: ");
    if (tidyCode(code) !== tidyCode(await askHidden("Again: "))) throw Error("The codes don’t match.");
    await setCode(store, code);
    console.log("The code is set.");
  },
};

if (import.meta.main) {
  try {
    const command = commands[process.argv[2]];
    if (!command) throw Error("Use one of: " + Object.keys(commands).join(", "));
    const { neon } = await import("@neondatabase/serverless");
    if (!process.env.DATABASE_URL) throw Error("DATABASE_URL is missing. Run “vercel env pull” first.");
    const sql = neon(process.env.DATABASE_URL);
    await command(createStore((text, values = []) => sql.query(text, values)));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
