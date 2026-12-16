import { Rule, Scope } from "eslint"
import * as ESTree from "estree"

// Wraps eslint-plugin-security's `detect-non-literal-fs-filename` rule. The upstream rule
// looks only at the syntax of each filename argument, so it reports every fs call whose
// path comes from a local function. This wrapper drops a report when every flagged
// argument is one of these proven-safe shapes. `resolve` and `join` must be imported from
// the `path` module (or `node:path`), and every binding involved must be immutable:
//
//   A. a local call whose helper checks containment before returning the path:
//        function underRoot(file) {
//          const path = resolve(base, file)
//          if (!path.startsWith(base + sep)) throw new Error("outside")
//          return path
//        }
//      Whatever the arguments are, the returned path is under `base`. The check must be a
//      top-level statement of the helper that always throws when it fails.
//
//   B. a local call whose helper resolves a trusted root against helper parameters only,
//      and whose call-site arguments are closed values (string literals, conditionals of
//      them, or constants bound to them). An omitted parameter must have a closed default:
//        function repoFile(name) { return resolve(ROOT, name) }
//        repoFile("rules.ts")  /  repoFile(flag ? "a.ts" : "b.ts")
//      A trusted root is a constant bound once, to a literal or to a path call over
//      trusted values, and never written after initialization.
//
//   C. a `const` binding whose initializer is one of the above, or a literal.
//
// Anything else, including a local helper without the containment check and with a
// non-closed argument, is reported exactly as the upstream rule reports it.
//
// Known limit: the containment check is lexical. `resolve` does not follow symlinks, so a
// symlink inside the root that points outside it passes the check. Static analysis cannot
// see the filesystem, so this is not detected.

const MAX_DEPTH = 5
const PATH_MODULES = new Set(["path", "node:path"])
const PATH_FUNCTIONS = new Set(["resolve", "join"])
const PATH_SEPARATOR = new Set(["sep"])

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression"
])

type SourceCodeLike = { "getScope": (node: ESTree.Node) => Scope.Scope }
type LocalFunction = ESTree.FunctionDeclaration | ESTree.FunctionExpression | ESTree.ArrowFunctionExpression

// Loose view of a scope definition, so the import and declaration shapes can be checked
type DefinitionLike = { "type": string; "node": ESTree.Node; "parent"?: ESTree.Node | null }

export function withContainedPathGuard (rule: Rule.RuleModule): Rule.RuleModule {
  return {
    "meta": rule.meta,
    create (context) {
      const sourceCode = context.getSourceCode()
      const guardedContext = Object.create(context, {
        "report": {
          "value": (descriptor: Rule.ReportDescriptor) => {
            const node = (descriptor as { "node"?: ESTree.Node }).node
            const message = (descriptor as { "message"?: string }).message ?? ""
            if (!node || node.type !== "CallExpression" || !isContainedFsCall(node, message, sourceCode)) {
              context.report(descriptor)
            }
          },
          "enumerable": true
        }
      })
      return rule.create(guardedContext)
    }
  }
}

// The upstream message ends with "non literal argument at index 0,2"; only those
// arguments need proof. If the message does not parse, nothing is suppressed.
function isContainedFsCall (call: ESTree.CallExpression, message: string, sourceCode: SourceCodeLike): boolean {
  const match = /non literal argument at index ([\d,]+)$/.exec(message)
  if (!match) return false
  const indices = match[1].split(",").map(Number)
  return indices.every(index => {
    const arg = call.arguments[index]
    return arg !== undefined && arg.type !== "SpreadElement" && isSafePath(arg, sourceCode, 0)
  })
}

function isSafePath (expr: ESTree.Node, sourceCode: SourceCodeLike, depth: number): boolean {
  if (depth > MAX_DEPTH) return false
  switch (expr.type) {
    case "Literal":
      return true
    case "TemplateLiteral":
      return expr.expressions.length === 0
    case "Identifier": {
      const init = constantInitializer(expr, sourceCode)
      return init !== null && isSafePath(init, sourceCode, depth + 1)
    }
    case "CallExpression":
      return isSafeHelperCall(expr, sourceCode, depth)
    default:
      return false
  }
}

