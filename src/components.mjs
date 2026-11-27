// Component & render-path detection (via @babel/traverse).
//
// Render path = lexical bodies of:
//   - function components (functions containing JSX, PascalCase name) and hooks (use[A-Z]*)
//   - class components: render() + lifecycle methods + methods reachable from them
//     via `this.method(...)` calls (BFS within the class)
//   - module-scope functions referenced from any of the above (one-hop BFS within module)
//
// Deliberate heuristic: cross-module data flow is out of scope (documented limitation).

import _traverse from "@babel/traverse";

// @babel/traverse ships both CJS and ESM builds; import shape varies by Node version.
const traverse = typeof _traverse === "function" ? _traverse : _traverse.default;

const LIFECYCLE_METHODS = new Set([
  "render",
  "componentDidCatch",
  "getDerivedStateFromError",
  "getDerivedStateFromProps",
  "getSnapshotBeforeUpdate",
  "shouldComponentUpdate",
  "componentDidMount",
  "componentDidUpdate",
  "componentWillUnmount",
]);

function containsJSX(node) {
  let found = false;
  (function walk(n) {
    if (found || !n || typeof n.type !== "string") return;
    if (n.type === "JSXElement" || n.type === "JSXFragment") {
      found = true;
      return;
    }
    for (const key of Object.keys(n)) {
      if (["loc", "start", "end", "leadingComments", "trailingComments", "innerComments", "extra", "regex"].includes(key)) continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const item of v) {
          if (item && typeof item.type === "string") walk(item);
          if (found) return;
        }
      } else if (v && typeof v.type === "string") {
        walk(v);
      }
      if (found) return;
    }
  })(node);
  return found;
}

function isReactClassSuper(superNode) {
  if (!superNode) return false;
  const name = superNode.type === "Identifier" ? superNode.name : superNode.type === "MemberExpression" ? superNode.property?.name : null;
  return name === "Component" || name === "PureComponent";
}

export function analyzeFile(ast) {
  const functions = []; // { name, start, end, isComponent, isHook, isTopLevel }
  const classes = []; // { name, start, end, isReactClass, methods: Map<name, node> }

  traverse(ast, {
    Function(path) {
      // skip class methods (they are registered as class members below)
      if (path.parentPath?.isClassMethod?.() || path.parentPath?.isClassPrivateMethod?.()) return;

      const node = path.node;
      let name = node.id?.name ?? null;
      if (!name) {
        const parent = path.parentPath?.node;
        if (parent?.type === "VariableDeclarator" && parent.id?.type === "Identifier") name = parent.id.name;
        else if (parent?.type === "AssignmentExpression" && parent.left?.type === "Identifier") name = parent.left.name;
        else if (parent?.type === "ObjectProperty" && parent.key?.type === "Identifier") name = parent.key.name;
        else if (parent?.type === "Property" && parent.key?.type === "Identifier") name = parent.key.name;
      }

      const isHook = !!name && /^use[A-Z]/.test(name);
      const isComponent = !!name && /^[A-Z]/.test(name) && containsJSX(node.body);
      const fp = path.getFunctionParent();
      const isTopLevel = !!fp && fp.block?.type === "Program";
      functions.push({ name, start: node.start, end: node.end, isComponent, isHook, isTopLevel, jsx: containsJSX(node.body) });
    },

    "ClassDeclaration|ClassExpression"(path) {
      const node = path.node;
      const name = node.id?.name ?? null;
      const methods = new Map();
      for (const m of node.body.body) {
        if ((m.type === "ClassMethod" || m.type === "ClassPrivateMethod") && m.key && m.body) {
          const mname = m.key.name ?? (m.key.type === "StringLiteral" ? m.key.value : null);
          if (mname) methods.set(mname, m);
        }
      }
      const isReactClass = isReactClassSuper(node.superClass) || (methods.has("render") && containsJSX(methods.get("render").body));
      classes.push({ name, start: node.start, end: node.end, isReactClass, methods });
    },
  });

  return { functions, classes };
}

