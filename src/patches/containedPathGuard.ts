import { Rule, Scope } from "eslint"
import * as ESTree from "estree"

// Wraps eslint-plugin-security's `detect-non-literal-fs-filename` rule. The upstream rule
// looks only at the syntax of each filename argument, so it reports every fs call whose
// path comes from a local function. This wrapper drops a report when every flagged
// argument is one of these proven-safe shapes:
//
//   A. a local call whose helper checks containment before returning the path:
//        function underRoot(file) {
//          const path = resolve(base, file)
//          if (!path.startsWith(base + sep)) throw new Error("outside")
//          return path
//        }
//      Whatever the arguments are, the returned path is under `base`.
//
//   B. a local call whose helper resolves a fixed root against helper parameters only,
//      and whose call-site arguments are a closed set (string literals, conditionals of
//      them, or constants bound to them):
//        function repoFile(name) { return resolve(ROOT, name) }
//        repoFile("rules.ts")  /  repoFile(flag ? "a.ts" : "b.ts")
//
//   C. a `const` binding whose initializer is one of the above, or a literal.
//
// Anything else, including a local helper without the containment check and with a
// non-closed argument, is reported exactly as the upstream rule reports it.

const MAX_DEPTH = 5
const PATH_FUNCTIONS = new Set(["resolve", "join"])

type SourceCodeLike = { "getScope": (node: ESTree.Node) => Scope.Scope }
type LocalFunction = ESTree.FunctionDeclaration | ESTree.FunctionExpression | ESTree.ArrowFunctionExpression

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

function isSafeHelperCall (call: ESTree.CallExpression, sourceCode: SourceCodeLike, depth: number): boolean {
  if (call.callee.type !== "Identifier") return false
  const fn = localFunction(call.callee, sourceCode)
  if (!fn) return false
  if (hasContainmentCheck(fn, sourceCode)) return true
  return hasFixedRoot(fn, sourceCode)
    && call.arguments.every(arg => arg.type !== "SpreadElement" && isClosedValue(arg, sourceCode, depth + 1))
}

// Case A: `const p = resolve(R, ...)`, then `if (!p.startsWith(R + sep)) throw ...`, then `return p`
function hasContainmentCheck (fn: LocalFunction, sourceCode: SourceCodeLike): boolean {
  if (fn.body.type !== "BlockStatement") return false
  const statements = fn.body.body
  const last = statements.length - 1
  const ret = statements[last]
  if (!ret || ret.type !== "ReturnStatement" || !ret.argument || ret.argument.type !== "Identifier") return false
  const pName = ret.argument.name

  const declIndex = statements.findIndex(s => declaresConst(s, pName))
  if (declIndex < 0 || declIndex > last) return false
  const pInit = constInitOf(statements[declIndex], pName)
  if (!pInit || pInit.type !== "CallExpression" || !isPathCall(pInit)) return false
  const root = pInit.arguments[0]
  if (!root || root.type !== "Identifier") return false
  const rootVar = resolveVariable(root, sourceCode)
  if (!rootVar || isWrittenAfterInit(rootVar)) return false

  return statements.some((s, index) =>
    index > declIndex && index < last
    && s.type === "IfStatement"
    && isStartsWithGuard(s.test, pName, root.name)
    && throwsDirectly(s.consequent)
  )
}

// Case B: the helper returns `resolve(ROOT, ...)` with a non-parameter ROOT, and the
// remaining path parts are parameters or literals or constant literals
function hasFixedRoot (fn: LocalFunction, sourceCode: SourceCodeLike): boolean {
  const returned = returnedExpression(fn)
  if (!returned || returned.type !== "CallExpression" || !isPathCall(returned)) return false
  const [root, ...parts] = returned.arguments
  if (!root || root.type !== "Identifier") return false
  const rootVar = resolveVariable(root, sourceCode)
  if (!rootVar || rootVar.defs.length === 0 || rootVar.defs.some(d => isParameterOf(d, fn))) return false

  return parts.every(part => {
    if (part.type === "SpreadElement") return false
    if (part.type === "Literal") return true
    if (part.type !== "Identifier") return false
    const variable = resolveVariable(part, sourceCode)
    if (!variable) return false
    if (variable.defs.some(d => isParameterOf(d, fn))) return true
    return constantInitializer(part, sourceCode) !== null
  })
}

function returnedExpression (fn: LocalFunction): ESTree.Expression | null {
  if (fn.body.type !== "BlockStatement") return fn.body
  const statements = fn.body.body
  if (statements.length !== 1) return null
  const only = statements[0]
  return only.type === "ReturnStatement" && only.argument ? only.argument : null
}

function isPathCall (call: ESTree.CallExpression): boolean {
  const callee = call.callee
  if (callee.type === "Identifier") return PATH_FUNCTIONS.has(callee.name)
  return callee.type === "MemberExpression" && !callee.computed
    && callee.property.type === "Identifier" && PATH_FUNCTIONS.has(callee.property.name)
}

// `root.startsWith(R + sep)` where `sep` is `sep`, `path.sep`, or a literal separator
function isStartsWithGuard (test: ESTree.Expression, pName: string, rName: string): boolean {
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
  return isSeparator(prefix.right)
}

function isSeparator (expr: ESTree.Node): boolean {
  if (expr.type === "Identifier") return expr.name === "sep"
  if (expr.type === "MemberExpression" && !expr.computed && expr.property.type === "Identifier") {
    return expr.property.name === "sep"
  }
  return expr.type === "Literal" && (expr.value === "/" || expr.value === "\\")
}

function throwsDirectly (statement: ESTree.Statement): boolean {
  if (statement.type === "ThrowStatement") return true
  return statement.type === "BlockStatement" && statement.body.some(s => s.type === "ThrowStatement")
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
