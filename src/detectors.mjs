// Sink detectors (one @babel/traverse pass per file):
//   P1        JSON.parse(<non-literal>)              -> SyntaxError
//   P2        JSON.stringify(<non-literal>)          -> TypeError (circular) / RangeError (deep)
//   P3-linked member chain >=2 hops rooted at a JSON.parse result
//                                                    -> TypeError (null/undefined access)
//   P3-raw    member chain >=3 hops in render path   -> TypeError (low precision, raw bucket)
//
// Guard heuristics recorded per candidate: enclosing try/catch, optional chaining
// (partial), &&/ternary null-guards on the chain root.

import _traverse from "@babel/traverse";

const traverse = typeof _traverse === "function" ? _traverse : _traverse.default;

const SAFE_CHAIN_ROOTS = new Set([
  "console", "JSON", "Math", "Number", "String", "Array", "Object", "Promise",
  "Symbol", "Reflect", "Intl", "module", "require", "globalThis",
  "__dirname", "__filename", "crypto", "performance",
]);

const FUNCTION_SCOPE_TYPES = "FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ClassMethod|ClassPrivateMethod|ObjectMethod";

function isJsonCall(node, method) {
  return (
    node?.type === "MemberExpression" &&
    node.object?.type === "Identifier" &&
    node.object.name === "JSON" &&
    node.property?.type === "Identifier" &&
    node.property.name === method &&
    !node.computed
  );
}

