import { test } from "node:test";
import assert from "node:assert/strict";
import {
  jsonTransform,
  regexTest,
  hashText,
  generateUuids,
  base64Transform,
  jwtInspect,
} from "./logic.ts";

test("jsonTransform formats, minifies, and sorts keys", () => {
  const messy = '{"b":1,"a":{"d":4,"c":3}}';
  assert.equal((jsonTransform(messy, "minify") as any).result, '{"b":1,"a":{"d":4,"c":3}}');
  assert.equal(
    (jsonTransform(messy, "sort_keys", 0) as any).result,
    '{"a":{"c":3,"d":4},"b":1}',
  );
  const formatted = jsonTransform('{"a":1}', "format", 2);
  assert.equal(formatted.valid, true);
  assert.match((formatted as any).result, /\n {2}"a": 1/);
});

test("jsonTransform reports invalid JSON without throwing", () => {
  const r = jsonTransform("{not json}", "format");
  assert.equal(r.valid, false);
  assert.ok((r as any).error.length > 0);
});

test("regexTest with /g enumerates all matches with indices and groups", () => {
  const r = regexTest("(\\w+)@(\\w+)", "g", "a@b c@d");
  assert.equal(r.valid, true);
  assert.equal((r as any).matchCount, 2);
  assert.deepEqual((r as any).matches[0].groups, ["a", "b"]);
  assert.equal((r as any).matches[1].match, "c@d");
});

test("regexTest WITHOUT /g honors the flags and returns only the first match", () => {
  const r = regexTest("(\\w+)@(\\w+)", "", "a@b c@d");
  assert.equal((r as any).matchCount, 1);
  assert.equal((r as any).matches[0].match, "a@b");
});

test("regexTest captures named groups", () => {
  const r = regexTest("(?<user>\\w+)", "", "hello") as any;
  assert.equal(r.matches[0].namedGroups.user, "hello");
});

test("regexTest reports an invalid pattern without throwing", () => {
  const r = regexTest("(", "", "x");
  assert.equal(r.valid, false);
});

test("hashText matches known digests", () => {
  // Known-answer tests (RFC / widely published vectors)
  assert.equal(hashText("", "md5"), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(
    hashText("abc", "sha256"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("generateUuids returns N valid, unique v4 UUIDs and clamps range", () => {
  const ids = generateUuids(5);
  assert.equal(ids.length, 5);
  assert.equal(new Set(ids).size, 5);
  const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.ok(ids.every((id) => v4.test(id)));
  assert.equal(generateUuids(0).length, 1); // clamped to >= 1
  assert.equal(generateUuids(999).length, 100); // clamped to <= 100
});

test("base64Transform round-trips, including url-safe", () => {
  const enc = base64Transform("Hello, world! ~ ??", "encode") as any;
  const dec = base64Transform(enc.result, "decode") as any;
  assert.equal(dec.result, "Hello, world! ~ ??");

  const urlEnc = base64Transform("subjects?_d=qs", "encode", true) as any;
  assert.ok(!urlEnc.result.includes("+") && !urlEnc.result.includes("/"));
  const urlDec = base64Transform(urlEnc.result, "decode", true) as any;
  assert.equal(urlDec.result, "subjects?_d=qs");
});

test("base64Transform decode REJECTS invalid input instead of returning garbage", () => {
  // Previously Node's lenient decoder returned {ok:true} + mojibake for junk.
  assert.equal((base64Transform("@@@@", "decode") as any).ok, false); // illegal charset
  assert.equal((base64Transform("!!!not base64!!!", "decode") as any).ok, false);
  assert.equal((base64Transform("YWJjZ", "decode") as any).ok, false); // invalid length (rem 1)
  // valid input still decodes
  assert.equal((base64Transform("aGkgdGhlcmU=", "decode") as any).result, "hi there");
});

test("base64Transform flags valid-but-non-UTF-8 binary payloads instead of silent corruption", () => {
  const enc = Buffer.from([0xff, 0xfe]).toString("base64"); // valid base64, not valid UTF-8
  const dec = base64Transform(enc, "decode") as any;
  assert.equal(dec.ok, true);
  assert.match(dec.note, /not valid UTF-8/);
  assert.match(dec.note, /hex: fffe/);
  // pure-text payloads carry no note
  assert.equal((base64Transform("aGk=", "decode") as any).note, undefined);
});

test("jwtInspect decodes header/payload and computes expiry deterministically", () => {
  // {"alg":"HS256","typ":"JWT"} . {"sub":"123","exp":2000000000} . sig
  const token =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" +
    ".eyJzdWIiOiIxMjMiLCJleHAiOjIwMDAwMDAwMDB9" +
    ".c2ln";
  const r = jwtInspect(token, 1000 * 1000) as any; // fixed "now" for determinism
  assert.equal(r.valid, true);
  assert.equal((r.header as any).alg, "HS256");
  assert.equal((r.payload as any).sub, "123");
  assert.equal(r.signaturePresent, true);
  assert.equal(r.expiry.exp, 2000000000);
  assert.equal(r.expiry.expired, false);

  // now past exp
  const expired = jwtInspect(token, 3000000000 * 1000) as any;
  assert.equal(expired.expiry.expired, true);
});

test("jwtInspect rejects malformed tokens", () => {
  assert.equal(jwtInspect("not.a").valid, false);
  assert.equal(jwtInspect("only-one-segment").valid, false);
});
