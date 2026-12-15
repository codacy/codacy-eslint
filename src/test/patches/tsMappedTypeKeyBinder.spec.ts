import { strictEqual } from "assert"
import { Linter } from "eslint"

import { withMappedTypeKeyExemption } from "../../patches/tsMappedTypeKeyBinder"

// eslint-disable-next-line @typescript-eslint/no-var-requires
const tsParser = require("@typescript-eslint/parser")

const countReports = (code: string): number => {
  const linter = new Linter()
  linter.defineParser("ts-parser", tsParser)
  linter.defineRule("guarded-no-unused-vars", withMappedTypeKeyExemption(linter.getRules().get("no-unused-vars")!))
  const messages = linter.verify(code, {
    "parser": "ts-parser",
    "parserOptions": { "ecmaVersion": 2022, "sourceType": "module" },
    "rules": { "guarded-no-unused-vars": "error" }
  })
  const fatal = messages.find(m => m.fatal)
  if (fatal) throw new Error(`fixture does not parse: ${fatal.message}`)
  return messages.length
}

describe("withMappedTypeKeyExemption (no-unused-vars)", () => {
  it("does not report a mapped-type key binder whose value type is uniform", () => {
    strictEqual(countReports(`
      type Labels<K extends PropertyKey> = { readonly [Q in K]: string };
      export type T = Labels<"a">;
    `), 0)
  })

  it("still reports an unused local variable", () => {
    strictEqual(countReports(`
      export function f(): void {
        const unused = 1;
      }
    `), 1)
  })

  it("still reports an unused type parameter of an ordinary type alias", () => {
    strictEqual(countReports(`
      type Box<T> = { value: string };
      export type U = Box<number>;
    `), 1)
  })
})
