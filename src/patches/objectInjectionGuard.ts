import { Rule, Scope } from "eslint"
import * as ESTree from "estree"

// Wraps eslint-plugin-security's `detect-object-injection` rule and drops a report
// for `lookup[key]` when the read is dominated by an own-property guard on the same
// lookup and key, e.g.
//
//   typeof key === "string" && Object.hasOwn(lookup, key) ? lookup[key] : undefined
//   if (Object.hasOwn(group.fields, field)) { return group.fields[field] }
//
// `Object.hasOwn(lookup, key)` is true only for own properties, so the read cannot reach
// inherited members such as `__proto__` or `constructor`. The key must also be proven a
// primitive by `typeof`, because an object key can convert to different names on each call.
//
// The guard is recognised only when:
//   - it is the test of an enclosing `?:`, `if`, or the left side of `&&` that the read
//     sits in (the read must be in the guarded branch, and not inside a nested function);
//   - it contains `typeof key` equal to "string", "number" or "symbol", and
//     `Object.hasOwn(lookup, key)` where `Object` is the global and `lookup`
//     is an identifier or a non-computed member chain (`a`, `a.b`, `a.b.c`);
//   - `lookup` and `key` resolve to the same variables at the guard and at the read;
//   - no variable rooted at `lookup` or `key` is written between the guard and the read,
//     and no function inside the guarded construct writes them.
// Known limits:
//   - a function called (not defined) inside the guarded construct that mutates the lookup
//     is not seen;
//   - a member-chain lookup (`group.fields[key]`) is evaluated twice, once by the guard and
//     once by the read. A getter that returns a different object each time is not detected.
// Anything else is reported exactly as the upstream rule reports it.

const LOOP_TYPES = new Set([
  "WhileStatement",
  "DoWhileStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement"
])

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression"
])

