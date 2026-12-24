import { existsSync, readFileSync } from "node:fs";

// Genres and topics for series on your own shelf that aren't in picks.txt. The list says what someone
// has read, so it lives in shelf-series.json, which Git ignores. Without it those books simply have no
// genres. Copy shelf-series.example.json to start one.
const path = new URL("./shelf-series.json", import.meta.url);
export const shelfSeries = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { genres: {}, topics: [] };
