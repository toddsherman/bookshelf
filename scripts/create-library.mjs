import { chmodSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { defaultPath } from "../library.mjs";

// An empty library with one row per reader. The app adds its own tables on the first save.
export function createLibrary(path, readers) {
  if (existsSync(path)) throw Error(path + " already exists.");
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE readers (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    CREATE TABLE books (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL,
      series TEXT,
      series_number REAL,
      audience TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'other',
      first_purchased TEXT,
      product_asin TEXT,
      notes TEXT);
    CREATE TABLE reads (
      book_id INTEGER NOT NULL REFERENCES books(id),
      reader_id INTEGER NOT NULL REFERENCES readers(id),
      status TEXT NOT NULL DEFAULT 'read' CHECK (status IN ('read', 'reading', 'want', 'abandoned')),
      finished_on TEXT,
      notes TEXT,
      rating TEXT CHECK (rating IN ('down', 'up', 'double_up')),
      rated_on TEXT,
      PRIMARY KEY (book_id, reader_id));`);
  for (const name of readers) db.prepare("INSERT INTO readers(name) VALUES(?)").run(name);
  chmodSync(path, 0o600);
  return db;
}

if (import.meta.main) {
  try {
    createLibrary(defaultPath, ["Reader"]).close();
    console.log("Created books.db. Run “node server.mjs” to open the bookshelf.");
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
