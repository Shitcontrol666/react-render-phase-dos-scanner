// Babel parsing helper with broad plugin coverage and error recovery.
import * as babelParser from "@babel/parser";

// @babel/parser is CJS; named exports may not surface under ESM interop, and
// recent versions dropped the parseSync alias (parse is synchronous).
const parseSync = babelParser.parseSync ?? babelParser.parse ?? babelParser.default?.parseSync ?? babelParser.default?.parse;

const PLUGINS = [
  "jsx",
  "typescript",
  "decorators-legacy",
  "classProperties",
  "classPrivateProperties",
  "classPrivateMethods",
  "dynamicImport",
  "topLevelAwait",
  "importMeta",
  "nullishCoalescingOperator",
  "optionalChaining",
  "logicalAssignment",
  "privateIn",
  "explicitResourceManagement",
];

export function parseSource(code) {
  return parseSync(code, {
    sourceType: "unambiguous",
    plugins: PLUGINS,
    errorRecovery: true,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    allowSuperOutsideMethod: true,
    allowUndeclaredExports: true,
  });
}
