import { strictEqual } from "assert"
import { Linter } from "eslint"

import { withOwnPropertyGuard } from "../../patches/objectInjectionGuard"

// eslint-plugin-security is a CommonJS package with no type declarations for its rules
// eslint-disable-next-line @typescript-eslint/no-var-requires
const upstream = require("eslint-plugin-security").rules["detect-object-injection"]

const countReports = (code: string): number => {
  const linter = new Linter()
  linter.defineRule("guarded-object-injection", withOwnPropertyGuard(upstream))
  const messages = linter.verify(code, {
    "parserOptions": { "ecmaVersion": 2022, "sourceType": "module" },
    "rules": { "guarded-object-injection": "error" }
  })
  const fatal = messages.find(m => m.fatal)
  if (fatal) throw new Error(`fixture does not parse: ${fatal.message}`)
  return messages.length
}

const table = "const table = { a: 1 };\n"

describe("withOwnPropertyGuard (detect-object-injection)", () => {
  it("does not report a read guarded by typeof + Object.hasOwn in a ternary", () => {
    strictEqual(countReports(table + `
      function f(key) {
        return typeof key === "string" && Object.hasOwn(table, key) ? table[key] : undefined
      }`), 0)
  })

  it("does not report a read guarded by Object.hasOwn alone", () => {
    strictEqual(countReports(table + `
      const spellingOf = (part) => (Object.hasOwn(table, part) ? table[part] : undefined)
      `), 0)
  })

  it("does not report a read guarded in an if block", () => {
    strictEqual(countReports(table + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(table, key)) {
          return table[key]
        }
      }`), 0)
  })

  it("does not report a read on the right of a guarded &&", () => {
    strictEqual(countReports(table + `
      function f(key) {
        return typeof key === "string" && Object.hasOwn(table, key) && table[key]
      }`), 0)
  })

  it("does not report a read whose table is a member chain guarded on the same chain", () => {
    strictEqual(countReports(`
      function partOf(meaning, part) {
        return meaning && Object.hasOwn(meaning.parts, part) ? meaning.parts[part] : undefined
      }`), 0)
  })

  it("still reports a member-chain read guarded on a different member chain", () => {
    strictEqual(countReports(`
      function partOf(meaning, other, part) {
        return meaning && Object.hasOwn(other.parts, part) ? meaning.parts[part] : undefined
      }`), 1)
  })

  it("still reports a member-chain read after the chain root is reassigned", () => {
    strictEqual(countReports(`
      function partOf(meaning, part) {
        if (Object.hasOwn(meaning.parts, part)) {
          meaning = other
          return meaning.parts[part]
        }
      }`), 1)
  })

  it("still reports when Object is a local binding, not the global", () => {
    strictEqual(countReports(table + `
      function f(key) {
        const Object = { hasOwn: () => true }
        return Object.hasOwn(table, key) ? table[key] : undefined
      }`), 1)
  })

  it("still reports an unguarded lookup", () => {
    strictEqual(countReports(table + `
      function f(key) {
        return table[key]
      }`), 1)
  })

  it("still reports when the hasOwn check is on a different object", () => {
    strictEqual(countReports(table + `
      function f(key, other) {
        return typeof key === "string" && Object.hasOwn(other, key) ? table[key] : undefined
      }`), 1)
  })

  it("still reports when the read uses a different key", () => {
    strictEqual(countReports(table + `
      function f(key, k2) {
        return typeof key === "string" && Object.hasOwn(table, key) ? table[k2] : undefined
      }`), 1)
  })

  it("still reports when the guard is absent", () => {
    strictEqual(countReports(table + `
      function f(key) {
        return typeof key === "string" ? table[key] : undefined
      }`), 1)
  })

  it("still reports a read after the key is reassigned inside the guarded branch", () => {
    strictEqual(countReports(table + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(table, key)) {
          key = "zzz"
          return table[key]
        }
      }`), 1)
  })

  it("still reports a read after the table is reassigned inside the guarded branch", () => {
    strictEqual(countReports(table + `
      let other = { b: 2 }
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(table, key)) {
          table = other
          return table[key]
        }
      }`), 1)
  })

  it("keeps the guard when the key is written only after the read", () => {
    strictEqual(countReports(table + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(table, key)) {
          const v = table[key]
          key = "zzz"
          return v
        }
      }`), 0)
  })

  it("still reports when a function inside the guarded branch writes the key", () => {
    strictEqual(countReports(table + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(table, key)) {
          const change = () => { key = "zzz" }
          change()
          return table[key]
        }
      }`), 1)
  })

  it("still reports a read inside a nested function within the guarded branch", () => {
    strictEqual(countReports(table + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(table, key)) {
          return () => table[key]
        }
      }`), 1)
  })

  it("still reports a read whose key is a shadowing variable, not the guarded one", () => {
    strictEqual(countReports(table + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(table, key)) {
          return ((key) => table[key])("zzz")
        }
      }`), 1)
  })

  it("still reports a read outside the guarded branch", () => {
    strictEqual(countReports(table + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(table, key)) {
          return 1
        }
        return table[key]
      }`), 1)
  })
})
