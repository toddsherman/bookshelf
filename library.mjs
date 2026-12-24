import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { key, normalize } from "./recommendations/identity.mjs";
import { recommend } from "./recommendations/rank.mjs";
import { finishWindows } from "./recommendations/taste.mjs";
import { favoriteGenres, genreList, shelfGenres } from "./recommendations/genres.mjs";
import { similarBooks } from "./recommendations/similar.mjs";
import { applyOrder } from "./recommendations/claude.mjs";
import { settings } from "./settings.mjs";
import { listById, listByKey } from "./recommendations/booklist.mjs";
import { byId, byKey, picks, seriesGenres, topics, topicsList } from "./recommendations/catalog.mjs";

export const defaultPath = fileURLToPath(new URL("./books.db", import.meta.url));
export const discoveryLimit = 100;

// Suggestions added by hand belong on the visible list even if they have few topic matches.
// Preserve the order from the ranker and fill the other slots from the strongest picks.
export function discoveryList(catalog, history, order = null) {
  const ranked = applyOrder(recommend(catalog, history, catalog.length), order);
  const personal = ({ book }) => book.id.startsWith("suggestion:");
  if (ranked.length <= discoveryLimit) return ranked;
  const available = Math.max(0, discoveryLimit - ranked.filter(personal).length);
  const selected = new Set(ranked.filter((entry) => !personal(entry)).slice(0, available));
  return ranked.filter((entry) => selected.has(entry) || personal(entry)).slice(0, discoveryLimit);
}
export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const check = (condition, message, status) => {
  if (!condition) throw new InputError(message, status);
};
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
function text(value, label) {
  check(
    typeof value === "string" &&
      value.trim().length <= 180 &&
      /[\p{L}\p{N}]/u.test(value) &&
      !/[\x00-\x1f]/.test(value),
    "Enter a valid " + label + ".",
  );
  return value.trim().replace(/\s+/g, " ");
}
// A numbered sequel is only recommended once the book before it has been read. Name that book.
function follows(book, history) {
  if (!book.series || !(book.number > 1)) return null;
  const previous = history.find(
    (source) =>
      source.status === "read" &&
      source.number === book.number - 1 &&
      normalize(source.series) === normalize(book.series),
  );
  return previous?.title ?? null;
}
// The tab that holds each kind of book. A Nope is a book the reader chose not to read. The
// database has no word for that, so it's stored there under its closest one, "abandoned", without a rating.
const tabs = { read: "My books", want: "Saved", nope: "Nope" };
const stored = (status) => (status === "nope" ? "abandoned" : status);
// Whose shelf this is. A database with one reader needs no setting. In a shared one, settings.json
// names the reader.
export function findReader(db, name = settings.reader) {
  const readers = db.prepare("SELECT id,name FROM readers").all();
  return readers.length === 1 ? readers[0] : readers.find((reader) => reader.name === name);
}
export function openLibrary(dbPath = defaultPath, claudeOrder = () => null, readerName = settings.reader) {
  if (!existsSync(dbPath)) throw Error("The library database was not found.");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  const reader = findReader(db, readerName);
  if (!reader) {
    db.close();
    throw Error("The reader was not found. Name one in settings.json.");
  }
  const local = () =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shelf_local'").get());
  const hasFinishes = () =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shelf_finishes'").get());
  function history() {
    const finishes = new Map();
    if (hasFinishes()) {
      for (const row of db
        .prepare("SELECT book_id,period,as_of FROM shelf_finishes WHERE reader_id=?")
        .all(reader.id))
        finishes.set(row.book_id, row);
    }
    const saved = local()
      ? new Map(
          db
            .prepare("SELECT book_id,tags FROM shelf_local WHERE reader_id=?")
            .all(reader.id)
            .map((row) => [row.book_id, JSON.parse(row.tags)]),
        )
      : new Map();
    return db
      .prepare(
        `SELECT b.id AS bid,b.title,b.author,b.series,b.series_number AS number,b.first_purchased AS purchased,b.audience,b.product_asin AS asin,
  r.finished_on AS finished,r.rated_on AS rated,r.rating,r.status
  FROM books AS b JOIN reads AS r ON r.book_id=b.id WHERE r.reader_id=?
  ORDER BY r.rated_on DESC,b.first_purchased DESC,b.id DESC`,
      )
      .all(reader.id)
      .map(({ bid, ...row }) => {
        const book = { ...row, status: row.status === "abandoned" ? "nope" : row.status };
        const match = byKey.get(key(book));
        const listed = listByKey.get(key(book));
        const asset = existsSync(new URL("./ratings-page/covers/" + bid + ".jpg", import.meta.url))
          ? "/history-covers/" + bid + ".jpg"
          : null;
        const entry = {
          ...book,
          id: "book:" + bid,
          audience: match?.audience ?? book.audience,
          finishWindow: finishes.get(bid)?.period ?? null,
          finishAsOf: finishes.get(bid)?.as_of ?? null,
          canUnsave: book.status === "want" && !book.rating && saved.has(bid),
          cover: asset || match?.cover || listed?.cover || null,
          description: match?.description,
          series: book.series ?? match?.series ?? null,
          number: book.number ?? match?.number ?? null,
          tags: saved.get(bid) ?? match?.tags ?? topics(book),
        };
        return {
          ...entry,
          genres: match?.genres ?? seriesGenres.get(normalize(entry.series)) ?? shelfGenres(entry, listed?.genres),
        };
      });
  }
  function suggestions() {
    if (!local()) return [];
    return db
      .prepare("SELECT id,title,author,tags FROM shelf_suggestions WHERE reader_id=? ORDER BY id")
      .all(reader.id)
      .map((r) => ({ ...r, tags: JSON.parse(r.tags) }))
      .map((r) => ({
        ...r,
        id: "suggestion:" + r.id,
        genres: shelfGenres(r),
        cover: null,
        series: null,
        number: null,
        description: "Suggested for you.",
      }));
  }
  function shelf() {
    const entries = history();
    const ranked = discoveryList([...picks, ...suggestions()], entries, claudeOrder());
    const describe = (book) => ({
      ...book,
      follows: follows(book, entries),
      similar: similarBooks(book, entries),
    });
    const favorites = favoriteGenres(entries, today());
    return {
      today: today(),
      finishWindows: Object.entries(finishWindows).map(([value, { label }]) => ({ value, label })),
      history: entries.map((book) => (book.status === "read" ? book : describe(book))),
      topics: topicsList,
      genres: { favorites, others: genreList.filter((genre) => !favorites.includes(genre)) },
      recommendations: ranked.map(({ book }) => describe(book)),
    };
  }
  function backup() {
    const dir = join(dirname(dbPath), ".backups");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, "before-bookshelf-" + new Date().toISOString().replaceAll(":", "-") + ".db");
    db.prepare("VACUUM INTO ?").run(path);
    chmodSync(path, 0o600);
  }
  function save(data) {
    check(data && typeof data === "object" && !Array.isArray(data), "Check the form and try again.");
    const period = data.finishWindow;
    if (period !== undefined) {
      check(
        data.status === "read" &&
          data.finished === undefined &&
          (period === null || (typeof period === "string" && Object.hasOwn(finishWindows, period))),
        "Choose one of the finish times shown.",
      );
    }
    // Undo a bookmark or a Nope. The book goes back to where Discover can pick it.
    if (data.status === "unsave" || data.status === "unnope") {
      const from = data.status === "unsave" ? "want" : "nope";
      db.exec("BEGIN IMMEDIATE");
      try {
        const entry = history().find(
          (book) => book.id === data.id && book.status === from && (from === "nope" || book.canUnsave),
        );
        check(entry, `This book isn’t in ${tabs[from]}.`, 409);
        if (!byKey.has(key(entry)) && !listByKey.has(key(entry))) {
          db.prepare("INSERT INTO shelf_suggestions(reader_id,title,author,tags) VALUES(?,?,?,?)").run(
            reader.id,
            entry.title,
            entry.author,
            JSON.stringify(entry.tags),
          );
        }
        db.prepare("DELETE FROM reads WHERE reader_id=? AND book_id=? AND status=? AND rating IS NULL").run(
          reader.id,
          Number(entry.id.slice(5)),
          stored(from),
        );
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return shelf();
    }
    // A correction, so forget the rating and dates too. The book itself stays in the database.
    if (data.status === "not_read") {
      if (!local()) backup();
      const entry = history().find((book) => book.id === data.id && book.status === "read");
      check(entry, "This book isn’t in My books.", 409);
      db.prepare("DELETE FROM reads WHERE reader_id=? AND book_id=? AND status='read'").run(
        reader.id,
        Number(entry.id.slice(5)),
      );
      return shelf();
    }
    const want = data.status === "want",
      nope = data.status === "nope",
      suggest = data.status === "suggest";
    check(want || nope || suggest || data.status === "read", "Choose how to add this book.");
    check(!nope || data.id != null, "Choose a book from the list.");
    check(
      want || nope || suggest
        ? data.rating == null && data.finished == null
        : ["up", "double_up", "down"].includes(data.rating),
      "Choose a rating.",
    );
    const date = data.finished;
    if (date != null) {
      const stamp =
        typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date + "T00:00:00Z") : NaN;
      check(
        Number.isFinite(stamp) &&
          new Date(stamp).toISOString().slice(0, 10) === date &&
          date <= today() &&
          date >= "0001-01-01",
        "Use a real finish date no later than today.",
      );
    }
    check(
      !suggest || (data.id == null && data.reviewed === true),
      "Confirm that the book fits the reading preferences.",
    );
    const requested = byId.get(data.id) ?? listById.get(data.id) ?? suggestions().find((b) => b.id === data.id);
    let manual;
    if (data.id == null) {
      const tags = data.tags ?? [];
      check(
        Array.isArray(tags) && tags.length <= topicsList.length && tags.every((t) => topicsList.includes(t)),
        "Choose topics from the list.",
      );
      manual = {
        title: text(data.title, "title"),
        author: text(data.author, "name for the author"),
        tags: [...new Set(tags)],
      };
    } else check(requested || (typeof data.id === "string" && /^book:\d+$/.test(data.id)), "Unknown book.");
    if (!local() || (period != null && !hasFinishes())) backup();
    db.exec("BEGIN IMMEDIATE");
    let bid;
    try {
      const entries = history();
      const owned = entries.find((b) => b.id === data.id);
      const choice = requested ?? owned ?? manual;
      check(choice, "This book is unavailable.", 404);
      // A bookmark can become a Nope. A book already read can't.
      if (owned) check(!want && !(nope && owned.status !== "want"), `Already in ${tabs[owned.status]}.`, 409);
      const match = byKey.get(key(choice));
      const item = match ?? choice;
      const twin = !owned && entries.find((b) => key(b) === key(item));
      check(!twin, `Already on your shelf. Open ${tabs[twin?.status]} to review it.`, 409);
      db.exec(`CREATE TABLE IF NOT EXISTS shelf_local (
      reader_id INTEGER NOT NULL,book_id INTEGER NOT NULL,tags TEXT NOT NULL,
      PRIMARY KEY(reader_id, book_id),FOREIGN KEY(book_id,reader_id) REFERENCES reads(book_id,reader_id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS shelf_suggestions(
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       reader_id INTEGER NOT NULL REFERENCES readers(id),
       title TEXT NOT NULL,author TEXT NOT NULL,tags TEXT NOT NULL)`);
      const prior = suggestions().find((b) => key(b) === key(item));
      if (suggest) {
        check(!match && !prior, "This book is already in the suggestion catalog.", 409);
        db.prepare("INSERT INTO shelf_suggestions(reader_id,title,author,tags) VALUES(?,?,?,?)").run(
          reader.id,
          manual.title,
          manual.author,
          JSON.stringify(manual.tags.length ? manual.tags : topics(manual)),
        );
      } else {
        const existing = owned
          ? { id: Number(owned.id.slice(5)) }
          : db
              .prepare("SELECT id,title,author,series,series_number AS number FROM books ORDER BY id")
              .all()
              .find((b) => key(b) === key(item));
        bid =
          existing?.id ??
          db
            .prepare(
              `INSERT INTO books(title,author,series,series_number,audience,format)
      VALUES(?,?,?,?,?,'other')`,
            )
            .run(item.title, item.author, item.series ?? null, item.number ?? null, item.audience ?? "Unspecified")
            .lastInsertRowid;
        const tags = manual?.tags.length
          ? manual.tags
          : choice.tags.length
            ? choice.tags
            : (match?.tags ?? prior?.tags ?? topics(existing ?? item));
        const day = today();
        const finish = period !== undefined ? null : date === undefined ? (owned?.finished ?? null) : date;
        db.prepare(
          `INSERT INTO reads(book_id,reader_id,status,rating,rated_on,finished_on) VALUES(?,?,?,?,?,?)
     ON CONFLICT(book_id,reader_id) DO UPDATE SET status=excluded.status,rating=excluded.rating,
     rated_on=excluded.rated_on,finished_on=excluded.finished_on`,
        ).run(bid, reader.id, stored(data.status), want || nope ? null : data.rating, want ? null : day, finish);
        db.prepare(
          "INSERT INTO shelf_local(reader_id,book_id,tags) VALUES(?,?,?) ON CONFLICT(reader_id,book_id) DO UPDATE SET tags=excluded.tags",
        ).run(reader.id, bid, JSON.stringify(tags));
        if (period != null) {
          db.exec(`CREATE TABLE IF NOT EXISTS shelf_finishes (
            reader_id INTEGER NOT NULL, book_id INTEGER NOT NULL, period TEXT NOT NULL, as_of TEXT NOT NULL,
            PRIMARY KEY(reader_id,book_id),
            FOREIGN KEY(book_id,reader_id) REFERENCES reads(book_id,reader_id) ON DELETE CASCADE)`);
          db.prepare(
            `INSERT INTO shelf_finishes(reader_id,book_id,period,as_of) VALUES(?,?,?,?)
            ON CONFLICT(reader_id,book_id) DO UPDATE SET period=excluded.period,as_of=excluded.as_of`,
          ).run(reader.id, bid, period, day);
        } else if ((period === null || date != null) && hasFinishes()) {
          db.prepare("DELETE FROM shelf_finishes WHERE reader_id=? AND book_id=?").run(reader.id, bid);
        }
        if (prior)
          db.prepare("DELETE FROM shelf_suggestions WHERE reader_id=? AND id=?").run(
            reader.id,
            Number(prior.id.slice("suggestion:".length)),
          );
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { ...shelf(), changed: bid ? "book:" + bid : null };
  }
  const hasCover = (path) => history().some((book) => book.cover === path);
  return { shelf, save, hasCover, close: () => db.close() };
}
