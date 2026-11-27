#!/usr/bin/env node
// CLI: scan a repo for render-phase throw-site candidates.
//
//   node src/cli.mjs <repoPath> [--out <dir>] [--name <repoName>] [--max-per-file <n>]
//
// Outputs (under --out, default: <repoPath>/../results/scanner):
//   report-<name>.json     full report
//   candidates-<name>.csv  flat candidate table

import fs from "node:fs";
import path from "node:path";
import { walkFiles, isTestPath } from "./walk.mjs";
import { parseSource } from "./parse.mjs";
import { analyzeFile, computeRenderPathRanges, findEnclosing } from "./components.mjs";
import { detectSinks } from "./detectors.mjs";
import { scanBoundaryMarkers } from "./boundary.mjs";
import { writeReports } from "./report.mjs";

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") args.out = argv[++i];
    else if (a === "--name") args.name = argv[++i];
    else if (a === "--max-per-file") args.maxPerFile = parseInt(argv[++i], 10);
    else args._.push(a);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const repoPath = args._[0];
if (!repoPath || !fs.existsSync(repoPath)) {
  console.error("usage: node src/cli.mjs <repoPath> [--out <dir>] [--name <name>] [--max-per-file <n>]");
  process.exit(1);
}
const repoName = args.name ?? path.basename(path.resolve(repoPath));
const outDir = args.out ?? path.join(path.resolve(repoPath), "..", "results", "scanner");
const maxPerFile = args.maxPerFile ?? 300;

const files = walkFiles(repoPath);
console.log(`[${repoName}] scanning ${files.length} files under ${repoPath}`);

const t0 = Date.now();
let parsedOk = 0;
let parseFailures = 0;
let componentsTotal = 0;
let classesTotal = 0;
let renderPathRangesTotal = 0;
const allCandidates = [];
const stats = {
  jsonParseAll: 0,
  jsonParseInRender: 0,
  jsonParseGuardedTryCatch: 0,
  stringifyAll: 0,
  stringifyInRender: 0,
  p3LinkedRaw: 0,
  p3RawRaw: 0,
};
const boundaryMarkers = new Map();
const parseFailureFiles = [];
let scanned = 0;

for (const { abs, rel } of files) {
  scanned++;
  if (scanned % 1000 === 0) {
    console.log(`  ...${scanned}/${files.length} files, ${allCandidates.length} candidates so far`);
  }
  let code;
  try {
    code = fs.readFileSync(abs, "utf8");
  } catch {
    parseFailures++;
    continue;
  }
  scanBoundaryMarkers(rel, code, boundaryMarkers);

  let ast;
  try {
    ast = parseSource(code);
  } catch (err) {
    parseFailures++;
    parseFailureFiles.push({ file: rel, error: String(err?.message ?? err).slice(0, 160) });
    continue;
  }
  parsedOk++;

  let analysis;
  try {
    analysis = analyzeFile(ast);
  } catch (err) {
    // analysis failure should not kill the whole scan
    parseFailureFiles.push({ file: rel, error: "analyze: " + String(err?.message ?? err).slice(0, 140) });
    analysis = { functions: [], classes: [] };
  }
  componentsTotal += analysis.functions.filter((f) => f.isComponent).length;
  classesTotal += analysis.classes.filter((c) => c.isReactClass).length;

  let ranges = [];
  try {
    ranges = computeRenderPathRanges(ast, analysis);
  } catch {
    ranges = [];
  }
  renderPathRangesTotal += ranges.length;

  const isTest = isTestPath(rel);
  let fileCandidates = [];
  try {
    const { candidates, stats: s } = detectSinks(ast, ranges, (rs, pos) => findEnclosing(rs, pos));
    for (const k of Object.keys(stats)) stats[k] += s[k] ?? 0;
    fileCandidates = candidates;
  } catch (err) {
    parseFailureFiles.push({ file: rel, error: "detect: " + String(err?.message ?? err).slice(0, 140) });
    continue;
  }

  // line numbers + snippets + per-file cap
  const lineStarts = [];
  let idx = 0;
  for (const line of code.split("\n")) {
    lineStarts.push(idx);
    idx += line.length + 1;
  }
  const posToLine = (pos) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  if (fileCandidates.length > maxPerFile) {
    // keep P1 > P3-linked > P2 > P3-raw priority when trimming
    const prio = { P1: 0, "P3-linked": 1, P2: 2, "P3-raw": 3 };
    fileCandidates.sort((a, b) => (prio[a.category] ?? 9) - (prio[b.category] ?? 9));
    fileCandidates = fileCandidates.slice(0, maxPerFile);
  }

  for (const c of fileCandidates) {
    c.line = posToLine(c.start);
    const raw = code.slice(c.start, c.end);
    c.snippet = raw.replace(/\s+/g, " ").slice(0, 200);
    delete c.start;
    delete c.end;
    c.file = rel;
    c.isTestFile = isTest;
  }
  allCandidates.push(...fileCandidates);
}

const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
const byCategory = {};
for (const c of allCandidates) byCategory[c.category] = (byCategory[c.category] ?? 0) + 1;
const candidatesInAppCode = allCandidates.filter((c) => !c.isTestFile);

const summary = {
  repo: repoName,
  repoPath: path.resolve(repoPath),
  scannedAt: new Date().toISOString(),
  elapsedSeconds: Number(elapsed),
  files: {
    discovered: files.length,
    parsedOk,
    parseFailures,
    testOrExcluded: files.length - files.filter((f) => !isTestPath(f.rel)).length,
  },
  components: {
    functionComponentsAndHooks: componentsTotal,
    classComponents: classesTotal,
    renderPathRanges: renderPathRangesTotal,
  },
  sinks: stats,
  candidates: {
    total: allCandidates.length,
    inAppCode: candidatesInAppCode.length,
    byCategory: byCategory,
    byCategoryAppCode: candidatesInAppCode.reduce((acc, c) => {
      acc[c.category] = (acc[c.category] ?? 0) + 1;
      return acc;
    }, {}),
  },
  errorBoundaryCoverage: Object.fromEntries(boundaryMarkers),
};

const result = { summary, candidates: allCandidates, parseFailureFiles: parseFailureFiles.slice(0, 100) };
const { reportPath, csvPath } = writeReports(outDir, repoName, result);

console.log(`\n[${repoName}] done in ${elapsed}s`);
console.log(`  files: ${parsedOk} parsed, ${parseFailures} failed`);
console.log(`  components: ${componentsTotal} fn + ${classesTotal} class`);
console.log(`  candidates: ${allCandidates.length} total (${candidatesInAppCode.length} in app code)`);
for (const [cat, n] of Object.entries(byCategory)) console.log(`    ${cat}: ${n}`);
console.log(`  error boundary markers:`, Object.fromEntries([...boundaryMarkers].filter(([k]) => !k.startsWith("files:"))));
console.log(`  report: ${reportPath}`);
console.log(`  csv:    ${csvPath}`);
