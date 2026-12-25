export const AUTH_COOKIE = "gl_auth";
export const AUTH_HEADER = "x-api-secret";
export const AUTH_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
export const AUTH_REQUIRED_ERROR = "Sign in required";
export const ACCESS_CODE_LENGTH = 6;

export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;
export const LOGIN_DAILY_CAP = 25;

/** Much stricter limits used when the D1 throttling path is unavailable (memory only). */
export const LOGIN_FALLBACK_MAX_FAILURES = 2;
export const LOGIN_FALLBACK_LOCK_MS = 60 * 60 * 1000;
export const LOGIN_FALLBACK_DAILY_CAP = 5;

/** Extra single-try slots allowed per instance after the site-wide daily cap so strangers cannot lock out the owner. */
export const LOGIN_STRICT_EXTRA_ATTEMPTS = 10;
