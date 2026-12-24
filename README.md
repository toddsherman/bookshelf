# Bookshelf

My kid reads faster than I can find him new books, so I built him an app. It ranks 100 books he might like next from what he has already read and how he rated it. [The write-up](https://www.todd.sh/bookrecs) tells the story.

This is the code behind it. The live app is behind a sign-in, and his books and ratings aren’t here.

## What it does

- **Discover** shows 100 picks in order, with genre filters. Each pick shows its genres, similar books the reader liked and the book it follows in a series.
- **My books** holds what the reader has finished, rated with a thumbs down, a thumbs up or two thumbs up. It sorts by latest rating or by title. “Didn’t read” corrects a mistake.
- **Saved** holds books to read later.
- **Nope** holds books the reader doesn’t want to read. That counts as a mild no, weaker than a thumbs down.
- **Add a book** finds anything read at school or borrowed after a few letters, from a list of 7,000 popular books. It looks on Open Library when nothing matches.

It’s plain JavaScript on Node’s built-in HTTP server and SQLite, with no framework or build step. It can be added to an iPad’s Home Screen.

## Try it

You need Node 26.

```sh
node scripts/create-library.mjs
node scripts/fetch-covers.mjs
node server.mjs
```

Then open [127.0.0.1:43117](http://127.0.0.1:43117/). The first command makes an empty `books.db`. The second downloads the catalog’s covers from Open Library and is optional. Without it, books get a plain cover.

## How the picks are ranked

Picks come from a catalog of 202 middle-grade and young adult books in [picks.txt](recommendations/picks.txt). They were chosen from descriptions and content guides to avoid prominent sexual themes, but nobody has checked every page.

Plain rules run first. A book on the shelf can’t be picked, and a sequel appears only after the book before it was read without a thumbs down. Then a [local ranking](recommendations/taste.mjs) compares each book’s topics, author and series with the reader’s ratings. Recent reading counts more, and a long series gets one vote in each direction.

If there’s an Anthropic API key, [Claude Sonnet 5.6](recommendations/claude.mjs) then orders the list. It gets the rated books with rough dates, the books turned down and the catalog, but never the reader’s name. It can only pick from the catalog. The result is saved and reused until a rating or the Nope list changes. The app waits 30 seconds after the last change and asks at most five times a day. A ranking cost about 8 cents in December 2026.

Set `ANTHROPIC_API_KEY`, or on a Mac double-click **Set Up Claude.command** to keep the key in your login Keychain. Without a key, the local ranking does the whole job.

## The search list

[booklist.txt](recommendations/booklist.txt) holds 7,000 popular children’s and young adult books for **Add a book**. They were gathered from Open Library in December 2026, then sorted by age and genre with a language model running on a Mac. Nobody has checked every title, so Discover never picks from it. Each line can be edited by hand. The columns are explained in [booklist.mjs](recommendations/booklist.mjs).

Covers for these books come from Open Library through the app’s own server.

## Your own books

`books.db` has three tables: `readers`, `books` and `reads`. See [create-library.mjs](scripts/create-library.mjs) for the columns. You can fill them from your own purchase history or add books in the app.

Two optional files stay out of Git:

- `settings.json` names the reader when several people share the database. Start from [settings.example.json](settings.example.json).
- `recommendations/shelf-series.json` gives genres and topics to series that aren’t in the catalog. Start from [shelf-series.example.json](recommendations/shelf-series.example.json).

Covers for books outside the catalog go in `ratings-page/covers/`, named by book ID, such as `12.jpg`.

## Putting it online

The same app runs on Vercel behind a sign-in, with the SQLite file kept as one value in Postgres. A save goes through only if nobody else saved first, and otherwise it’s applied again to the newer copy.

1. Set `origin` and `base` in [api/index.mjs](api/index.mjs) to your own address, and change the todd.sh link in `bookshelf/index.html` and `bookshelf/sign-in.html`.
2. Run `npm install`, create a Vercel project with a Postgres database, and add `ANTHROPIC_API_KEY`.
3. Run `vercel env pull .env.local --environment=production`, then:

```sh
node --env-file=.env.local hosted/admin.mjs upload
node --env-file=.env.local hosted/admin.mjs code
vercel deploy --prod
```

`upload` copies one reader’s books and leaves out everyone else’s. `code` sets the sign-in code, storing only a salted hash, and signs every device out. `node --env-file=.env.local hosted/admin.mjs download` saves a backup. `.vercelignore` lists the only files that are deployed.

## Tests

```sh
npm install
npm test
```

The tests use an invented library and simulated Claude replies. `node --test tests/discover.cjs tests/add.cjs` checks the app in a browser and needs the `playwright` package and Google Chrome. To run the sign-in and storage tests on a real database, install `pg` and set `TEST_DATABASE_URL` to an empty Postgres database.

## Credits

Built with Claude Code. Title and author lookups came from [Open Library](https://openlibrary.org/). Book covers belong to their publishers and aren’t included.
