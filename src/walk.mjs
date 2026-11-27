// File discovery: walk a repo tree, filter to scannable JS/TS sources.
import fs from "node:fs";
import path from "node:path";

const SCANNABLE_EXT = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts"]);

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".hg", ".svn",
  "dist", "build", "out", ".next", ".nuxt", ".output", ".svelte-kit",
  "coverage", "__snapshots__", ".cache", ".turbo", ".vercel", ".yarn",
  "vendor", "tmp", ".gitlab", ".github", "cypress", "playwright-report",
]);

const SKIP_DIR_PATTERNS = [/__tests?__/, /(^|\/)tests?(\/|$)/, /__mocks__/, /(^|\/)test-utils(\/|$)/];

const SKIP_FILE_PATTERNS = [/\.min\.(js|mjs|cjs)$/, /\.d\.[cm]?ts$/, /\.test\.[cm]?[jt]sx?$/, /\.spec\.[cm]?[jt]sx?$/, /\.bench\./, /\.stories\.[cm]?[jt]sx?$/];

export function isTestPath(relPath) {
  return SKIP_DIR_PATTERNS.some((re) => re.test(relPath)) || SKIP_FILE_PATTERNS.some((re) => re.test(relPath));
}

export function isScannableFile(relPath) {
  const ext = path.extname(relPath);
  if (!SCANNABLE_EXT.has(ext)) return false;
  const base = path.basename(relPath);
  if (SKIP_FILE_PATTERNS.some((re) => re.test(base))) return false;
  return true;
}

export function walkFiles(rootDir) {
  const files = [];
  const queue = [rootDir];
  while (queue.length) {
    const dir = queue.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (SKIP_DIR_PATTERNS.some((re) => re.test(rel + "/"))) continue;
        queue.push(full);
      } else if (entry.isFile()) {
        if (!isScannableFile(rel)) continue;
        files.push({ abs: full, rel });
      }
    }
  }
  return files;
}
