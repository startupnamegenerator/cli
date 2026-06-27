#!/usr/bin/env node
// startupnamegenerator CLI (sng): generate startup names with an available .com,
// check a single .com, and screen a name against the US (USPTO) and EU (EUIPO)
// trademark registers, from the terminal. Talks to the hosted tools over the keyed
// MCP endpoint (Streamable HTTP). Zero dependencies; Node 18+ for global fetch.

import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const API_URL = process.env.STARTUPNAMEGENERATOR_API_URL || "https://startupnamegenerator.com/api/mcp";
const KEYS_URL = "https://startupnamegenerator.com/mcp";
const PRICING_URL = "https://startupnamegenerator.com/pricing";
const CONFIG_DIR = join(homedir(), ".config", "startupnamegenerator");
const CONFIG_KEY = join(CONFIG_DIR, "key");

// Tiny ANSI, disabled when not a TTY or NO_COLOR is set.
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => paint("1", s);
const dim = (s) => paint("2", s);
const green = (s) => paint("32", s);
const red = (s) => paint("31", s);
const yellow = (s) => paint("33", s);

function resolveKey(flagKey) {
  if (flagKey) return flagKey;
  if (process.env.STARTUPNAMEGENERATOR_API_KEY) return process.env.STARTUPNAMEGENERATOR_API_KEY;
  try {
    return readFileSync(CONFIG_KEY, "utf8").trim();
  } catch {
    return "";
  }
}

function saveKey(key) {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_KEY, key.trim() + "\n", { mode: 0o600 });
}

function die(msg) {
  console.error("\n" + red("  " + msg) + "\n");
  process.exit(1);
}

// Parse a Streamable-HTTP response body (SSE "data: {...}" lines, or bare JSON)
// into the JSON-RPC message that carries a result or error.
function parseRpc(text) {
  const datas = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith("data:")) datas.push(t.slice(5).trim());
  }
  for (const d of datas.length ? datas : [text.trim()]) {
    try {
      const obj = JSON.parse(d);
      if (obj && (obj.result || obj.error)) return obj;
    } catch {
      // skip non-JSON lines
    }
  }
  return null;
}

