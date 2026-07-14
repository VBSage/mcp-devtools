#!/usr/bin/env node
// mcp-devtools — a credential-free developer-utilities MCP server.
// Exposes deterministic dev tools (JSON, regex, hashing, UUID, base64, JWT),
// one reference resource, and one prompt over stdio. No network, no secrets.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  base64Transform,
  generateUuids,
  hashText,
  HASH_ALGORITHMS,
  jsonTransform,
  jwtInspect,
  regexTest,
} from "./logic.js";

const server = new McpServer({ name: "mcp-devtools", version: "1.0.0" });

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const errorText = (s: string) => ({ content: [{ type: "text" as const, text: s }], isError: true });

// --- json_tools ------------------------------------------------------------
server.registerTool(
  "json_tools",
  {
    title: "JSON format / minify / sort",
    description:
      "Validate and reshape a JSON string. mode=format pretty-prints, minify compacts, sort_keys recursively alphabetizes object keys. Returns a clear error for invalid JSON.",
    inputSchema: {
      input: z.string().describe("The JSON text to process"),
      mode: z.enum(["format", "minify", "sort_keys"]).default("format"),
      indent: z.number().int().min(0).max(8).default(2).describe("Indent width for format/sort_keys"),
    },
  },
  async ({ input, mode, indent }) => {
    const r = jsonTransform(input, mode, indent);
    return r.valid ? text(r.result) : errorText(`Invalid JSON: ${r.error}`);
  },
);

// --- regex_test (demonstrates structured output) ---------------------------
server.registerTool(
  "regex_test",
  {
    title: "Regex tester",
    description:
      "Run a JavaScript regular expression against a subject string and return each match with its index, positional capture groups, and any named groups. Flags are honored exactly: without the g flag only the first match is returned; with g, all matches.",
    inputSchema: {
      pattern: z.string().describe("The regular-expression source (no slashes)"),
      flags: z.string().default("").describe('Regex flags, e.g. "g", "i", "m", "s"'),
      subject: z.string().describe("The text to search"),
    },
    outputSchema: {
      valid: z.boolean(),
      matchCount: z.number().optional(),
      matches: z
        .array(
          z.object({
            match: z.string(),
            index: z.number(),
            groups: z.array(z.string().nullable()),
            namedGroups: z.record(z.string(), z.string().nullable()).optional(),
          }),
        )
        .optional(),
      error: z.string().optional(),
    },
  },
  async ({ pattern, flags, subject }) => {
    const r = regexTest(pattern, flags, subject);
    if (!r.valid) {
      return {
        content: [{ type: "text", text: `Invalid regex: ${r.error}` }],
        structuredContent: { valid: false, error: r.error },
        isError: true,
      };
    }
    const structured = {
      valid: true,
      matchCount: r.matchCount,
      matches: r.matches.map((m) => ({
        match: m.match,
        index: m.index,
        groups: m.groups.map((g) => g ?? null),
        ...(m.namedGroups
          ? { namedGroups: Object.fromEntries(Object.entries(m.namedGroups).map(([k, v]) => [k, v ?? null])) }
          : {}),
      })),
    };
    const summary =
      r.matchCount === 0
        ? "No matches."
        : r.matches
            .map(
              (m, i) =>
                `#${i + 1} @${m.index}: ${JSON.stringify(m.match)}` +
                (m.groups.length ? ` groups=${JSON.stringify(m.groups)}` : "") +
                (m.namedGroups && Object.keys(m.namedGroups).length
                  ? ` named=${JSON.stringify(m.namedGroups)}`
                  : ""),
            )
            .join("\n");
    return {
      content: [{ type: "text", text: `${r.matchCount} match(es).\n${summary}` }],
      structuredContent: structured,
    };
  },
);

// --- hash_text -------------------------------------------------------------
server.registerTool(
  "hash_text",
  {
    title: "Hash text",
    description: "Compute a cryptographic digest (hex) of UTF-8 text.",
    inputSchema: {
      text: z.string(),
      algorithm: z.enum(HASH_ALGORITHMS).default("sha256"),
    },
  },
  async ({ text: t, algorithm }) => text(hashText(t, algorithm)),
);

