import { ACCESS_CODE_LENGTH, AUTH_COOKIE, AUTH_HEADER, AUTH_MAX_AGE_SECONDS } from "./auth-constants";

export {
  ACCESS_CODE_LENGTH,
  AUTH_COOKIE,
  AUTH_HEADER,
  AUTH_MAX_AGE_SECONDS,
  AUTH_REQUIRED_ERROR,
  LOGIN_DAILY_CAP,
  LOGIN_FALLBACK_DAILY_CAP,
  LOGIN_FALLBACK_LOCK_MS,
  LOGIN_FALLBACK_MAX_FAILURES,
  LOGIN_LOCK_MS,
  LOGIN_MAX_FAILURES,
  LOGIN_STRICT_EXTRA_ATTEMPTS,
} from "./auth-constants";

const TOKEN_VERSION = "v1";
const encoder = new TextEncoder();

function envSecret(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

export function loginConfigured(): boolean {
  const code = envSecret("ACCESS_CODE");
  return Boolean(code && code.length === ACCESS_CODE_LENGTH && /^\d+$/.test(code) && envSecret("SESSION_SECRET"));
}

export function getClientIp(req: Request): string {
  return (
    req.headers.get("cf-connecting-ip")?.trim() ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    "local"
  );
}

export function isSecureRequest(req: Request): boolean {
  const forwarded = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwarded) return forwarded === "https";
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export async function clientThrottleKey(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(ip));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `client:${hex.slice(0, 32)}`;
}

export function loginDayKey(nowMs: number): string {
  return `day:${new Date(nowMs).toISOString().slice(0, 10)}`;
}

export function secondsUntilUtcMidnight(nowMs: number): number {
  const now = new Date(nowMs);
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - nowMs) / 1000));
}

export function timingSafeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createSessionToken(nowMs: number = Date.now()): Promise<string | null> {
  const secret = envSecret("SESSION_SECRET");
  if (!secret) return null;
  const expires = Math.floor(nowMs / 1000) + AUTH_MAX_AGE_SECONDS;
  const payload = `${TOKEN_VERSION}.${expires}`;
  return `${payload}.${await hmacHex(secret, payload)}`;
}

export async function verifySessionToken(token: string | null | undefined, nowMs: number = Date.now()): Promise<boolean> {
  const secret = envSecret("SESSION_SECRET");
  if (!secret || !token) return false;
  const [version, expiresPart, signature, ...extra] = token.split(".");
  if (version !== TOKEN_VERSION || !expiresPart || !signature || extra.length > 0) return false;
  const expires = Number(expiresPart);
  if (!Number.isInteger(expires) || expires <= Math.floor(nowMs / 1000)) return false;
  const expected = await hmacHex(secret, `${TOKEN_VERSION}.${expiresPart}`);
  return timingSafeEqual(signature, expected);
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export async function verifyAccessCode(code: string): Promise<boolean> {
  const expected = envSecret("ACCESS_CODE");
  if (!expected) return false;
  return timingSafeEqual(code, expected);
}

export async function verifyApiHeader(req: Request): Promise<boolean> {
  const expected = envSecret("API_SECRET");
  const provided = req.headers.get(AUTH_HEADER)?.trim();
  if (!expected || !provided) return false;
  return timingSafeEqual(provided, expected);
}

/** Signature and header checks only; never touches D1. */
export async function isAuthorized(req: Request, nowMs: number = Date.now()): Promise<boolean> {
  if (await verifyApiHeader(req)) return true;
  return verifySessionToken(readCookie(req, AUTH_COOKIE), nowMs);
}

export function isSixDigitCode(value: unknown): value is string {
  return typeof value === "string" && value.length === ACCESS_CODE_LENGTH && /^\d+$/.test(value);
}

export function safeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/settings";
  return value;
}
