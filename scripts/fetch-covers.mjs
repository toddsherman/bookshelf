import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

// Download the catalog's covers from Open Library for your own use. They belong to their publishers,
// so they aren't in this repository. Covers already here are skipped.
const folder = new URL("../bookshelf/covers/", import.meta.url);
const sources = JSON.parse(readFileSync(new URL("../recommendations/sources.json", import.meta.url), "utf8"));
mkdirSync(folder, { recursive: true });
let saved = 0;
let failed = 0;
for (const [slug, [, cover]] of Object.entries(sources)) {
  const path = new URL(slug + ".jpg", folder);
  if (existsSync(path)) continue;
  try {
    const response = await fetch(`https://covers.openlibrary.org/b/id/${cover}-L.jpg?default=false`, {
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw Error("error " + response.status);
    writeFileSync(new URL(slug + ".tmp", folder), Buffer.from(await response.arrayBuffer()));
    renameSync(new URL(slug + ".tmp", folder), path);
    saved++;
  } catch (e) {
    failed++;
    console.error(`${slug}: ${e.message}`);
  }
  // One at a time, with a pause, to go easy on a free service.
  await new Promise((resolve) => setTimeout(resolve, 250));
}
console.log(`${saved} covers saved, ${failed} failed.`);