// Closed values: literals, and conditionals whose branches are closed
function isClosedValue (expr: ESTree.Node, sourceCode: SourceCodeLike, depth: number): boolean {
  if (depth > MAX_DEPTH) return false
  switch (expr.type) {
    case "Literal":
      return true
    case "TemplateLiteral":
      return expr.expressions.length === 0
    case "ConditionalExpression":
      return isClosedValue(expr.consequent, sourceCode, depth + 1)
        && isClosedValue(expr.alternate, sourceCode, depth + 1)
    case "Identifier": {
      const init = constantInitializer(expr, sourceCode)
      return init !== null && isClosedValue(init, sourceCode, depth + 1)
    }
    default:
      return false
  }
}

// Values that cannot be attacker-controlled: literals, `__dirname`, constants bound once
// to such values, and path calls over such values. Parameters are never trusted.
function isTrustedValue (expr: ESTree.Node, sourceCode: SourceCodeLike, depth: number): boolean {
  if (depth > MAX_DEPTH) return false
  switch (expr.type) {
    case "Literal":
      return true
    case "TemplateLiteral":
      return expr.expressions.length === 0
    case "Identifier": {
      const variable = resolveVariable(expr, sourceCode)
      if (!variable || variable.defs.length === 0) return expr.name === "__dirname"
      if (variable.defs.some(d => d.type === "Parameter") || isWrittenAfterInit(variable)) return false
      const init = constantInitializer(expr, sourceCode)
      return init !== null && isTrustedValue(init, sourceCode, depth + 1)
    }
    case "CallExpression":
      return isPathCall(expr, sourceCode)
        && expr.arguments.every(arg => arg.type !== "SpreadElement" && isTrustedValue(arg, sourceCode, depth + 1))
    default:
      return false
  }
}

function isSafeHelperCall (call: ESTree.CallExpression, sourceCode: SourceCodeLike, depth: number): boolean {
  if (call.callee.type !== "Identifier") return false
  const fn = localFunction(call.callee, sourceCode)
  if (!fn) return false
  if (hasContainmentCheck(fn, sourceCode)) return true
  return hasFixedRoot(fn, sourceCode)
    && suppliesClosedArguments(call, fn, sourceCode, depth)
}

// Every parameter must be a plain name that receives a closed argument. A parameter the
// call omits must have a closed default, otherwise the helper would see `undefined`.
function suppliesClosedArguments (
  call: ESTree.CallExpression,
  fn: LocalFunction,
  sourceCode: SourceCodeLike,
  depth: number
): boolean {
  if (call.arguments.some(arg => arg.type === "SpreadElement")) return false
  return fn.params.every((param, index) => {
    const name = param.type === "AssignmentPattern" ? param.left : param
    if (name.type !== "Identifier") return false
    if (index < call.arguments.length) {
      return isClosedValue(call.arguments[index], sourceCode, depth + 1)
    }
    return param.type === "AssignmentPattern" && isClosedValue(param.right, sourceCode, depth + 1)
  })
}

// Case A: `const p = resolve(R, ...)`, then `if (!p.startsWith(R + sep)) throw ...`, then `return p`
function hasContainmentCheck (fn: LocalFunction, sourceCode: SourceCodeLike): boolean {
  if (fn.body.type !== "BlockStatement") return false
  const statements = fn.body.body
  const last = statements.length - 1
  const ret = statements[last]
  if (!ret || ret.type !== "ReturnStatement" || !ret.argument || ret.argument.type !== "Identifier") return false
  // Any other return would hand the caller a path that was never checked
  if (statements.slice(0, last).some(containsReturn)) return false
  const pName = ret.argument.name

  const declIndex = statements.findIndex(s => declaresConst(s, pName))
  if (declIndex < 0) return false
  const pInit = constInitOf(statements[declIndex], pName)
  if (!pInit || pInit.type !== "CallExpression" || !isPathCall(pInit, sourceCode)) return false
  const root = pInit.arguments[0]
  if (!root || root.type !== "Identifier") return false
  const rootVar = resolveVariable(root, sourceCode)
  if (!rootVar || isWrittenAfterInit(rootVar)) return false

  return statements.some((s, index) =>
    index > declIndex && index < last
    && s.type === "IfStatement"
    && isStartsWithGuard(s.test, pName, root.name, sourceCode)
    && alwaysThrows(s.consequent)
  )
}