async function callTool(name, args, key) {
  let res;
  try {
    res = await fetch(API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
  } catch (e) {
    throw new Error(`Network error reaching ${API_URL}: ${e.message}`);
  }
  if (res.status === 401) {
    throw new Error(
      `Unauthorized: your API key is missing, wrong, or revoked.\n  Run \`sng login <key>\` or set STARTUPNAMEGENERATOR_API_KEY.\n  Get a free key at ${KEYS_URL}`
    );
  }
  const text = await res.text();
  const rpc = parseRpc(text);
  if (!rpc) throw new Error(`Unexpected response (HTTP ${res.status}). ${text.slice(0, 200)}`);
  if (rpc.error) throw new Error(rpc.error.message || "Request failed.");
  const content = rpc.result?.content?.[0]?.text ?? "";
  if (rpc.result?.isError) throw new Error(content || "Tool error.");
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

async function cmdGenerate(desc, key) {
  if (!desc || desc.trim().length < 8) {
    die('Describe the business in at least 8 characters, e.g.\n  sng generate "analytics for ecommerce teams"');
  }
  const data = await callTool("generate_names", { description: desc.trim() }, key);
  const names = data.names || [];
  if (!names.length) {
    console.log(dim("\n  No available .coms in this batch. Each run is fresh, try again.\n"));
    return;
  }
  console.log(bold(`\n  ${names.length} names with an available .com\n`));
  for (const n of names) {
    const tag = n.confidence === "confirmed" ? green("available") : yellow("likely available");
    console.log(`  ${bold(n.name + ".com")}  ${tag}`);
  }
  console.log(dim(`\n  ${data.stats?.taken ?? 0} taken .coms filtered out. Screen your pick:  sng screen <name>\n`));
}

async function cmdCheck(name, key) {
  if (!name) die("Usage: sng check <name>");
  const data = await callTool("check_domain", { name }, key);
  const com = data.com;
  const label = com === "available" ? green("available") : com === "taken" ? red("taken") : yellow("unknown");
  console.log(`\n  ${bold(data.name + ".com")}  ${label}\n`);
}

async function cmdScreen(name, context, key) {
  if (!name) die('Usage: sng screen <name> ["what it is for"]');
  const data = await callTool("screen_trademark", { name, ...(context ? { context } : {}) }, key);
  const band = String(data.band || "unknown").toLowerCase();
  const colored = band === "green" ? green(band) : band === "red" ? red(band) : yellow(band);
  console.log(`\n  ${bold(data.name)}   trademark band: ${colored}`);
  const matches = data.matches || [];
  if (matches.length) {
    const where = (data.jurisdictions || ["US", "EU"]).join(", ");
    console.log(dim(`\n  Closest marks (${where}):`));
    for (const m of matches.slice(0, 6)) {
      const mk = m.mark || m.name || m.wordmark || m.text;
      const extra = [m.jurisdiction || m.office, m.status, m.nice_class && `class ${m.nice_class}`].filter(Boolean).join(" · ");
      console.log(`    ${mk || JSON.stringify(m)}${extra ? dim("  " + extra) : ""}`);
    }
  } else {
    console.log(dim("\n  No direct or similar marks surfaced in this search."));
  }
  console.log(
    dim("\n  A registry search, not legal clearance and not legal advice. Confirm with a trademark attorney before you commit.\n")
  );
}

async function cmdScore(name, context, key) {
  if (!name) die('Usage: sng score <name> ["what it is for"]');
  const data = await callTool("score_name", { name, ...(context ? { context } : {}) }, key);
  const score = data.score ?? data.defensibility ?? "?";
  console.log(`\n  ${bold(name)}   defensibility: ${bold(String(score))}/100  ${dim("(" + (data.confidence || "") + ")")}`);
  console.log(dim("  A domain plus trademark signal, never a safety or clearance verdict.\n"));
}

const HELP = `
  ${bold("sng")} ${dim("— startup name generator, in your terminal")}

  ${bold("Commands")}
    sng generate "<what you are building>"    names with an available .com
    sng check <name>                          is <name>.com free?
    sng screen <name> ["what it is for"]       US + EU trademark knockout search
    sng score <name> ["what it is for"]        0-100 defensibility score
    sng login <key>                           save your API key
    sng help                                  this help

  ${bold("Auth")}
    Get a free key at ${KEYS_URL}
    Then:  sng login <key>     ${dim("(or set STARTUPNAMEGENERATOR_API_KEY)")}

  ${bold("Examples")}
    sng generate "invoicing for freelance designers"
    sng check radarpad
    sng screen lumora "fintech payments app"
`;

async function main() {
  const argv = process.argv.slice(2);
  let flagKey = "";
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--key") flagKey = argv[++i] || "";
    else if (a.startsWith("--key=")) flagKey = a.slice(6);
    else if (a === "-h" || a === "--help") rest.unshift("help");
    else if (a === "-v" || a === "--version") rest.unshift("version");
    else rest.push(a);
  }
  const [cmd, ...args] = rest;

  if (!cmd || cmd === "help") return void console.log(HELP);
  if (cmd === "version") return void console.log("startupnamegenerator-cli 0.1.0");
  if (cmd === "login") {
    const key = args[0];
    if (!key || !key.startsWith("sng_")) {
      die(`Usage: sng login <key>\n  Keys start with sng_. Get a free one at ${KEYS_URL}`);
    }
    saveKey(key);
    return void console.log(green('\n  Saved. You are ready:  sng generate "..."\n'));
  }

  const key = resolveKey(flagKey);
  if (!key) {
    die(`No API key found. Get a free one at ${KEYS_URL}, then:\n  sng login <key>     (or set STARTUPNAMEGENERATOR_API_KEY)`);
  }

  try {
    if (cmd === "generate" || cmd === "gen") await cmdGenerate(args.join(" "), key);
    else if (cmd === "check") await cmdCheck(args[0], key);
    else if (cmd === "screen") await cmdScreen(args[0], args.slice(1).join(" "), key);
    else if (cmd === "score") await cmdScore(args[0], args.slice(1).join(" "), key);
    else die(`Unknown command "${cmd}". Run  sng help`);
  } catch (e) {
    let msg = e.message || String(e);
    if (/rate limit|ceiling/i.test(msg)) msg += `\n  More checks:  ${PRICING_URL}`;
    die(msg);
  }
}

main();
