"use strict";
// The server fills this in with the address the bookshelf is served under.
const base = "{{base}}";
const $ = (s) => document.querySelector(s);
const grid = $("#grid"),
  heading = $("#heading"),
  controls = $("#controls"),
  end = $("#end"),
  dialog = $("#details");
const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const paths = {
  thumbnails:
    '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5"/>',
  bookmark: '<path d="M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z"/>',
  nope: '<circle cx="12" cy="12" r="9"/><path d="m5.7 5.7 12.6 12.6"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  back: '<path d="M20 12H4m6 6-6-6 6-6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  up: '<path d="M7 21H3V10h4m0 11V10l5-7c2 0 3 1 2 5l-.3 1.5H19c1.6 0 2.3 1.3 2 3l-1.5 6.3A3 3 0 0 1 16.6 21H7Z"/>',
  star: '<path fill="currentColor" d="m12 3 2.7 5.8 6.3.8-4.6 4.4 1.2 6.3L12 17.2l-5.6 3.1 1.2-6.3L3 9.6l6.3-.8z"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
};
const icon = (k) =>
  `<svg class="icon ${k}" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths[k === "down" ? "up" : k]}</svg>`;
const ratings = { down: "Thumbs down", up: "Thumbs up", double_up: "Two thumbs up" };
const hands = (k) => (k === "double_up" ? icon("up") + icon("up") : icon(k));
let library,
  opened = 0,
  ranking = false,
  newRanking = false,
  rankTimer,
  query = "",
  filter = "all",
  busy = false,
  timer;
const chosen = new Set();
// Discover has the picks, My books has what the reader has finished, Saved has the bookmarks and
// Nope has the books turned down unread.
const view = () => ({ "#books": "books", "#saved": "saved", "#nope": "nope" })[location.hash] ?? "discover";
const discovering = () => view() === "discover";
const readBooks = () => library.history.filter((b) => b.status === "read");
const savedBooks = () => library.history.filter((b) => b.status === "want");
const nopeBooks = () => library.history.filter((b) => b.status === "nope");
const layoutKey = "bookshelf.layout";
const sortKey = "bookshelf.sort";
let layout = "thumbnails";
let sort = "rated";
try {
  if (localStorage.getItem(layoutKey) === "list") layout = "list";
  if (localStorage.getItem(sortKey) === "title") sort = "title";
} catch {
  // Both still work when browser storage is disabled.
}
function remember(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Retain the choice for this page.
  }
}
// Like a library, file "The Lion of Mars" under L, and book 2 before book 10.
const titleKey = (b) => b.title.replace(/^(the|an?)\s+/i, "");
const alphabet = new Intl.Collator("en", { numeric: true, ignorePunctuation: true });
function applyLayout() {
  grid.classList.toggle("compact", layout === "list");
  for (const button of heading.querySelectorAll("[data-layout]")) {
    button.setAttribute("aria-pressed", String(button.dataset.layout === layout));
  }
}
function viewControls() {
  heading.insertAdjacentHTML(
    "beforeend",
    `<div class="view-tools">
      <div class="layouts" role="group" aria-label="Book layout">
        <button type="button" data-layout="thumbnails" aria-controls="grid">${icon("thumbnails")}Thumbnails</button>
        <button type="button" data-layout="list" aria-controls="grid">${icon("list")}List</button>
      </div>
    </div>`,
  );
  heading.querySelector(".layouts").onclick = (event) => {
    const next = event.target.closest("[data-layout]")?.dataset.layout;
    if (!next || next === layout) return;
    layout = next;
    applyLayout();
    remember(layoutKey, layout);
  };
  applyLayout();
}
const byId = (id) => [...library.recommendations, ...library.history].find((b) => b.id === id);
const stars =
  '<svg class="stars" aria-hidden="true" viewBox="0 0 48 46"><path d="M21 3q2 14 15 16-13 2-15 16-2-14-15-16Q19 17 21 3M39 26q1 7 8 8-7 1-8 9-1-8-8-9 7-1 8-8M5 0q1 5 6 6-5 1-6 6Q4 7 0 6 4 5 5 0"/></svg>';
const series = (b) => (b.series ? esc(b.series) + (b.number ? " · Book " + b.number : "") : "");
const cover = (b) =>
  b.cover
    ? `<img loading="lazy" src="${esc(base + b.cover)}" alt="">`
    : `<span class="plain">${esc(b.title)}<small>${esc(b.author)}</small></span>`;
const dateLabel = (date) =>
  new Date(date + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
function note(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (el.hidden = true), 3500);
}
function ratingLabel(b) {
  if (b.rating) return `<span class="review ${b.rating}">${hands(b.rating)} ${ratings[b.rating]}</span>`;
  return "Read";
}
const genreTags = (b) =>
  b.genres?.length
    ? `<ul class="genres" aria-label="Genres">${b.genres.map((g) => `<li>${esc(g)}</li>`).join("")}</ul>`
    : "";