// Case B: the helper returns `resolve(ROOT, ...)` with a trusted ROOT, and the remaining
// path parts are the helper's own parameters or constants bound to closed values
function hasFixedRoot (fn: LocalFunction, sourceCode: SourceCodeLike): boolean {
  const returned = returnedExpression(fn)
  if (!returned || returned.type !== "CallExpression" || !isPathCall(returned, sourceCode)) return false
  const [root, ...parts] = returned.arguments
  if (!root || root.type !== "Identifier" || !isTrustedValue(root, sourceCode, 0)) return false

  return parts.every(part => {
    if (part.type === "SpreadElement") return false
    if (part.type === "Literal") return true
    if (part.type !== "Identifier") return false
    const variable = resolveVariable(part, sourceCode)
    if (!variable) return false
    if (variable.defs.some(d => isParameterOf(d, fn))) return true
    return isConstantClosed(part, sourceCode)
  })
}

function isConstantClosed (id: ESTree.Identifier, sourceCode: SourceCodeLike): boolean {
  const init = constantInitializer(id, sourceCode)
  return init !== null && isClosedValue(init, sourceCode, 0)
}

function returnedExpression (fn: LocalFunction): ESTree.Expression | null {
  if (fn.body.type !== "BlockStatement") return fn.body
  const statements = fn.body.body
  if (statements.length !== 1) return null
  const only = statements[0]
  return only.type === "ReturnStatement" && only.argument ? only.argument : null
}

// `resolve(...)` or `join(...)` imported from the path module, or `path.resolve(...)`
// where `path` is the path module. A same-named function from another module is not trusted.
function isPathCall (call: ESTree.CallExpression, sourceCode: SourceCodeLike): boolean {
  const callee = call.callee
  if (callee.type === "Identifier") return isImportedFromPath(callee, PATH_FUNCTIONS, sourceCode)
  return callee.type === "MemberExpression" && !callee.computed
    && callee.property.type === "Identifier" && PATH_FUNCTIONS.has(callee.property.name)
    && isPathModule(callee.object, sourceCode)
}

// `path.sep`, or `sep` imported from the path module, or a literal separator
function isSeparator (expr: ESTree.Node, sourceCode: SourceCodeLike): boolean {
  if (expr.type === "Identifier") return isImportedFromPath(expr, PATH_SEPARATOR, sourceCode)
  if (expr.type === "MemberExpression" && !expr.computed && expr.property.type === "Identifier") {
    return expr.property.name === "sep" && isPathModule(expr.object, sourceCode)
  }
  return expr.type === "Literal" && (expr.value === "/" || expr.value === "\\")
}

// `!p.startsWith(R + sep)` where R is the root the path was resolved against
function isStartsWithGuard (test: ESTree.Expression, pName: string, rName: string, sourceCode: SourceCodeLike): boolean {
  if (test.type !== "UnaryExpression" || test.operator !== "!") return false
  const call = test.argument
  if (call.type !== "CallExpression" || call.arguments.length !== 1) return false
  const callee = call.callee
  if (
    callee.type !== "MemberExpression" || callee.computed
    || callee.object.type !== "Identifier" || callee.object.name !== pName
    || callee.property.type !== "Identifier" || callee.property.name !== "startsWith"
  ) {
    return false
  }
  const prefix = call.arguments[0]
  if (prefix.type !== "BinaryExpression" || prefix.operator !== "+") return false
  if (prefix.left.type !== "Identifier" || prefix.left.name !== rName) return false
  return isSeparator(prefix.right, sourceCode)
}

// True if every path through the statement throws: the first statement that can leave the
// block early (return, break, continue) must not come before a top-level throw.
function alwaysThrows (statement: ESTree.Statement): boolean {
  if (statement.type === "ThrowStatement") return true
  if (statement.type !== "BlockStatement") return false
  for (const s of statement.body) {
    if (s.type === "ThrowStatement") return true
    if (mayExit(s)) return false
  }
  return false
}

function containsReturn (node: ESTree.Node): boolean {
  if (node.type === "ReturnStatement") return true
  if (FUNCTION_TYPES.has(node.type)) return false
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue
    const items: unknown[] = Array.isArray(value) ? value : [value]
    for (const item of items) {
      if (item && typeof (item as ESTree.Node).type === "string" && containsReturn(item as ESTree.Node)) return true
    }
  }
  return false
}

