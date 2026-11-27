#!/usr/bin/env node
// Triage helper: dump source context around candidates for manual review.
//
//   node src/triage.mjs <repoRoot> <report.json> [--category P1] [--context 15] [--out file.md]
//
// Produces a markdown doc: one block per candidate with file:line, metadata,
// and surrounding source lines (with line numbers) for data-source classification.

import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const args = { _: [], context: 15 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--category") args.category = argv[++i];
    else if (a === "--context") args.context = parseInt(argv[++i], 10);
    else if (a === "--out") args.out = argv[++i];
    else args._.push(a);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const repoRoot = args._[0];
const reportPath = args._[1];
if (!repoRoot || !reportPath) {
  console.error("usage: node src/triage.mjs <repoRoot> <report.json> [--category P1] [--context n] [--out file]");
  process.exit(1);
}

const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
const candidates = report.candidates.filter((c) => !args.category || c.category === args.category);

// data-source markers for quick delivery classification
const MARKERS = {
  URL: /searchParams|useSearchParams|location\.hash|location\.search|useParams|URLSearchParams|qs\.parse|rison/,
  SERVER: /useQuery|useSWR|fetch\(|axios|useLoaderData|queryClient|props\.data|\.json\(\)|useMutation|graphql|trpc|useSubscription/i,
  STORAGE: /localStorage|sessionStorage|document\.cookie/,
  FILE: /FileReader|readAsText|\.files\b|import.*file|drop/i,
  MSG: /postMessage|addEventListener\("message|MessageEvent/i,
};

const out = [];
out.push(`# Triage: ${report.summary.repo} — ${candidates.length} ${args.category ?? "all"} candidates\n`);

for (const c of candidates) {
  const abs = path.join(repoRoot, c.file);
  let lines;
  try {
    lines = fs.readFileSync(abs, "utf8").split("\n");
  } catch {
    out.push(`## ${c.file}:${c.line}\n\n(file unreadable)\n`);
    continue;
  }
  const start = Math.max(0, c.line - 1 - args.context);
  const end = Math.min(lines.length, c.line + args.context);
  const contextText = lines.slice(start, end).join("\n");
  const found = Object.entries(MARKERS).filter(([, re]) => re.test(contextText)).map(([k]) => k);
  out.push(`## ${c.file}:${c.line} — ${c.category} in \`${c.renderPath}\``);
  out.push(`- snippet: \`${c.snippet}\``);
  out.push(`- root: \`${c.root ?? ""}\`, hops: ${c.hops ?? "-"}, guards: tryCatch=${c.guarded?.tryCatch}, optionalChaining=${c.guarded?.optionalChaining}, nullGuard=${c.guarded?.nullGuard}`);
  out.push(`- delivery-markers: ${found.length ? found.join(", ") : "none"}`);
  out.push("");
  for (let i = start; i < end; i++) {
    const marker = i + 1 === c.line ? ">>" : "  ";
    out.push(`${marker} ${String(i + 1).padStart(5)} | ${lines[i]}`);
  }
  out.push("");
}

const text = out.join("\n");
if (args.out) {
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, text);
  console.log(`wrote ${args.out} (${candidates.length} candidates)`);
} else {
  console.log(text);
}
