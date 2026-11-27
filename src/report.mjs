// Report writers: JSON + CSV outputs.
import fs from "node:fs";
import path from "node:path";

export function writeReports(outDir, repoName, result) {
  fs.mkdirSync(outDir, { recursive: true });

  const reportPath = path.join(outDir, `report-${repoName}.json`);
  fs.writeFileSync(reportPath, JSON.stringify(result, null, 2));

  const csvPath = path.join(outDir, `candidates-${repoName}.csv`);
  const header = "category,file,line,renderPath,hops,root,tryCatch,optionalChaining,nullGuard,snippet";
  const rows = result.candidates.map((c) => {
    const esc = (s) => `"${String(s ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
    return [
      c.category,
      esc(c.file),
      c.line,
      esc(c.renderPath),
      c.hops ?? "",
      esc(c.root),
      c.guarded?.tryCatch ?? false,
      c.guarded?.optionalChaining ?? false,
      c.guarded?.nullGuard ?? false,
      esc(c.snippet),
    ].join(",");
  });
  fs.writeFileSync(csvPath, [header, ...rows].join("\n") + "\n");

  return { reportPath, csvPath };
}
