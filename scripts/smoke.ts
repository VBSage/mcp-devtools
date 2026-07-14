// End-to-end MCP smoke test: spawn the server over stdio with a real MCP client,
// list its tools/resources/prompts, and exercise each tool. No network.
// Run: npm run smoke
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const serverEntry = join(here, "..", "src", "server.ts");

const transport = new StdioClientTransport({
  command: process.execPath, // node
  args: ["--import", "tsx", serverEntry],
});

const client = new Client({ name: "smoke-test", version: "1.0.0" });

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
}

let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "  ok  " : " FAIL "} ${label}${detail ? " — " + detail : ""}`);
  if (!cond) failures++;
};

try {
  await client.connect(transport);
  console.log("connected to mcp-devtools\n");

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  console.log("tools:", names.join(", "));
  check("6 tools registered", names.length === 6, names.length + "");

  const { resources } = await client.listResources();
  check("1 resource registered", resources.length === 1, resources.map((r) => r.uri).join(","));

  const { prompts } = await client.listPrompts();
  check("1 prompt registered", prompts.length === 1, prompts.map((p) => p.name).join(","));

  console.log("\ncalling tools:");

  const j = await client.callTool({ name: "json_tools", arguments: { input: '{"b":1,"a":2}', mode: "sort_keys", indent: 0 } });
  check("json_tools sort_keys", textOf(j as any) === '{"a":2,"b":1}', textOf(j as any));

  const re = await client.callTool({ name: "regex_test", arguments: { pattern: "(\\d+)", flags: "g", subject: "a12 b34" } });
  const structured = (re as any).structuredContent;
  check("regex_test structured output (g enumerates all)", structured?.matchCount === 2 && structured.matches[0].groups[0] === "12", JSON.stringify(structured?.matches));

  const reFirst = await client.callTool({ name: "regex_test", arguments: { pattern: "(\\d+)", flags: "", subject: "a12 b34" } });
  check("regex_test honors flags (no /g -> first match only)", (reFirst as any).structuredContent?.matchCount === 1);

  const reNamed = await client.callTool({ name: "regex_test", arguments: { pattern: "(?<year>\\d{4})", flags: "", subject: "y2026" } });
  check("regex_test exposes named groups over the wire", (reNamed as any).structuredContent?.matches?.[0]?.namedGroups?.year === "2026", JSON.stringify((reNamed as any).structuredContent?.matches));

  const h = await client.callTool({ name: "hash_text", arguments: { text: "abc", algorithm: "sha256" } });
  check("hash_text sha256(abc)", textOf(h as any) === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

  const u = await client.callTool({ name: "uuid_generate", arguments: { count: 3 } });
  check("uuid_generate count=3", textOf(u as any).split("\n").length === 3);

  const b = await client.callTool({ name: "base64_transform", arguments: { text: "hi there", direction: "encode" } });
  check("base64 encode", textOf(b as any) === "aGkgdGhlcmU=", textOf(b as any));

  const bBad = await client.callTool({ name: "base64_transform", arguments: { text: "@@@@", direction: "decode" } });
  check("base64 decode rejects junk (isError)", (bBad as any).isError === true);

  const jwt = await client.callTool({
    name: "jwt_inspect",
    arguments: { token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig" },
  });
  check("jwt_inspect decodes payload", textOf(jwt as any).includes('"sub":"123"'));

  const err = await client.callTool({ name: "json_tools", arguments: { input: "{bad}", mode: "format" } });
  check("json_tools flags invalid input as error", (err as any).isError === true);

  console.log("\nreading resource:");
  const res = await client.readResource({ uri: "devtools://reference/http-status-codes" });
  const body = (res.contents[0] as any).text as string;
  check("resource returns 404 mapping", JSON.parse(body)["404"] === "Not Found");

  console.log("\ngetting prompt:");
  const pr = await client.getPrompt({ name: "code_review", arguments: { code: "const x=1", language: "TypeScript" } });
  check("prompt renders code", (pr.messages[0].content as any).text.includes("const x=1"));

  console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : failures + " CHECK(S) FAILED"}`);
} finally {
  await client.close();
}
process.exit(failures === 0 ? 0 : 1);
