import { strictEqual } from "assert"
import { Linter } from "eslint"

import { withInferWildcardAnyExemption } from "../../patches/inferWildcardAny"

// @typescript-eslint/eslint-plugin is CommonJS with no declarations for its rules here
// eslint-disable-next-line @typescript-eslint/no-var-requires
const upstream = require("@typescript-eslint/eslint-plugin").rules["no-explicit-any"]
// eslint-disable-next-line @typescript-eslint/no-var-requires
const tsParser = require("@typescript-eslint/parser")

const countReports = (code: string): number => {
  const linter = new Linter()
  linter.defineParser("ts-parser", tsParser)
  linter.defineRule("guarded-no-explicit-any", withInferWildcardAnyExemption(upstream))
  const messages = linter.verify(code, {
    "parser": "ts-parser",
    "parserOptions": { "ecmaVersion": 2022, "sourceType": "module" },
    "rules": { "guarded-no-explicit-any": "error" }
  })
  const fatal = messages.find(m => m.fatal)
  if (fatal) throw new Error(`fixture does not parse: ${fatal.message}`)
  return messages.length
}

describe("withInferWildcardAnyExemption (no-explicit-any)", () => {
  it("does not report a wildcard any used only to match an inferred type argument", () => {
    strictEqual(countReports(`
      type CreateRecordInput = typeof forming.ops.createRecord extends ChangeDef<infer In, any, any> ? In : never;
    `), 0)
  })

  it("still reports an any in a runtime-facing function parameter", () => {
    strictEqual(countReports(`
      export function handle(value: any): void {}
    `), 1)
  })

  it("still reports an any in an interface property", () => {
    strictEqual(countReports(`
      interface Payload { body: any }
    `), 1)
  })

  it("still reports an any nested inside a type argument that is not a direct wildcard", () => {
    strictEqual(countReports(`
      type T<X> = X extends ChangeDef<infer In, Box<any>, any> ? In : never;
    `), 1)
  })

  it("still reports an any in a conditional with no infer in the matched reference", () => {
    strictEqual(countReports(`
      type T<X> = X extends ChangeDef<string, any, any> ? X : never;
    `), 2)
  })

  it("still reports an any in the true branch of a conditional type", () => {
    strictEqual(countReports(`
      type T<X> = X extends ChangeDef<infer In, any, any> ? (In | any) : never;
    `), 1)
  })
})