export function computeRenderPathRanges(ast, analysis) {
  const ranges = [];

  const addRange = (start, end, label) => {
    if (start != null && end != null && !ranges.some((x) => x.start === start && x.end === end)) {
      ranges.push({ start, end, label });
    }
  };

  // 1. function components & hooks
  for (const fn of analysis.functions) {
    if (fn.isComponent) addRange(fn.start, fn.end, `component:${fn.name}`);
    else if (fn.isHook) addRange(fn.start, fn.end, `hook:${fn.name}`);
  }

  // 2. class components: lifecycle roots + this.method BFS
  for (const cls of analysis.classes) {
    if (!cls.isReactClass) continue;
    const clsName = cls.name ?? "AnonymousClass";
    const visited = new Set();
    const queue = [];

    for (const [mname, m] of cls.methods) {
      if (LIFECYCLE_METHODS.has(mname)) {
        visited.add(mname);
        addRange(m.start, m.end, `class:${clsName}.${mname}`);
        queue.push(mname);
      }
    }

    // collect this.method(...) call edges between methods
    const callEdges = new Map();
    for (const [mname, m] of cls.methods) {
      const callees = new Set();
      (function walk(n) {
        if (!n || typeof n.type !== "string") return;
        if (n.type === "MemberExpression" && n.object?.type === "ThisExpression" && n.property?.type === "Identifier" && cls.methods.has(n.property.name)) {
          callees.add(n.property.name);
        }
        for (const key of Object.keys(n)) {
          if (["loc", "start", "end", "leadingComments", "trailingComments", "innerComments", "extra"].includes(key)) continue;
          const v = n[key];
          if (Array.isArray(v)) for (const item of v) { if (item && typeof item.type === "string") walk(item); }
          else if (v && typeof v.type === "string") walk(v);
        }
      })(m);
      callEdges.set(mname, callees);
    }

    while (queue.length) {
      const cur = queue.pop();
      for (const callee of callEdges.get(cur) ?? []) {
        if (visited.has(callee)) continue;
        visited.add(callee);
        const m = cls.methods.get(callee);
        if (m) {
          addRange(m.start, m.end, `class:${clsName}.${callee}`);
          queue.push(callee);
        }
      }
    }
  }

  // 3. module-level one-hop: top-level functions referenced inside render-path ranges
  const topLevelFns = analysis.functions.filter((f) => f.isTopLevel && f.name && !f.isComponent && !f.isHook);
  if (topLevelFns.length) {
    // identifier index: name -> positions of Identifier nodes (reference positions)
    const identIndex = new Map();
    traverse(ast, {
      Identifier(path) {
        // skip declaration positions (id/params) — references only
        const parent = path.parentPath;
        if (!parent) return;
        if (parent.isVariableDeclarator() && parent.node.id === path.node) return;
        if ((parent.isFunctionDeclaration() || parent.isClassDeclaration()) && parent.node.id === path.node) return;
        if (parent.isFunction() && path.listKey === "params") return;
        if ((parent.isObjectProperty() || parent.isProperty()) && parent.node.key === path.node && !parent.node.computed) return;
        if ((parent.isClassMethod() || parent.isClassPrivateMethod()) && parent.node.key === path.node && !parent.node.computed) return;
        if (parent.isMemberExpression() && parent.node.property === path.node && !parent.node.computed) return;
        const positions = identIndex.get(path.node.name);
        if (positions) positions.push(path.node.start);
        else identIndex.set(path.node.name, [path.node.start]);
      },
    });
    // map positions to names present in ranges
    const inRange = (pos) => ranges.some((r) => pos >= r.start && pos <= r.end);
    for (const fn of topLevelFns) {
      const positions = identIndex.get(fn.name);
      if (!positions) continue;
      if (positions.some(inRange)) {
        addRange(fn.start, fn.end, `module-fn:${fn.name}`);
      }
    }
  }

  return ranges;
}

export function findEnclosing(ranges, pos) {
  let best = null;
  for (const r of ranges) {
    if (pos >= r.start && pos <= r.end) {
      if (!best || r.end - r.start < best.end - best.start) best = r;
    }
  }
  return best;
}