// Purchased books open their own product page. Others open a book search for the title and author.
const amazonUrl = (b) =>
  /^[A-Z0-9]{10}$/.test(b.asin ?? "")
    ? "https://www.amazon.com/dp/" + b.asin
    : "https://www.amazon.com/s?" + new URLSearchParams({ k: b.title + " " + b.author, i: "stripbooks" });
const amazonLink = (b, label) =>
  `<a class="amazon" href="${esc(amazonUrl(b))}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(b.title)} on Amazon in a new tab">${label}${icon("external")}</a>`;
const titleList = (titles) => titles.map((t) => `<cite>${esc(t)}</cite>`).join(", ");
function facts(b, limit = 3) {
  const similar = (b.similar ?? []).slice(0, limit);
  return [
    b.follows &&
      `<div class="next"><dt>Next in series</dt><dd>Book ${b.number}, after <cite>${esc(b.follows)}</cite></dd></div>`,
    similar.length && `<div class="similar"><dt>Similar to</dt><dd>${titleList(similar)}</dd></div>`,
  ]
    .filter(Boolean)
    .join("");
}
function card(b, i, rank) {
  const read = b.status === "read";
  const bookmark = !b.status
    ? `<button class="save" title="Save for later" data-action="want" aria-label="Save ${esc(b.title)} for later">${icon("bookmark")}</button>`
    : b.canUnsave
      ? `<button class="save saved" title="Remove from Saved" data-action="unsave" aria-label="Remove ${esc(b.title)} from Saved">${icon("bookmark")}</button>`
      : "";
  return `<article data-id="${esc(b.id)}">
 <div class="art">
 <button class="jacket" data-action="open" aria-label="Open ${esc(b.title)}">${cover(b)}</button>
 ${rank ? `<span class="rank" aria-hidden="true">${rank}</span>` : ""}${bookmark}
 </div>
 <h2 id="book-title-${i}"><button class="title" data-action="open">${esc(b.title)}</button></h2>
 <p class="author">${esc(b.author)}${b.audience === "Young Adult" ? ' <abbr class="ya" title="Young adult">YA</abbr>' : ""}</p>
 <div class="about">${read ? `<p class="reason">${ratingLabel(b)}</p>` : ""}${genreTags(b)}</div>
 ${read ? "" : `<dl class="facts">${facts(b, 2)}</dl>`}
 ${amazonLink(b, "Amazon")}
 <button class="read" data-action="open" aria-describedby="book-title-${i}">${icon("check")}<span class="full-label">${b.rating ? "Edit rating" : "I’ve read this"}</span><span class="short-label">${b.rating ? "Edit" : "Rate"}</span></button>
 </article>`;
}
// Several genres narrow the list to books that have all of them.
const inGenres = (book) => [...chosen].every((genre) => book.genres?.includes(genre));
const filteredPicks = () => library.recommendations.filter(inGenres);

function genreFilters() {
  const { favorites = [], others = [] } = library.genres ?? {};
  const matches = filteredPicks();
  const pill = (genre) => {
    const count = matches.filter((b) => b.genres.includes(genre)).length;
    const active = chosen.has(genre);
    // Leave out genres with no picks at all. Keep the rest in place, but a tap must not empty the list.
    if (!active && !library.recommendations.some((b) => b.genres.includes(genre))) return "";
    return `<button type="button" class="pill" data-genre="${esc(genre)}" aria-pressed="${active}" ${count || active ? "" : "disabled"}>${esc(genre)}<span aria-hidden="true">${count}</span></button>`;
  };
  const row = (label, genres, starred) => {
    const pills = genres.map(pill).join("");
    return pills
      ? `<div class="pill-row" role="group" aria-label="${esc(label)}"><h2>${starred ? icon("star") : ""}${esc(label)}</h2><div class="pills">${pills}</div></div>`
      : "";
  };
  controls.innerHTML = `<div class="genre-filters">${row("Your favorites", favorites, true)}${row("More genres", others)}
    <p class="filter-status"><span role="status">${chosen.size ? `${matches.length} of ${library.recommendations.length} picks are ${[...chosen].map(esc).join(" + ")}` : ""}</span>${chosen.size ? '<button type="button" id="clear-genres">Show all picks</button>' : ""}</p></div>`;
  const refresh = (selector) => {
    genreFilters();
    list();
    (controls.querySelector(selector) ?? controls.querySelector(".pill"))?.focus({ preventScroll: true });
  };
  controls.querySelector(".genre-filters").onclick = (event) => {
    const genre = event.target.closest("[data-genre]")?.dataset.genre;
    if (genre) {
      if (!chosen.delete(genre)) chosen.add(genre);
      refresh(`[data-genre="${genre}"]`);
    } else if (event.target.closest("#clear-genres")) {
      chosen.clear();
      refresh(".pill");
    }
  };
}

