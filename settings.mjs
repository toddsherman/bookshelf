import { existsSync, readFileSync } from "node:fs";

// Optional settings that stay on this computer: Git ignores settings.json and it is never deployed.
// See settings.example.json.
const path = new URL("./settings.json", import.meta.url);
export const settings = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
