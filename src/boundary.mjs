// Repo-level Error Boundary coverage scan.
// Heuristic, file-level: which files define or use an Error Boundary.
// Per-candidate boundary mapping is explicitly out of scope (limitation).

export const BOUNDARY_PATTERNS = [
  { key: "getDerivedStateFromError", re: /\bgetDerivedStateFromError\b/ },
  { key: "componentDidCatch", re: /\bcomponentDidCatch\b/ },
  { key: "component-name", re: /\bclass\s+\w*ErrorBoundary\w*\b|\bconst\s+\w*ErrorBoundary\w*\b|\bfunction\s+\w*ErrorBoundary\w*\b/ },
  { key: "library", re: /from\s+["']react-error-boundary["']/ },
  { key: "jsx-usage", re: /<ErrorBoundary\b/ },
];

export function scanBoundaryMarkers(relPath, code, markers) {
  for (const { key, re } of BOUNDARY_PATTERNS) {
    if (re.test(code)) {
      markers.set(key, (markers.get(key) ?? 0) + 1);
      if (key !== "jsx-usage") markers.set(`files:${key}`, (markers.get(`files:${key}`) ?? 0) + 1);
    }
  }
}