function list() {
  let items;
  let empty;
  end.innerHTML = "";
  if (view() === "books") {
    items = readBooks().filter(
      (b) =>
        (filter === "all" || b.rating === filter) &&
        [b.title, b.author, b.series].join(" ").toLowerCase().includes(query.toLowerCase().trim()),
    );
    if (sort === "title") items.sort((a, b) => alphabet.compare(titleKey(a), titleKey(b)));
    empty = "No books match. Try another title or filter.";
    $("#total").textContent = items.length + " " + (items.length === 1 ? "book" : "books");
  } else if (view() === "saved") {
    items = savedBooks();
    empty = "Nothing saved yet. Tap the bookmark on a book in Discover to keep it here.";
  } else if (view() === "nope") {
    items = nopeBooks();
    empty = "Nothing here. Open a book in Discover and tap “I don’t want to read this” to move it here.";
  } else {
    items = filteredPicks();
    empty = chosen.size
      ? "No picks left in these genres. Show all picks or try another genre."
      : "You’ve reached the end of this collection. More titles can be added to the local catalog.";
  }
  if (items.length > 10) {
    end.innerHTML = `<button class="outline" id="back-top">${icon("arrow")} Back to top</button>`;
    $("#back-top").onclick = () => {
      $("#" + view()).focus({ preventScroll: true });
      window.scrollTo(0, 0);
    };
  }
  // A filtered pick keeps its place in the full ranking.
  const ranks = discovering() ? new Map(library.recommendations.map((b, i) => [b.id, i + 1])) : new Map();
  grid.innerHTML = items.map((b, i) => card(b, i, ranks.get(b.id))).join("") || `<p class="empty">${empty}</p>`;
}
function render() {
  if (!library) return;
  const count = library.history.filter((b) => b.rating).length;
  const remaining = library.recommendations.length;
  $("#add").disabled = false;
  const saved = savedBooks().length;
  const nopes = nopeBooks().length;
  for (const id of ["discover", "books", "saved", "nope"]) {
    if (id === view()) $("#" + id).setAttribute("aria-current", "page");
    else $("#" + id).removeAttribute("aria-current");
  }
  const tab = (name, count) => `<span>${name}${count ? ` <span class="count">${count}</span>` : ""}</span>`;
  $("#saved").innerHTML = tab("Saved", saved);
  $("#nope").innerHTML = tab("Nope", nopes);
  if (view() === "saved") {
    controls.innerHTML = "";
    heading.innerHTML = `<div><h1>Saved <em>for later</em></h1><p>${saved ? `${saved} ${saved === 1 ? "book" : "books"} to read next. Rate one when you finish it and it moves to My books.` : "Books you bookmark in Discover show up here."}</p></div>`;
  } else if (view() === "nope") {
    controls.innerHTML = "";
    heading.innerHTML = `<div><h1>The <em>Nope</em> list</h1><p>${nopes ? `${nopes} ${nopes === 1 ? "book" : "books"} you don’t want to read. Open one if you change your mind.` : "Books you turn down in Discover show up here."}</p></div>`;
  } else if (view() === "books") {
    heading.innerHTML = `<div><h1>My <em>books</em></h1><p>${readBooks().length} books read${readBooks().length > count ? ` · ${readBooks().length - count} not rated yet` : ""}</p></div>`;
    controls.innerHTML = `<div class="filters"><label class="search">${icon("search")}<input type="search" id="query" aria-label="Search my books" placeholder="Search title, author or series" value="${esc(query)}"></label><select id="filter" aria-label="Filter my books"><option value="all">All ratings</option>${Object.entries(
      ratings,
    )
      .reverse()
      .map(([k, label]) => `<option value="${k}">${label}</option>`)
      .join(
        "",
      )}</select><select id="sort" aria-label="Sort my books"><option value="rated">Recently rated</option><option value="title">Title A–Z</option></select><span id="total" aria-live="polite"></span></div>`;
    $("#filter").value = filter;
    $("#filter").onchange = (e) => {
      filter = e.target.value;
      list();
    };
    $("#sort").value = sort;
    $("#sort").onchange = (e) => {
      sort = e.target.value;
      remember(sortKey, sort);
      list();
    };
    $("#query").oninput = (e) => {
      query = e.target.value;
      list();
    };
  } else {
    genreFilters();
    heading.innerHTML = `<div><h1>${remaining ? "Your top <em>" + remaining + "</em>" : "Your <em>picks</em>"}${stars}</h1>
  <p>${library.claude.ranked ? "Ranked by Claude from" : "Based on"} your ${count} ratings. Already read one? Rate it to get a new pick.</p>
  <p id="ranking-status" role="status"></p></div>`;
    rankingStatus();
  }
  viewControls();
  list();
}