// --- uuid_generate ---------------------------------------------------------
server.registerTool(
  "uuid_generate",
  {
    title: "Generate UUIDs",
    description: "Generate one or more RFC-4122 version-4 UUIDs (1–100).",
    inputSchema: { count: z.number().int().min(1).max(100).default(1) },
  },
  async ({ count }) => text(generateUuids(count).join("\n")),
);

// --- base64_transform ------------------------------------------------------
server.registerTool(
  "base64_transform",
  {
    title: "Base64 encode / decode",
    description: "Encode or decode text as Base64, with an optional URL-safe alphabet.",
    inputSchema: {
      text: z.string(),
      direction: z.enum(["encode", "decode"]),
      urlSafe: z.boolean().default(false),
    },
  },
  async ({ text: t, direction, urlSafe }) => {
    const r = base64Transform(t, direction, urlSafe);
    if (!r.ok) return errorText(r.error);
    return text(r.note ? `${r.result}\n\n[note] ${r.note}` : r.result);
  },
);

// --- jwt_inspect -----------------------------------------------------------
server.registerTool(
  "jwt_inspect",
  {
    title: "Inspect a JWT (decode only)",
    description:
      "Decode a JWT's header and payload and report whether a signature segment is present and whether the token is expired. Does NOT verify the signature — decoding only.",
    inputSchema: { token: z.string().describe("The compact JWT (header.payload.signature)") },
  },
  async ({ token }) => {
    const r = jwtInspect(token);
    if (!r.valid) return errorText(r.error);
    const lines = [
      `header:  ${JSON.stringify(r.header)}`,
      `payload: ${JSON.stringify(r.payload)}`,
      `signature present: ${r.signaturePresent}`,
    ];
    if (r.expiry) lines.push(`expires: ${r.expiry.expiresAt} (${r.expiry.expired ? "EXPIRED" : "valid"})`);
    lines.push("note: signature was NOT verified (decode only).");
    return text(lines.join("\n"));
  },
);

// --- resource: HTTP status-code reference ----------------------------------
const HTTP_STATUS: Record<string, string> = {
  "200": "OK", "201": "Created", "204": "No Content", "301": "Moved Permanently",
  "302": "Found", "304": "Not Modified", "400": "Bad Request", "401": "Unauthorized",
  "403": "Forbidden", "404": "Not Found", "405": "Method Not Allowed", "409": "Conflict",
  "422": "Unprocessable Entity", "429": "Too Many Requests", "500": "Internal Server Error",
  "502": "Bad Gateway", "503": "Service Unavailable", "504": "Gateway Timeout",
};

server.registerResource(
  "http-status-codes",
  "devtools://reference/http-status-codes",
  {
    title: "HTTP status-code reference",
    description: "Common HTTP status codes and their reason phrases.",
    mimeType: "application/json",
  },
  async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(HTTP_STATUS, null, 2) }],
  }),
);

// --- prompt: code_review ---------------------------------------------------
server.registerPrompt(
  "code_review",
  {
    title: "Code review",
    description: "Produce a focused code-review request for a snippet.",
    argsSchema: {
      code: z.string().describe("The code to review"),
      language: z.string().optional().describe("Language hint, e.g. TypeScript"),
    },
  },
  ({ code, language }) => ({
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text:
            `Review the following ${language ?? ""} code. Focus on correctness bugs, ` +
            `edge cases, and security issues before style. Give each finding a severity ` +
            `and a concrete fix.\n\n\`\`\`${language ?? ""}\n${code}\n\`\`\``,
        },
      },
    ],
  }),
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr is safe for logs; stdout is the JSON-RPC channel.
  console.error("mcp-devtools running on stdio");
}

main().catch((err) => {
  console.error("fatal:", err);
  process.exit(1);
});
