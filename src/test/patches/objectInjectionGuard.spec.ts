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

const lookup = "const lookup = { a: 1 };\n"

describe("withOwnPropertyGuard (detect-object-injection)", () => {
  it("does not report a read guarded by typeof + Object.hasOwn in a ternary", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        return typeof key === "string" && Object.hasOwn(lookup, key) ? lookup[key] : undefined
      }`), 0)
  })

  it("still reports a read guarded by Object.hasOwn alone, since the key may be an object", () => {
    strictEqual(countReports(lookup + `
      const labelOf = (field) => (Object.hasOwn(lookup, field) ? lookup[field] : undefined)
      `), 1)
  })

  it("does not report a read guarded by typeof and Object.hasOwn when the key is a string", () => {
    strictEqual(countReports(lookup + `
      const labelOf = (field) => (typeof field === "string" && Object.hasOwn(lookup, field) ? lookup[field] : undefined)
      `), 0)
  })

  it("still reports a read in a loop whose key is written later in the loop", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          while (true) {
            const v = lookup[key]
            key = "__proto__"
          }
        }
      }`), 1)
  })

  it("does not report a read in a loop whose key is never written", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          for (const item of [1, 2]) {
            const v = lookup[key]
          }
        }
      }`), 0)
  })

  it("does not report a read guarded in an if block", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          return lookup[key]
        }
      }`), 0)
  })

  it("does not report a read on the right of a guarded &&", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        return typeof key === "string" && Object.hasOwn(lookup, key) && lookup[key]
      }`), 0)
  })

  it("does not report a read whose lookup is a member chain guarded on the same chain", () => {
    strictEqual(countReports(`
      function fieldOf(group, field) {
        return group && typeof field === "string" && Object.hasOwn(group.fields, field) ? group.fields[field] : undefined
      }`), 0)
  })

  it("still reports a member-chain read guarded on a different member chain", () => {
    strictEqual(countReports(`
      function fieldOf(group, other, field) {
        return group && typeof field === "string" && Object.hasOwn(other.fields, field) ? group.fields[field] : undefined
      }`), 1)
  })

  it("still reports a member-chain read after the chain root is reassigned", () => {
    strictEqual(countReports(`
      function fieldOf(group, field) {
        if (Object.hasOwn(group.fields, field)) {
          group = other
          return group.fields[field]
        }
      }`), 1)
  })

  it("still reports when Object is a local binding, not the global", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        const Object = { hasOwn: () => true }
        return Object.hasOwn(lookup, key) ? lookup[key] : undefined
      }`), 1)
  })

  it("still reports an unguarded lookup", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        return lookup[key]
      }`), 1)
  })

  it("still reports when the hasOwn check is on a different object", () => {
    strictEqual(countReports(lookup + `
      function f(key, other) {
        return typeof key === "string" && Object.hasOwn(other, key) ? lookup[key] : undefined
      }`), 1)
  })

  it("still reports when the read uses a different key", () => {
    strictEqual(countReports(lookup + `
      function f(key, k2) {
        return typeof key === "string" && Object.hasOwn(lookup, key) ? lookup[k2] : undefined
      }`), 1)
  })

  it("still reports when the guard is absent", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        return typeof key === "string" ? lookup[key] : undefined
      }`), 1)
  })

  it("still reports a read after the key is reassigned inside the guarded branch", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          key = "zzz"
          return lookup[key]
        }
      }`), 1)
  })

  it("still reports a read after the lookup is reassigned inside the guarded branch", () => {
    strictEqual(countReports(lookup + `
      let other = { b: 2 }
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          lookup = other
          return lookup[key]
        }
      }`), 1)
  })

  it("keeps the guard when the key is written only after the read", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          const v = lookup[key]
          key = "zzz"
          return v
        }
      }`), 0)
  })

  it("still reports when a function inside the guarded branch writes the key", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          const change = () => { key = "zzz" }
          change()
          return lookup[key]
        }
      }`), 1)
  })

  it("still reports a read inside a nested function within the guarded branch", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          return () => lookup[key]
        }
      }`), 1)
  })

  it("still reports a read whose key is a shadowing variable, not the guarded one", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          return ((key) => lookup[key])("zzz")
        }
      }`), 1)
  })

  it("still reports a read outside the guarded branch", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          return 1
        }
        return lookup[key]
      }`), 1)
  })

  it("still reports a guarded assignment to the same table and key", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          lookup[key] = true
        }
      }`), 1)
  })

  it("still reports a read after delete on the same table, and the delete itself", () => {
    strictEqual(countReports(lookup + `
      function f(key) {
        if (typeof key === "string" && Object.hasOwn(lookup, key)) {
          delete lookup[key]
          return lookup[key]
        }
      }`), 2)
  })
})
