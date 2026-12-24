import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

// One shared code signs a device in for a year. Only a slow hash of the code is stored.
const derive = promisify(scrypt);
const year = 365 * 24 * 60 * 60;
const cookieName = "bookshelf";
export const shortestCode = 8;
export const attemptLimit = 10;
const attemptWindow = 15 * 60 * 1000;

// Capitals and extra spaces don't matter, since an iPad keyboard adds its own.
export const tidyCode = (code) => String(code).normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const hash = async (code, salt) => (await derive(tidyCode(code), salt, 32)).toString("hex");
const equal = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// A new code comes with a new signing key, which signs every device out.
export async function newAccess(code) {
  if (tidyCode(code).length < shortestCode) throw Error(`Use at least ${shortestCode} characters.`);
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: await hash(code, salt), key: randomBytes(32).toString("hex"), attempts: [] };
}

const sign = (access, text) => createHmac("sha256", access.key).update(text).digest("base64url");
export const pageToken = (access) => sign(access, "page");

export function sessionCookie(access, path, now = Date.now()) {
  const expires = Math.floor(now / 1000) + year;
  return `${cookieName}=${expires}.${sign(access, "session:" + expires)}; Path=${path}; Max-Age=${year}; HttpOnly; Secure; SameSite=Lax`;
}

// Returns the seconds a session has left, or 0 when there isn't a valid one.
export function sessionLeft(access, cookies, now = Date.now()) {
  const value = (cookies ?? "")
    .split(/;\s*/)
    .find((c) => c.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
  const [, expires, signature] = /^(\d{1,12})\.([\w-]{43})$/.exec(value ?? "") ?? [];
  if (!expires || !equal(signature, sign(access, "session:" + expires))) return 0;
  return Math.max(0, Number(expires) - Math.floor(now / 1000));
}
export const needsRenewal = (left) => left < year / 2;

// Guesses are limited for everyone together, since there is only one code. The attempt is saved
// before the code is checked, so guesses sent at the same moment can't slip past the limit.
export async function signIn(store, code, now = Date.now()) {
  const [{ version, value }] = await store.read("access");
  if (!value) return { status: 503, error: "Sign-in isn’t set up yet." };
  const access = JSON.parse(value);
  const attempts = access.attempts.filter((time) => time > now - attemptWindow);
  if (attempts.length >= attemptLimit)
    return { status: 429, error: "Too many tries. Wait 15 minutes and try again." };
  if (!(await store.write("access", JSON.stringify({ ...access, attempts: [...attempts, now] }), version)))
    return { status: 409, error: "Someone else is signing in. Try again." };
  if (!equal(await hash(code, access.salt), access.hash))
    return { status: 401, error: "That isn’t the code. Check it and try again." };
  // Clearing the count is a courtesy. If it fails, the attempts simply age out.
  await store.write("access", JSON.stringify({ ...access, attempts: [] }), version + 1);
  return { status: 200, access };
}
