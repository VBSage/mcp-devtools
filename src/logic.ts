// Pure, deterministic tool logic — no MCP, no I/O, no credentials.
// Kept separate from the server wiring so every tool is unit-testable in isolation.
import { createHash, randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// json_tools
export type JsonMode = "format" | "minify" | "sort_keys";

export function jsonTransform(
  input: string,
  mode: JsonMode,
  indent = 2,
): { valid: true; result: string } | { valid: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (e) {
    return { valid: false, error: (e as Error).message };
  }
  const value = mode === "sort_keys" ? sortKeysDeep(parsed) : parsed;
  const result =
    mode === "minify" ? JSON.stringify(value) : JSON.stringify(value, null, indent);
  return { valid: true, result };
}

function sortKeysDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  if (v && typeof v === "object") {
    const obj = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((k) => [k, sortKeysDeep(obj[k])]),
    );
  }
  return v;
}

// ---------------------------------------------------------------------------
// regex_test
export interface RegexMatch {
  match: string;
  index: number;
  groups: (string | undefined)[];
  namedGroups?: Record<string, string | undefined>;
}

export function regexTest(
  pattern: string,
  flags: string,
  subject: string,
):
  | { valid: true; matchCount: number; matches: RegexMatch[] }
  | { valid: false; error: string } {
  // Honor the user's flags EXACTLY (a regex tester must show what the regex
  // they typed actually does): with /g, enumerate every match; without /g,
  // return only the first — matching real JS semantics rather than silently
  // injecting the global flag.
  const isGlobal = flags.includes("g");
  let re: RegExp;
  try {
    re = new RegExp(pattern, flags);
  } catch (e) {
    return { valid: false, error: (e as Error).message };
  }
  const toMatch = (m: RegExpMatchArray): RegexMatch => ({
    match: m[0],
    index: m.index ?? -1,
    groups: m.slice(1),
    namedGroups: m.groups ? { ...m.groups } : undefined,
  });
  const matches: RegexMatch[] = [];
  if (isGlobal) {
    for (const m of subject.matchAll(re)) {
      matches.push(toMatch(m));
      if (matches.length >= 1000) break; // safety bound
    }
  } else {
    const m = re.exec(subject);
    if (m) matches.push(toMatch(m));
  }
  return { valid: true, matchCount: matches.length, matches };
}

// ---------------------------------------------------------------------------
// hash_text
export const HASH_ALGORITHMS = ["md5", "sha1", "sha256", "sha512"] as const;
export type HashAlgorithm = (typeof HASH_ALGORITHMS)[number];

export function hashText(text: string, algorithm: HashAlgorithm): string {
  return createHash(algorithm).update(text, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// uuid_generate
export function generateUuids(count: number): string[] {
  const n = Math.max(1, Math.min(100, Math.floor(count)));
  return Array.from({ length: n }, () => randomUUID());
}

// ---------------------------------------------------------------------------
// base64_transform
export function base64Transform(
  text: string,
  direction: "encode" | "decode",
  urlSafe = false,
): { ok: true; result: string; note?: string } | { ok: false; error: string } {
  try {
    if (direction === "encode") {
      let b = Buffer.from(text, "utf8").toString("base64");
      if (urlSafe) b = b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      return { ok: true, result: b };
    }
    // Node's Buffer.from(_, "base64") is LENIENT: it silently drops invalid
    // characters instead of throwing, so a naive decode returns garbage as
    // "success". Validate strictly instead: normalize, pad, charset-check, then
    // round-trip through the encoder and require an exact match.
    let s = (urlSafe ? text.replace(/-/g, "+").replace(/_/g, "/") : text).replace(/\s+/g, "");
    const rem = s.length % 4;
    if (rem === 1) return { ok: false, error: "not valid Base64 (invalid length)" };
    if (rem) s += "=".repeat(4 - rem);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return { ok: false, error: "not valid Base64" };
    const buf = Buffer.from(s, "base64");
    if (buf.toString("base64") !== s) return { ok: false, error: "not valid Base64 (non-canonical)" };
    const asUtf8 = buf.toString("utf8");
    // toString("utf8") silently substitutes U+FFFD for non-UTF-8 bytes. Rather
    // than return lossy text as if it were clean, detect the case (the utf8
    // string won't re-encode to the original bytes) and flag it with a hex view.
    if (!Buffer.from(asUtf8, "utf8").equals(buf)) {
      return {
        ok: true,
        result: asUtf8,
        note: `decoded bytes are not valid UTF-8 (lossy text shown); hex: ${buf.toString("hex")}`,
      };
    }
    return { ok: true, result: asUtf8 };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---------------------------------------------------------------------------
// jwt_inspect  — DECODE ONLY. Does NOT verify the signature (no key material).
export interface JwtExpiry {
  exp: number;
  expiresAt: string;
  expired: boolean;
}

export function jwtInspect(
  token: string,
  now: number = Date.now(),
):
  | {
      valid: true;
      header: unknown;
      payload: unknown;
      signaturePresent: boolean;
      expiry?: JwtExpiry;
    }
  | { valid: false; error: string } {
  const parts = token.trim().split(".");
  if (parts.length !== 3) {
    return { valid: false, error: "A JWT must have exactly 3 dot-separated segments" };
  }
  const decodeSeg = (seg: string): unknown => {
    const b64 = seg.replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
    return JSON.parse(Buffer.from(b64 + pad, "base64").toString("utf8"));
  };
  let header: unknown;
  let payload: unknown;
  try {
    header = decodeSeg(parts[0]);
  } catch {
    return { valid: false, error: "header is not valid base64url-encoded JSON" };
  }
  try {
    payload = decodeSeg(parts[1]);
  } catch {
    return { valid: false, error: "payload is not valid base64url-encoded JSON" };
  }
  const out: {
    valid: true;
    header: unknown;
    payload: unknown;
    signaturePresent: boolean;
    expiry?: JwtExpiry;
  } = {
    valid: true,
    header,
    payload,
    signaturePresent: parts[2].length > 0,
  };
  if (payload && typeof payload === "object" && typeof (payload as { exp?: unknown }).exp === "number") {
    const exp = (payload as { exp: number }).exp;
    out.expiry = {
      exp,
      expiresAt: new Date(exp * 1000).toISOString(),
      expired: now > exp * 1000,
    };
  }
  return out;
}