async function call(path, body) {
  const response = await fetch(
    base + path,
    body && {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bookshelf": library.token },
      body: JSON.stringify(body),
    },
  );
  // The sign-in has ended. Reloading shows the sign-in page.
  if (response.status === 401) location.reload();
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
async function fetchShelf() {
  const data = await call("/api/shelf");
  opened = Date.now();
  return data;
}
// Browsers word a failed connection differently, but it is always a TypeError.
const connectionError = (e) =>
  e instanceof TypeError
    ? `Couldn’t reach the bookshelf. Check ${base ? "the internet connection" : "that it’s running"} and try again.`
    : e.message;
// Claude ranks on its own after new ratings. Saves come in bursts, so wait for a pause.
const settleTime = 30000;
function scheduleRanking(delay = 0) {
  clearTimeout(rankTimer);
  if (ranking) return;
  const { status } = library.claude;
  if (status === "due") rankTimer = setTimeout(requestRanking, delay);
  // Another device or an earlier visit asked for this one. Look for it shortly.
  if (status === "busy") rankTimer = setTimeout(refreshShelf, 15000);
}
function refreshShelf() {
  newRanking = true;
  showNewRanking();
}
async function requestRanking() {
  ranking = true;
  rankingStatus();
  try {
    await call("/api/claude", {});
    newRanking = true;
  } catch (e) {
    // Stay on the current order. The next save or page load asks again.
    library.claude = { ...library.claude, status: "waiting", message: connectionError(e) };
  } finally {
    ranking = false;
  }
  if (newRanking) await showNewRanking();
  else rankingStatus();
}
// Never move books under someone who is reading down the list, rating or saving.
async function showNewRanking() {
  const reading = discovering() && window.scrollY > 200;
  if (!newRanking || busy || dialog.open || reading) return;
  newRanking = false;
  busy = true;
  try {
    library = await fetchShelf();
    if (discovering()) {
      const { genre, layout: choice } = document.activeElement.dataset;
      const book = document.activeElement.closest("article")?.dataset.id;
      render();
      const focused = book
        ? `[data-id="${book}"] .title`
        : genre
          ? `[data-genre="${genre}"]`
          : choice && `[data-layout="${choice}"]`;
      if (focused) $(focused)?.focus({ preventScroll: true });
    }
    scheduleRanking(settleTime);
  } catch {
    // The new order is saved on the server and appears after the next save or refresh.
  } finally {
    busy = false;
  }
}
function rankingStatus() {
  const el = $("#ranking-status");
  if (!el) return;
  const { status, ranked, message } = library.claude;
  el.textContent =
    ranking || status === "busy"
      ? ranked
        ? "Claude is updating the ranking."
        : "Claude is ranking these books. This is the bookshelf’s own order until it finishes."
      : status !== "waiting" && status !== "off"
        ? ""
        : `${message} ${ranked ? "This is Claude’s last ranking." : "This is the bookshelf’s own order."}`;
}
// `added` is the title of a book saved from Add a book, which then goes back to the search for the next one.
async function submit(payload, added) {
  if (busy) return;
  busy = true;
  // The reply to this save already includes any ranking that finished before it.
  const rankedBefore = newRanking;
  const current = dialog.open;
  if (current) {
    $("#error").textContent = "";
    dialog.querySelectorAll("button").forEach((b) => (b.disabled = true));
  }
  try {
    const result = await call("/api/books", payload);
    if (current && !added) dialog.close();
    // The list can reorder after any rating. Keep the same row in view,
    // even if the new cards above it have taller titles.
    const slot = discovering() ? filteredPicks().findIndex((item) => item.id === payload.id) : -1;
    const before = grid.children[slot]?.getBoundingClientRect().top;
    const scrolled = window.scrollY > 0;
    library = result;
    if (rankedBefore) newRanking = false;
    if (view() === "books" && added) {
      filter = "all";
      query = "";
    }
    render();
    const replacement = grid.children[slot];
    if (replacement && before !== undefined) {
      if (scrolled) window.scrollBy(0, replacement.getBoundingClientRect().top - before);
      replacement.querySelector(".title")?.focus({ preventScroll: true });
    }
    if (added) {
      const place = { read: "is in My books", want: "is in Saved", nope: "is in Nope", suggest: "is a suggestion" };
      lookup = "";
      openSearch(place[payload.status] ? `${added} ${place[payload.status]}.` : `${added} is updated.`);
    } else {
      note(
        payload.status === "unsave"
          ? "Removed from Saved"
          : payload.status === "nope"
            ? "Moved to Nope"
            : payload.status === "unnope"
              ? "Removed from Nope. Discover can suggest it again."
              : payload.status === "not_read"
                ? "Removed from My books"
                : payload.status === "suggest"
                  ? "Added to the suggestions"
                  : payload.status === "want"
                    ? "Saved. Find it in the Saved tab."
                    : discovering()
                      ? "Rating saved. Your picks are updated."
                      : "Rating saved to My books",
      );
    }
    scheduleRanking(settleTime);
  } catch (e) {
    const message = connectionError(e);
    if (current && dialog.open) $("#error").textContent = message;
    else note(message);
  } finally {
    busy = false;
    if (current) dialog.querySelectorAll("button").forEach((b) => (b.disabled = false));
  }
  showNewRanking();
}
// "In the last week" stops making sense a week later, so show the dates it meant on the day it was chosen.
function finishDates(value, from) {
  const day = (days, months = 0) => {
    const date = new Date(from + "T12:00:00");
    const start = new Date(date.getFullYear(), date.getMonth() - months, 1, 12);
    // A month before March 31 is the end of February, not March 3.
    const last = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
    start.setDate(Math.min(date.getDate(), last) - days);
    return start;
  };
  const range = (start, format) =>
    "Around " + new Intl.DateTimeFormat("en-US", format).formatRange(start, day(0)).replace(/\s–\s/, " – ");
  const exact = { month: "short", day: "numeric", year: "numeric" };
  const monthly = { month: "short", year: "numeric" };
  if (value === "week") return range(day(7), exact);
  if (value === "month") return range(day(0, 1), exact);
  if (value === "six_months") return range(day(0, 6), monthly);
  if (value === "year") return range(day(0, 12), monthly);
  if (value === "older") return "Before " + day(0, 12).toLocaleDateString("en-US", monthly);
  return "";
}
function finishChoices(b) {
  const options = [...library.finishWindows, { value: "", label: "Not sure" }];
  const today = b?.finishWindow && b.finishAsOf === library.today;
  // An answer from an earlier day is kept as it was unless it's changed.
  const kept = b?.finished
    ? dateLabel(b.finished)
    : b?.finishWindow && !today && finishDates(b.finishWindow, b.finishAsOf);
  const selected = kept ? "keep" : today ? b.finishWindow : undefined;
  const shown = kept || (today && finishDates(b.finishWindow, b.finishAsOf));
  const choice = ({ value, label }) =>
    `<label><input type="radio" name="finishWindow" value="${esc(value)}" ${value === selected ? "checked" : ""}><span>${esc(label)}</span></label>`;
  return `<fieldset id="finish"><legend>When did you finish it? <span>Optional</span></legend>
    <div class="finished" ${shown ? "" : "hidden"}><span id="finish-dates">${esc(shown || "")}</span><button type="button" id="change-finish" aria-label="Change when you finished it">Change</button></div>
    <div class="choices finish" ${shown ? "hidden" : ""}>${kept ? '<input type="radio" name="finishWindow" value="keep" checked hidden>' : ""}${options.map(choice).join("")}</div></fieldset>`;
}
// Choosing a time shows its dates in place of the choices, with a way back.
function finishControls() {
  const [chosen, choices] = [dialog.querySelector(".finished"), dialog.querySelector(".choices.finish")];
  if (!chosen) return;
  const show = (dates) => {
    $("#finish-dates").textContent = dates;
    chosen.hidden = !dates;
    choices.hidden = Boolean(dates);
  };
  // Arrow keys pass through every choice, so only a tap or a click settles it.
  choices.onclick = (event) => {
    const input = event.target.closest("label")?.querySelector("input");
    const dates = event.detail && input && finishDates(input.value, library.today);
    if (!dates) return;
    input.checked = true;
    show(dates);
    $("#change-finish").focus({ preventScroll: true });
  };
  $("#change-finish").onclick = () => {
    show("");
    (choices.querySelector("input:checked:not([hidden])") ?? choices.querySelector("input:not([hidden])")).focus();
  };
}
function bookFacts(b) {
  const rows = facts(b);
  return rows ? `<dl class="facts details-facts">${rows}</dl>` : "";
}
// What he can do with a book he hasn't read. This sits above the rating so it shows without scrolling.
function unreadChoices(b) {
  if (b.status === "read") return "";
  const bookmark = b.canUnsave
    ? `<button type="button" id="unsave">${icon("bookmark")}Remove bookmark</button>`
    : `<button type="button" id="save">${icon("bookmark")}Save for later</button>`;
  return `<div class="unread">${
    b.status === "nope"
      ? '<button type="button" id="unnope">Remove from Nope</button>'
      : `${b.status && !b.canUnsave ? "" : bookmark}<button type="button" id="decline">${icon("nope")}I don’t want to read this</button>`
  }</div>`;
}
// Every book that can be found when adding one, most popular first. It loads once and then answers
// as fast as he can type.
let bookList;
const fold = (text) => text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/['’]/g, "");
const words = (text) => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
// The same test the server uses to tell that two books are the same.
const sameBook = (b) =>
  JSON.stringify(
    [b.title, b.author].map((text) =>
      text
        .normalize("NFKD")
        .toLowerCase()
        .replace(/[\p{M}\p{P}\s]/gu, ""),
    ),
  );
const plainName = (text) => words((text ?? "").replace(/^(the|an?)\s+/i, "")).join(" ");
const searchable = (b) => ({
  ...b,
  name: plainName(b.title),
  saga: plainName(b.series),
  // People type J. K. Rowling as "jk rowling".
  found:
    " " +
    [
      b.title,
      b.series,
      b.number && "book " + b.number,
      b.author,
      b.author.replace(/(?<=\b\p{L})\.\s*(?=\p{L}\.)/gu, ""),
    ]
      .flatMap((text) => words(text || ""))
      .join(" "),
});
function loadBooks() {
  bookList ??= call(library.bookList).then(
    (rows) =>
      rows
        .map(([id, title, author, series, number, genres, ya, cover, description]) => {
          const path = id.startsWith("list:") ? `/list-covers/${id.slice(5)}` : `/covers/${id.slice(5)}`;
          return {
            id,
            title,
            author,
            series: series || null,
            number: number || null,
            genres: genres.split(","),
            audience: ya ? "Young Adult" : "Middle Grade",
            description,
            cover: cover ? path + ".jpg" : null,
            smallCover: cover ? path + (id.startsWith("list:") ? "-small.jpg" : ".jpg") : null,
          };
        })
        .map(searchable),
    (e) => {
      bookList = undefined;
      throw e;
    },
  );
  return bookList;
}
// One wrong, missing, extra or swapped letter, so "jakson" still finds Jackson.
function nearly(typed, word) {
  let i = 0;
  while (i < typed.length && typed[i] === word[i]) i++;
  if (i === typed.length) return true;
  const rest = typed.slice(i + 1);
  return (
    word.startsWith(rest, i + 1) ||
    word.startsWith(typed.slice(i), i + 1) ||
    word.startsWith(rest, i) ||
    (typed[i] === word[i + 1] && typed[i + 1] === word[i] && word.startsWith(typed.slice(i + 2), i + 2))
  );
}
function findBooks(books, text, most) {
  const typed = words(text);
  if (!typed.length) return [];
  const phrase = typed.join(" ").replace(/^(the|an?) (?=.)/, "");
  const score = (b) =>
    b.name === phrase
      ? 4
      : [b.name, b.saga].some((name) => name.startsWith(phrase))
        ? 3
        : (" " + b.name).includes(" " + phrase)
          ? 2
          : 1;
  // The closest titles come first, then the most popular, with each series together in order.
  const best = (matches) => {
    const first = new Map();
    matches.forEach((b, i) => first.has(b.series ?? i) || first.set(b.series ?? i, i));
    return matches
      .map((b, i) => ({ b, score: score(b), place: first.get(b.series ?? i) }))
      .sort((x, y) => y.score - x.score || x.place - y.place || (x.b.number ?? 999) - (y.b.number ?? 999))
      .slice(0, most)
      .map(({ b }) => b);
  };
  const exact = books.filter((b) => typed.every((word) => b.found.includes(" " + word)));
  if (exact.length) return best(exact);
  return best(
    books.filter((b) =>
      typed.every(
        (word) =>
          b.found.includes(" " + word) || (word.length > 3 && b.found.split(" ").some((w) => nearly(word, w))),
      ),
    ),
  );
}
let lookup = "";
function openSearch(message = "") {
  dialog.innerHTML = `<div class="inside"><button aria-label="Close" id="close">${icon("close")}</button>
 <h2 id="dialog-title">Add a book</h2>
 <p id="added" role="status">${message ? esc(message) + " Add another?" : "Find a book you’ve read, then rate it."}</p>
 <label class="search">${icon("search")}<input type="search" id="find" aria-label="Find a book" placeholder="Title, author or series" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" maxlength="100" value="${esc(lookup)}"></label>
 <ul id="found"></ul>
 <p id="searching" role="status"></p>
 <p class="by-hand">Not here? <button type="button" id="look-online">Look online</button> or <button type="button" id="by-hand">type it in yourself</button>.</p></div>`;
  const input = $("#find");
  const owned = new Map(library.history.map((b) => [sameBook(b), b]));
  const shelf = library.history.map(searchable);
  const tab = { read: "In My books", want: "In Saved", nope: "In Nope" };
  let matches = [];
  let online = [];
  let waiting;
  const row = (b, attribute, detail) =>
    `<li><button type="button" ${attribute}>${b.smallCover || b.cover ? `<img src="${esc(base + (b.smallCover || b.cover))}" alt="">` : '<span class="blank"></span>'}<span><b>${esc(b.title)}</b><small>${detail}</small></span>${b.place ? `<em>${b.place}</em>` : ""}</button></li>`;
  const draw = () => {
    const place = (b) => ({ ...b, place: tab[owned.get(sameBook(b))?.status] });
    $("#found").innerHTML =
      matches
        .map((b) =>
          row(place(b), `data-book="${esc(b.id)}"`, [esc(b.author), series(b)].filter(Boolean).join(" · ")),
        )
        .join("") +
      (online.length ? '<li class="online">More from Open Library</li>' : "") +
      online
        .map((b, i) => row(place(b), `data-online="${i}"`, [esc(b.author), b.year].filter(Boolean).join(" · ")))
        .join("");
  };
  const show = async () => {
    lookup = input.value;
    const text = lookup;
    clearTimeout(waiting);
    online = [];
    $("#searching").textContent = "";
    let found = [];
    try {
      // A book on the shelf can be in the list too. Show it once.
      const both = findBooks([...(await loadBooks()), ...shelf], text, 16);
      found = [...new Map(both.map((b) => [sameBook(b), b])).values()].slice(0, 8);
    } catch (e) {
      $("#searching").textContent = connectionError(e);
    }
    if (input !== $("#find") || text !== input.value) return;
    matches = found;
    draw();
    if (!matches.length && words(text).join("").length > 3) waiting = setTimeout(lookOnline, 600);
  };
  // The list can't hold everything, so Open Library is there for the rest.
  const lookOnline = async () => {
    const text = input.value;
    if (words(text).join("").length < 2) return input.focus();
    clearTimeout(waiting);
    $("#searching").textContent = "Looking online…";
    let problem = "";
    try {
      const known = new Set(matches.map(sameBook));
      const { books } = await call("/api/search?" + new URLSearchParams({ q: text.trim() }));
      if (input !== $("#find") || text !== input.value) return;
      online = books.filter((b) => !known.has(sameBook(b)) && known.add(sameBook(b)));
      if (!online.length) problem = "Nothing more online. Check the spelling, or type it in yourself.";
    } catch (e) {
      problem = connectionError(e);
    }
    if (input !== $("#find") || text !== input.value) return;
    draw();
    $("#searching").textContent = problem;
  };
  input.oninput = show;
  // The keyboard covers half an iPad, so its search key puts it away.
  input.onkeydown = (e) => {
    if (e.key === "Enter") input.blur();
  };
  $("#found").onclick = (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    const b = button.dataset.book
      ? matches.find((book) => book.id === button.dataset.book)
      : online[button.dataset.online];
    const mine = owned.get(sameBook(b));
    if (mine || b.id) openBook(mine ?? b, { adding: true });
    else openBook(null, { adding: true, draft: b });
  };
  $("#look-online").onclick = lookOnline;
  $("#by-hand").onclick = () => openBook(null, { adding: true });
  $("#close").onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
  input.focus();
  if (lookup) show();
  else loadBooks().catch(() => {});
}
function openBook(b, { suggest = false, adding = false, draft } = {}) {
  const manual = !b;
  const action = suggest ? "Add suggestion" : b?.rating ? "Update rating" : "Save rating";
  // Corrects a book that was marked as read by mistake.
  const unread =
    b?.status === "read"
      ? '<label class="wide"><input type="radio" name="rating" value="not_read"><span>Didn’t read</span></label>'
      : "";
  dialog.innerHTML = `<div class="inside"><button aria-label="Close" id="close">${icon("close")}</button>
 ${adding ? `<button type="button" id="back">${icon("back")}Back to search</button>` : ""}
 ${
   manual
     ? `<h2 id="dialog-title">Add a book</h2><p>${suggest ? "Suggest a middle grade or young adult book. Pick a few topics to help match it to your favorites." : "Give the title and the author, then rate it."}</p>
 <div class="modes"><button id="readMode" aria-pressed="${!suggest}">I’ve read it</button><button id="suggestMode" aria-pressed="${suggest}">Suggest a book</button></div>`
     : `<div class="info"><div class="smallbook">${cover(b)}</div><div>${b.series ? `<small>${series(b)}</small>` : ""}<h2 id="dialog-title">${esc(b.title)}</h2>
 <p class="author">${esc(b.author)}${b.audience === "Young Adult" ? " · Young adult" : ""}</p><p>${esc(b.description ?? "")}</p>
 ${genreTags(b)}
 ${b.purchased ? `<small>Purchased ${dateLabel(b.purchased)}</small>` : ""}
 ${amazonLink(b, "Open on Amazon")}
 </div></div>
 ${bookFacts(b)}
 ${unreadChoices(b)}`
 }
 <form id="review">
 ${
   manual
     ? `<label>Title<input required maxlength="180" name="title" autocomplete="off"></label>
 <label>Author<input required maxlength="180" name="author" autocomplete="off"></label>
 <details><summary>What’s it about? <span>Optional</span></summary><div class="chips">${library.topics.map((t) => `<label><input type="checkbox" value="${esc(t)}" name="tag"><span>${esc(t)}</span></label>`).join("")}</div></details>`
     : ""
 }
 ${
   suggest
     ? '<label class="confirm"><input type="checkbox" required name="reviewed"> I’ve checked that this book fits the reading level here and avoids prominent sexual themes.</label>'
     : `<fieldset><legend>${b?.rating ? "Your rating" : "How did you like it?"}</legend>
 <div class="choices">${Object.entries(ratings)
   .map(
     ([k, name]) =>
       `<label><input required type="radio" name="rating" value="${k}" ${b?.rating === k ? "checked" : ""}><span><b>${hands(k)}</b>${name}</span></label>`,
   )
   .join("")}${unread}</div></fieldset>
 ${finishChoices(b)}`
 }
 <div role="alert" id="error"></div>
 <div class="actions"><button type="submit" class="primary">${action}</button></div></form></div>`;
  if (manual) {
    const switchMode = (next) => {
      if (suggest === next) return;
      const data = new FormData($("#review"));
      openBook(null, { suggest: next, adding });
      for (const name of ["title", "author"]) $("#review").elements[name].value = data.get(name);
      for (const tag of document.querySelectorAll("[name=tag]"))
        tag.checked = data.getAll("tag").includes(tag.value);
    };
    $("#readMode").onclick = () => switchMode(false);
    $("#suggestMode").onclick = () => switchMode(true);
    if (draft) for (const name of ["title", "author"]) $("#review").elements[name].value = draft[name];
  }
  $("#close").onclick = () => dialog.close();
  const save = (payload) => submit(payload, adding && (b?.title ?? $("#review").elements.title.value));
  if (adding) $("#back").onclick = () => openSearch();
  finishControls();
  if ($("#unsave")) $("#unsave").onclick = () => save({ id: b.id, status: "unsave" });
  if ($("#decline")) $("#decline").onclick = () => save({ id: b.id, status: "nope" });
  if ($("#unnope")) $("#unnope").onclick = () => save({ id: b.id, status: "unnope" });
  if ($("#save")) $("#save").onclick = () => save({ id: b.id, status: "want" });
  $("#review").onchange = (e) => {
    if (e.target.name !== "rating") return;
    const removing = e.target.value === "not_read";
    $("#finish").hidden = removing;
    dialog.querySelector(".primary").textContent = removing ? "Remove from My books" : action;
  };
  $("#review").onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(e.target);
    if (data.get("rating") === "not_read") return save({ id: b.id, status: "not_read" });
    const book = manual
      ? { title: data.get("title"), author: data.get("author"), tags: data.getAll("tag") }
      : { id: b.id };
    if (suggest) return save({ ...book, status: "suggest", reviewed: data.has("reviewed") });
    const period = data.get("finishWindow");
    if (period !== null && period !== "keep" && (period !== b?.finishWindow || b?.finishAsOf !== library.today))
      book.finishWindow = period || null;
    save({ ...book, status: "read", rating: data.get("rating") });
  };
  if (!dialog.open) dialog.showModal();
  if (manual && !draft) $("#review").elements.title.focus();
  else if (adding) dialog.scrollTo(0, 0);
}
grid.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn || busy) return;
  const b = byId(btn.closest("article").dataset.id);
  if (["want", "unsave"].includes(btn.dataset.action)) submit({ id: b.id, status: btn.dataset.action });
  else openBook(b);
});
dialog.addEventListener("click", (e) => {
  if (e.target === dialog && !busy) dialog.close();
});
$("#add").onclick = () => {
  lookup = "";
  openSearch();
};
window.addEventListener("hashchange", () => {
  query = "";
  filter = "all";
  chosen.clear();
  render();
  window.scrollTo(0, 0);
  showNewRanking();
});
// A finished ranking waits until the reader is back at the top or closes a book.
window.addEventListener("scroll", showNewRanking, { passive: true });
dialog.addEventListener("close", showNewRanking);
// An iPad keeps a Home Screen app open for days with no reload button, so look for changes made
// elsewhere when someone comes back to it.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && library && Date.now() - opened > 5 * 60 * 1000) refreshShelf();
});
fetchShelf()
  .then((data) => {
    library = data;
    render();
    scheduleRanking();
    // Have the search ready before it's needed.
    setTimeout(() => loadBooks().catch(() => {}), 1500);
  })
  .catch(() => {
    heading.textContent = `Couldn’t open your books. Check ${base ? "the internet connection" : "the local server"} and reload.`;
  });
// A cover that can't be fetched becomes a plain one.
document.addEventListener(
  "error",
  (event) => {
    if (event.target.tagName !== "IMG") return;
    const blank = document.createElement("span");
    blank.className = event.target.closest("#found") ? "blank" : "plain";
    const title = event.target.closest("[data-id]")?.querySelector(".title") ?? dialog.querySelector(".info h2");
    if (blank.className === "plain") blank.textContent = title?.textContent ?? "";
    event.target.replaceWith(blank);
  },
  true,
);
