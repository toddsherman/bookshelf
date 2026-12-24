import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { settings } from "../settings.mjs";

// Only this app's generic-password item. Keep the secret off argv and out of the project.
const service = settings.keychainItem ?? "Bookshelf Anthropic API";
const account = userInfo().username;
function security(args, input) {
  return spawnSync("/usr/bin/security", args, {
    input,
    encoding: "utf8",
    timeout: 15000,
    stdio: ["pipe", "pipe", "ignore"],
  });
}
const lookup = ["find-generic-password", "-a", account, "-s", service];
export function keyAvailable() {
  return (
    Boolean(process.env.ANTHROPIC_API_KEY?.trim()) ||
    (process.platform === "darwin" && security(lookup).status === 0)
  );
}
export function readKey() {
  const env = process.env.ANTHROPIC_API_KEY?.trim();
  if (env) return env;
  if (process.platform !== "darwin") return "";
  const result = security([...lookup, "-w"]);
  return result.status === 0 ? result.stdout.trim() : "";
}

if (import.meta.main) {
  const key = readFileSync(0, "utf8").trim();
  if (!/^sk-ant-[A-Za-z0-9_-]{12,500}$/.test(key) || !/^[\w.-]+$/.test(account)) {
    console.error("Use a valid Anthropic developer API key.");
    process.exit(1);
  }
  const command = `add-generic-password -a "${account}" -s "${service}" -U -w "${key}"\n`;
  const stored = security(["-i"], command);
  const check = security([...lookup, "-w"]);
  if (stored.status !== 0 || check.status !== 0 || check.stdout.trim() !== key) {
    console.error("Could not verify the bookshelf key in your login Keychain.");
    process.exit(1);
  }
  console.log("Bookshelf API key saved and verified in the login Keychain.");
}