export function withOwnPropertyGuard (rule: Rule.RuleModule): Rule.RuleModule {
  return {
    "meta": rule.meta,
    create (context) {
      const sourceCode = context.getSourceCode()
      const guardedContext = Object.create(context, {
        "report": {
          "value": (descriptor: Rule.ReportDescriptor) => {
            const node = (descriptor as { "node"?: ESTree.Node }).node
            if (!node || !isOwnPropertyGuardedRead(node, sourceCode)) {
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

type SourceCodeLike = { "getScope": (node: ESTree.Node) => Scope.Scope }

function isOwnPropertyGuardedRead (node: ESTree.Node, sourceCode: SourceCodeLike): boolean {
  if (
    node.type !== "MemberExpression"
    || !node.computed
    || node.property.type !== "Identifier"
    || isWriteTarget(node)
  ) {
    return false
  }

  const lookup = node.object
  const key = node.property
  const tableRoot = chainRoot(lookup)
  const tableVar = tableRoot ? resolveVariable(tableRoot, sourceCode) : null
  const keyVar = resolveVariable(key, sourceCode)
  if (!tableVar || !keyVar) return false

  const guardsRead = (test: ESTree.Expression) => {
    const conjuncts = flattenAnd(test)
    return conjuncts.some(c => isHasOwnCheck(c, lookup, key, sourceCode))
      && conjuncts.some(c => isPrimitiveKeyCheck(c, key, sourceCode))
  }

  let child: ESTree.Node = node
  let parent = parentOf(node)
  while (parent && !FUNCTION_TYPES.has(parent.type)) {
    const guarded
      = parent.type === "ConditionalExpression" && parent.consequent === child && guardsRead(parent.test)
      || parent.type === "IfStatement" && parent.consequent === child && guardsRead(parent.test)
      || parent.type === "LogicalExpression" && parent.operator === "&&" && parent.right === child && guardsRead(parent.left)
    if (guarded) {
      return !writesKeyOrTableBefore(parent, node, [keyVar, tableVar], sourceCode)
    }
    child = parent
    parent = parentOf(parent)
  }
  return false
}

type WithParent = ESTree.Node & { "parent"?: ESTree.Node }

function parentOf (node: ESTree.Node): ESTree.Node | undefined {
  return (node as WithParent).parent
}

function resolveVariable (id: ESTree.Node, sourceCode: SourceCodeLike): Scope.Variable | null {
  for (let scope: Scope.Scope | null = sourceCode.getScope(id); scope; scope = scope.upper) {
    const name = id.type === "Identifier" ? id.name : undefined
    const variable = name === undefined ? undefined : scope.set.get(name)
    if (variable) return variable
  }
  return null
}

// `a`, `a.b`, `a.b.c` (non-computed): the identifier at the root of the chain
function chainRoot (expr: ESTree.Node): ESTree.Identifier | null {
  if (expr.type === "Identifier") return expr
  if (expr.type === "MemberExpression" && !expr.computed && expr.property.type === "Identifier") {
    return chainRoot(expr.object)
  }
  return null
}

// The identifier at the root of any member expression (computed or not): a write to
// `root.x` or `root[k]` may change what `root.x` refers to, so it counts as a write to `root`.
function memberRoot (expr: ESTree.Node): ESTree.Identifier | null {
  if (expr.type === "Identifier") return expr
  if (expr.type === "MemberExpression") return memberRoot(expr.object)
  return null
}

// Two identifiers or non-computed member chains that denote the same storage
function sameChain (a: ESTree.Node, b: ESTree.Node, sourceCode: SourceCodeLike): boolean {
  if (a.type === "Identifier" && b.type === "Identifier") {
    const variable = resolveVariable(a, sourceCode)
    return variable !== null && variable === resolveVariable(b, sourceCode)
  }
  if (
    a.type === "MemberExpression" && b.type === "MemberExpression"
    && !a.computed && !b.computed
    && a.property.type === "Identifier" && b.property.type === "Identifier"
  ) {
    return a.property.name === b.property.name && sameChain(a.object, b.object, sourceCode)
  }
  return false
}

function flattenAnd (expr: ESTree.Expression): ESTree.Expression[] {
  if (expr.type === "LogicalExpression" && expr.operator === "&&") {
    return [...flattenAnd(expr.left), ...flattenAnd(expr.right)]
  }
  return [expr]
}

// `typeof key` equal to "string", "number" or "symbol" (either operand order). A primitive
// key converts to a property name without side effects, so the `hasOwn` check and the read
// see the same name. An object key could convert differently on each call.
const PRIMITIVE_TYPEOF = new Set(["string", "number", "symbol"])

function isPrimitiveKeyCheck (expr: ESTree.Node, key: ESTree.Identifier, sourceCode: SourceCodeLike): boolean {
  if (expr.type !== "BinaryExpression" || expr.operator !== "===") return false
  const isTypeofKey = (e: ESTree.Node) =>
    e.type === "UnaryExpression" && e.operator === "typeof"
    && e.argument.type === "Identifier" && sameChain(e.argument, key, sourceCode)
  const isPrimitiveName = (e: ESTree.Node) =>
    e.type === "Literal" && typeof e.value === "string" && PRIMITIVE_TYPEOF.has(e.value)
  return isTypeofKey(expr.left) && isPrimitiveName(expr.right)
    || isPrimitiveName(expr.left) && isTypeofKey(expr.right)
}

// `Object.hasOwn(lookup, key)`, with `Object` not shadowed by a local declaration.
// The key argument is checked against the read's key by the caller's variable comparison.
function isHasOwnCheck (
  expr: ESTree.Expression,
  lookup: ESTree.Node,
  key: ESTree.Identifier,
  sourceCode: SourceCodeLike
): boolean {
  if (expr.type !== "CallExpression" || expr.arguments.length !== 2) return false
  const callee = expr.callee
  if (
    callee.type !== "MemberExpression" || callee.computed
    || callee.object.type !== "Identifier" || callee.object.name !== "Object"
    || callee.property.type !== "Identifier" || callee.property.name !== "hasOwn"
  ) {
    return false
  }
  const objectVar = resolveVariable(callee.object, sourceCode)
  if (objectVar && objectVar.defs.length > 0) return false

  const [tableArg, keyArg] = expr.arguments
  return tableArg.type !== "SpreadElement" && keyArg.type !== "SpreadElement"
    && sameChain(tableArg, lookup, sourceCode)
    && sameChain(keyArg, key, sourceCode)
}

// True if, inside `construct` and before the read ends, or inside any function in it,
// one of `variables` is written. Writes after the read in the same straight-line code
// cannot affect the read, so they are allowed.
function writesKeyOrTableBefore (
  construct: ESTree.Node,
  read: ESTree.Node,
  variables: Scope.Variable[],
  sourceCode: SourceCodeLike
): boolean {
  // A loop between the read and the guard can run the read again after a later write in
  // the same loop, so every write inside such a loop counts as before the read.
  const loops: ESTree.Node[] = []
  for (let n: ESTree.Node | undefined = parentOf(read); n && n !== construct; n = parentOf(n)) {
    if (LOOP_TYPES.has(n.type)) loops.push(n)
  }
  for (const loop of loops) {
    for (const [n] of walk(loop, false)) {
      const writesVariable = writeTargets(n).some(id => {
        const variable = resolveVariable(id, sourceCode)
        return variable !== null && variables.includes(variable)
      })
      if (writesVariable) return true
    }
  }

  for (const [n, inFunction] of walk(construct, false)) {
    for (const id of writeTargets(n)) {
      const variable = resolveVariable(id, sourceCode)
      if (!variable || !variables.includes(variable)) continue
      if (inFunction || id.range![0] < read.range![1]) return true
    }
  }
  return false
}

function* walk (node: ESTree.Node, inFunction: boolean): Generator<[ESTree.Node, boolean]> {
  yield [node, inFunction]
  const nested = inFunction || FUNCTION_TYPES.has(node.type)
  for (const [k, v] of Object.entries(node)) {
    if (k === "parent") continue
    const items: unknown[] = Array.isArray(v) ? v : [v]
    for (const item of items) {
      if (item && typeof (item as ESTree.Node).type === "string") {
        yield* walk(item as ESTree.Node, nested)
      }
    }
  }
}

// The exemption covers reads only. An assignment, update, delete or destructuring target
// is reported as before, since it can change an own property the guard does not protect.
function isWriteTarget (node: ESTree.Node): boolean {
  const parent = parentOf(node)
  if (!parent) return false
  switch (parent.type) {
    case "AssignmentExpression":
    case "AssignmentPattern":
    case "ForInStatement":
    case "ForOfStatement":
      return parent.left === node
    case "UpdateExpression":
    case "ArrayPattern":
    case "RestElement":
      return true
    case "UnaryExpression":
      return parent.operator === "delete"
    case "Property": {
      const grandparent = parentOf(parent)
      return parent.value === node && grandparent?.type === "ObjectPattern"
    }
    default:
      return false
  }
}

function writeTargets (node: ESTree.Node): ESTree.Identifier[] {
  switch (node.type) {
    case "AssignmentExpression":
      return patternIdentifiers(node.left)
    case "UpdateExpression":
      return patternIdentifiers(node.argument)
    // `delete lookup[key]` can expose an inherited property of the same name to a later read
    case "UnaryExpression":
      return node.operator === "delete" ? patternIdentifiers(node.argument) : []
    case "VariableDeclarator":
      return patternIdentifiers(node.id)
    case "ForInStatement":
    case "ForOfStatement":
      return node.left.type === "VariableDeclaration" ? [] : patternIdentifiers(node.left)
    default:
      return []
  }
}

function patternIdentifiers (pattern: ESTree.Node): ESTree.Identifier[] {
  switch (pattern.type) {
    case "Identifier":
      return [pattern]
    case "MemberExpression": {
      const root = memberRoot(pattern)
      return root ? [root] : []
    }
    case "ObjectPattern":
      return pattern.properties.flatMap(p =>
        p.type === "RestElement" ? patternIdentifiers(p.argument) : patternIdentifiers(p.value)
      )
    case "ArrayPattern":
      return pattern.elements.flatMap(e => e ? patternIdentifiers(e) : [])
    case "AssignmentPattern":
      return patternIdentifiers(pattern.left)
    case "RestElement":
      return patternIdentifiers(pattern.argument)
    default:
      return []
  }
}
