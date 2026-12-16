import { Rule } from "eslint"

// Wraps @typescript-eslint/no-explicit-any. An explicit `any` is exempt when it is a
// direct type argument of the reference in the `extends` clause of a conditional type,
// and that same reference also contains an `infer` type argument:
//
//   type In<T> = T extends Operation<infer In, any, any> ? In : never
//
// Such an `any` is a wildcard used only to match the shape. It does not escape the match
// and does not appear in executable code. Every other explicit `any` is reported as before,
// including `any` in runtime-facing interfaces, values, and function parameters.
//
// The typescript-estree nodes are not in the ESTree type declarations, so they are read
// through a loose structural type.

type TsNode = {
  readonly type: string
  readonly parent?: TsNode
  readonly [key: string]: unknown
}

export function withInferWildcardAnyExemption (rule: Rule.RuleModule): Rule.RuleModule {
  return {
    "meta": rule.meta,
    create (context) {
      const guardedContext = Object.create(context, {
        "report": {
          "value": (descriptor: Rule.ReportDescriptor) => {
            const node = (descriptor as { "node"?: unknown }).node as TsNode | undefined
            if (!node || !isInferWildcard(node)) {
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

function isInferWildcard (node: TsNode): boolean {
  if (node.type !== "TSAnyKeyword") return false

  const argumentList = node.parent
  if (!argumentList || argumentList.type !== "TSTypeParameterInstantiation") return false
  const params = argumentList.params as TsNode[] | undefined
  if (!params || !params.includes(node)) return false

  const reference = argumentList.parent
  if (!reference || reference.type !== "TSTypeReference") return false

  const conditional = reference.parent
  if (!conditional || conditional.type !== "TSConditionalType" || conditional.extendsType !== reference) {
    return false
  }

  return params.some(param => param.type === "TSInferType")
}