export function detectSinks(ast, renderRanges, findEnclosing) {
  const candidates = [];
  const stats = {
    jsonParseAll: 0,
    jsonParseInRender: 0,
    jsonParseGuardedTryCatch: 0,
    stringifyAll: 0,
    stringifyInRender: 0,
    p3LinkedRaw: 0,
    p3RawRaw: 0,
  };

  // per-function-scope variables assigned from JSON.parse
  const scopeStack = [];

  const registerParsedVar = (name) => {
    const scope = scopeStack[scopeStack.length - 1];
    if (scope && name) scope.parsedVars.add(name);
  };

  const isParsedVar = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].parsedVars.has(name)) return true;
    }
    return false;
  };

  function inTryCatch(path) {
    let p = path.parentPath;
    while (p) {
      if (p.node.type === "TryStatement") return true;
      p = p.parentPath;
    }
    return false;
  }

  function analyzeChain(path) {
    let node = path.node;
    let hops = 0;
    let optionalAll = true;
    let optionalSome = false;
    while (node.type === "MemberExpression") {
      hops += 1;
      if (node.optional) optionalSome = true;
      else optionalAll = false;
      node = node.object;
    }
    let rootName = null;
    let rootType = node.type;
    if (node.type === "Identifier") rootName = node.name;
    else if (node.type === "ThisExpression") rootName = "this";
    else if (node.type === "CallExpression") {
      if (isJsonCall(node.callee, "parse")) {
        rootName = "JSON.parse()";
        rootType = "json-parse-call";
      } else if (node.callee?.type === "Identifier") {
        rootName = node.callee.name;
      } else if (node.callee?.type === "MemberExpression") {
        rootName = node.callee.property?.name ?? null;
      }
    }
    return { hops, rootName, rootType, optionalAll, optionalSome };
  }

  function nullGuardOnRoot(path, rootName) {
    if (!rootName) return false;
    let p = path.parentPath;
    for (let depth = 0; p && depth < 4; depth++, p = p.parentPath) {
      const n = p.node;
      if (n.type === "LogicalExpression" && (n.operator === "&&" || n.operator === "??")) {
        if (subtreeHasIdentifierNamed(n.left, rootName)) return true;
      }
      if (n.type === "ConditionalExpression" && n.test && subtreeHasIdentifierNamed(n.test, rootName)) return true;
      if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ClassMethod", "Program"].includes(n.type)) break;
    }
    return false;
  }

  function subtreeHasIdentifierNamed(root, name) {
    let found = false;
    (function walk(n) {
      if (found || !n || typeof n.type !== "string") return;
      if (n.type === "Identifier" && n.name === name) {
        found = true;
        return;
      }
      for (const key of Object.keys(n)) {
        if (["loc", "start", "end", "leadingComments", "trailingComments", "innerComments", "extra"].includes(key)) continue;
        const v = n[key];
        if (Array.isArray(v)) for (const item of v) { if (item && typeof item.type === "string") walk(item); }
        else if (v && typeof v.type === "string") walk(v);
      }
    })(root);
    return found;
  }

  traverse(ast, {
    [FUNCTION_SCOPE_TYPES]: {
      enter() {
        scopeStack.push({ parsedVars: new Set() });
      },
      exit() {
        scopeStack.pop();
      },
    },

    VariableDeclarator(path) {
      const init = path.node.init;
      const name = path.node.id?.type === "Identifier" ? path.node.id.name : null;
      if (name && init && isJsonCall(init.callee, "parse")) registerParsedVar(name);
    },
    AssignmentExpression(path) {
      const { left, right } = path.node;
      if (left.type === "Identifier" && isJsonCall(right.callee, "parse")) registerParsedVar(left.name);
    },

    CallExpression(path) {
      const callee = path.node.callee;

      // ---- P1: JSON.parse ----
      if (isJsonCall(callee, "parse")) {
        stats.jsonParseAll += 1;
        const arg = path.node.arguments[0];
        const argKind = !arg
          ? "none"
          : arg.type === "StringLiteral" || (arg.type === "TemplateLiteral" && arg.expressions.length === 0)
            ? "literal"
            : "dynamic";
        const ctx = findEnclosing(renderRanges, path.node.start);
        if (ctx) stats.jsonParseInRender += 1;
        if (inTryCatch(path)) stats.jsonParseGuardedTryCatch += 1;
        if (argKind === "dynamic" && ctx) {
          candidates.push({
            category: "P1",
            start: path.node.start,
            end: path.node.end,
            line: 0, // filled by caller from node -> line map
            argKind,
            renderPath: ctx.label,
            guarded: { tryCatch: inTryCatch(path) },
          });
        }
        return;
      }

      // ---- P2: JSON.stringify ----
      if (isJsonCall(callee, "stringify")) {
        stats.stringifyAll += 1;
        const ctx = findEnclosing(renderRanges, path.node.start);
        if (!ctx) return;
        stats.stringifyInRender += 1;
        const args = path.node.arguments;
        const dynamic = args.some((a) => a && !["StringLiteral", "NumericLiteral", "NullLiteral", "BooleanLiteral"].includes(a.type));
        if (!dynamic) return;
        candidates.push({
          category: "P2",
          start: path.node.start,
          end: path.node.end,
          line: 0,
          args: args.length,
          renderPath: ctx.label,
          guarded: { tryCatch: inTryCatch(path) },
        });
      }
    },

    MemberExpression(path) {
      // only analyze the outermost member of a chain
      const parent = path.parentPath?.node;
      if (parent?.type === "MemberExpression" && parent.object === path.node) return;

      const chain = analyzeChain(path);
      if (chain.hops < 2) return;
      if (!chain.rootName) return;
      if (chain.rootType === "Identifier" && SAFE_CHAIN_ROOTS.has(chain.rootName)) return;
      if (chain.optionalAll) return; // every hop optional-chained

      const isJsonParseRoot = chain.rootType === "json-parse-call";
      const isParsedRoot = isJsonParseRoot || (chain.rootType === "Identifier" && isParsedVar(chain.rootName));

      if (isParsedRoot && chain.hops >= 2) {
        // P3-linked: property access chain on a JSON.parse result
        const ctx = findEnclosing(renderRanges, path.node.start);
        if (!ctx) return;
        stats.p3LinkedRaw += 1;
        candidates.push({
          category: "P3-linked",
          start: path.node.start,
          end: path.node.end,
          line: 0,
          hops: chain.hops,
          root: chain.rootName,
          renderPath: ctx.label,
          guarded: {
            tryCatch: inTryCatch(path),
            optionalChaining: chain.optionalSome,
            nullGuard: nullGuardOnRoot(path, isJsonParseRoot ? null : chain.rootName),
          },
        });
        return;
      }

      // P3-raw: deep unguarded chains in render path (low precision bucket)
      if (chain.hops >= 3) {
        const ctx = findEnclosing(renderRanges, path.node.start);
        if (!ctx) return;
        if (nullGuardOnRoot(path, chain.rootName)) return;
        stats.p3RawRaw += 1;
        candidates.push({
          category: "P3-raw",
          start: path.node.start,
          end: path.node.end,
          line: 0,
          hops: chain.hops,
          root: chain.rootName,
          renderPath: ctx.label,
          guarded: {
            tryCatch: inTryCatch(path),
            optionalChaining: chain.optionalSome,
            nullGuard: false,
          },
        });
      }
    },
  });

  return { candidates, stats };
}