function mayExit (node: ESTree.Node): boolean {
  if (node.type === "ReturnStatement" || node.type === "BreakStatement" || node.type === "ContinueStatement") {
    return true
  }
  if (FUNCTION_TYPES.has(node.type)) return false
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue
    const items: unknown[] = Array.isArray(value) ? value : [value]
    for (const item of items) {
      if (item && typeof (item as ESTree.Node).type === "string" && mayExit(item as ESTree.Node)) return true
    }
  }
  return false
}

function declaresConst (statement: ESTree.Statement, name: string): boolean {
  return constInitOf(statement, name) !== undefined
}

// The initializer of `const name = ...` as a direct statement, or undefined
function constInitOf (statement: ESTree.Statement, name: string): ESTree.Expression | null | undefined {
  if (statement.type !== "VariableDeclaration" || statement.kind !== "const") return undefined
  for (const declarator of statement.declarations) {
    if (declarator.id.type === "Identifier" && declarator.id.name === name) return declarator.init
  }
  return undefined
}

function localFunction (id: ESTree.Identifier, sourceCode: SourceCodeLike): LocalFunction | null {
  const variable = resolveVariable(id, sourceCode)
  if (!variable || variable.defs.length !== 1) return null
  // A function binding that is assigned again after its declaration may hold another function
  if (isWrittenAfterInit(variable)) return null
  const def = variable.defs[0]
  if (def.type === "FunctionName" && def.node.type === "FunctionDeclaration") return def.node
  if (def.type === "Variable") {
    const init = constantInitializer(id, sourceCode)
    if (init && (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression")) return init
  }
  return null
}

// The initializer of a `const` declared exactly once, or null
function constantInitializer (id: ESTree.Identifier, sourceCode: SourceCodeLike): ESTree.Expression | null {
  const variable = resolveVariable(id, sourceCode)
  if (!variable || variable.defs.length !== 1) return null
  const def = variable.defs[0]
  const declaration = def.parent
  if (def.type !== "Variable" || !declaration || declaration.type !== "VariableDeclaration" || declaration.kind !== "const") {
    return null
  }
  const declarator = def.node
  if (declarator.type !== "VariableDeclarator" || declarator.id.type !== "Identifier" || !declarator.init) return null
  return declarator.init
}

function singleDefinition (id: ESTree.Identifier, sourceCode: SourceCodeLike): DefinitionLike | null {
  const variable = resolveVariable(id, sourceCode)
  if (!variable || variable.defs.length !== 1) return null
  return variable.defs[0] as unknown as DefinitionLike
}

// A named import `{ name }` from the path module, with `name` in `names`
function isImportedFromPath (id: ESTree.Identifier, names: Set<string>, sourceCode: SourceCodeLike): boolean {
  const def = singleDefinition(id, sourceCode)
  if (!def || def.type !== "ImportBinding" || def.node.type !== "ImportSpecifier") return false
  const declaration = def.parent
  return declaration?.type === "ImportDeclaration"
    && PATH_MODULES.has(String(declaration.source.value))
    && def.node.imported.type === "Identifier"
    && names.has(def.node.imported.name)
}

// The path module itself: a default or namespace import, or `const x = require("path")`
function isPathModule (expr: ESTree.Node, sourceCode: SourceCodeLike): boolean {
  if (expr.type !== "Identifier") return false
  const def = singleDefinition(expr, sourceCode)
  if (!def) return false
  if (def.type === "ImportBinding") {
    const declaration = def.parent
    return (def.node.type === "ImportDefaultSpecifier" || def.node.type === "ImportNamespaceSpecifier")
      && declaration?.type === "ImportDeclaration"
      && PATH_MODULES.has(String(declaration.source.value))
  }
  const init = constantInitializer(expr, sourceCode)
  if (!init || init.type !== "CallExpression") return false
  const callee = init.callee
  if (callee.type !== "Identifier" || callee.name !== "require" || resolveVariable(callee, sourceCode) !== null) {
    return false
  }
  const [source] = init.arguments
  return init.arguments.length === 1 && source.type === "Literal" && PATH_MODULES.has(String(source.value))
}

function isParameterOf (def: Scope.Definition, fn: LocalFunction): boolean {
  return def.type === "Parameter" && def.node === fn
}

function isWrittenAfterInit (variable: Scope.Variable): boolean {
  return variable.references.some(ref => ref.isWrite() && !ref.init)
}

function resolveVariable (id: ESTree.Identifier, sourceCode: SourceCodeLike): Scope.Variable | null {
  for (let scope: Scope.Scope | null = sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name)
    if (variable) return variable
  }
  return null
}
