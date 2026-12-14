# react-render-phase-dos-scanner

AST scanner that finds **render-phase throw-sites** in React codebases — the sink
patterns behind the "React Render-Phase DoS" research (unvalidated user content
parsed during React render → unhandled exception → component tree unmounted).

Built on `@babel/parser` + `@babel/traverse`. No runtime dependency on the scanned
projects; reads source files as text.

Full write-up: **[React Render-Phase DoS: Crashing Apps with Unvalidated User
Content](https://shitcontrol666.github.io/react-render-phase-dos-article/)**.

## What it detects

| Category | Pattern | Exception at the other end |
|---|---|---|
| **P1** | `JSON.parse(<dynamic value>)` in render path | `SyntaxError` |
| **P2** | `JSON.stringify(<dynamic value>)` in render path | `TypeError` / `RangeError` (deep structures) |
| **P3-linked** | member chain rooted at a `JSON.parse` result | `TypeError` (null/undefined access) |
| **P3-raw** | deep unguarded member chains (≥3 hops) in render path | `TypeError` (low precision, counted separately) |

For every candidate it records the render-path context (component / hook /
class method), available guards (enclosing `try/catch`, optional chaining,
`&&`/ternary null-guards) and repo-level Error Boundary usage.

"Render path" is a heuristic, not a proof: function components and hooks,
class-component lifecycle methods plus methods reachable from them via `this.*`
calls, and module-scope functions referenced from any of the above (one hop).
Cross-module data flow is out of scope — every severity claim requires manual
code review of the flagged candidates.

## Usage

```bash
npm install
node src/cli.mjs <repoPath> [--out <dir>] [--name <name>] [--max-per-file <n>]
```

Example:

```bash
node src/cli.mjs ../some-react-app --out ../results --name some-react-app
```

Outputs:

- `report-<name>.json` — full report (summary stats + every candidate with file,
  line, render-path context, guards, snippet)
- `candidates-<name>.csv` — flat table for quick filtering

## Triage helper

Dump readable source context around candidates for manual review:

```bash
node src/triage.mjs <repoPath> <report.json> [--category P1] [--context 15] [--out file.md]
```

Adds `delivery-markers` (URL / SERVER / STORAGE / FILE / MSG) to each candidate
to speed up data-source classification.

## Scale reference

The scanner has processed 35 open-source React repositories (~193k files,
~73k components) in a few minutes total. Numbers from that campaign are
published in the accompanying research write-up.

## License

MIT
