import { Rule } from "eslint"

// Wraps the core `no-unused-vars` rule. Its JavaScript scope analysis reports the key
// binder of a TypeScript mapped type as unused, although the binder is used syntactically:
//
//   type Labels<K extends PropertyKey> = { readonly [Q in K]: string };
//
// Only that binder is exempt. Every other report, including a real unused variable or
// type parameter, is reported as before. In TypeScript files the typescript-eslint rule
// @typescript-eslint/no-unused-vars covers the rest.

type TsNode = {
  readonly type: string
  readonly name?: unknown
  readonly parent?: TsNode
}

export function withMappedTypeKeyExemption (rule: Rule.RuleModule): Rule.RuleModule {
  return {
    "meta": rule.meta,
    create (context) {
      const guardedContext = Object.create(context, {
        "report": {
          "value": (descriptor: Rule.ReportDescriptor) => {
            const node = (descriptor as { "node"?: unknown }).node as TsNode | undefined
            if (!node || !isMappedTypeKeyBinder(node)) {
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

function isMappedTypeKeyBinder (node: TsNode): boolean {
  const parameter = node.type === "TSTypeParameter"
    ? node
    : node.type === "Identifier" && node.parent?.type === "TSTypeParameter" && node.parent.name === node
      ? node.parent
      : undefined
  return parameter !== undefined && parameter.parent?.type === "TSMappedType"
}
