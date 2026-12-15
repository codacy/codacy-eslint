import { strictEqual } from "assert"
import { Linter } from "eslint"

import { withContainedPathGuard } from "../../patches/containedPathGuard"

// eslint-plugin-security is a CommonJS package with no type declarations for its rules
// eslint-disable-next-line @typescript-eslint/no-var-requires
const upstream = require("eslint-plugin-security").rules["detect-non-literal-fs-filename"]

const countReports = (code: string): number => {
  const linter = new Linter()
  linter.defineRule("guarded-fs-filename", withContainedPathGuard(upstream))
  const messages = linter.verify(code, {
    "parserOptions": { "ecmaVersion": 2022, "sourceType": "module" },
    "rules": { "guarded-fs-filename": "error" }
  })
  const fatal = messages.find(m => m.fatal)
  if (fatal) throw new Error(`fixture does not parse: ${fatal.message}`)
  return messages.length
}

const header = `
import { readFileSync } from "node:fs"
import { resolve, sep } from "node:path"
const base = "/repo"
`

describe("withContainedPathGuard (detect-non-literal-fs-filename)", () => {
  it("does not report a read of a path returned by a containment-checked helper", () => {
    strictEqual(countReports(header + `
      function underRoot(file) {
        const path = resolve(base, file)
        if (!path.startsWith(base + sep)) throw new Error("outside")
        return path
      }
      const rulesPath = underRoot("rules.ts")
      const checks = readFileSync(rulesPath, "utf8").split("\\n")
    `), 0)
  })

  it("does not report a call to a containment-checked helper with a non-literal argument", () => {
    strictEqual(countReports(header + `
      function underRoot(file) {
        const path = resolve(base, file)
        if (!path.startsWith(base + sep)) { throw new Error("outside") }
        return path
      }
      export function load(file) {
        const path = underRoot(file)
        return readFileSync(path, "utf8")
      }
    `), 0)
  })

  it("does not report a read of a helper result over a closed set of two internal names", () => {
    strictEqual(countReports(header + `
      const ROOT = resolve(base, "config")
      function fixed(name) {
        return resolve(ROOT, name)
      }
      export function load(flag) {
        const name = flag ? "a.ts" : "b.ts"
        return readFileSync(fixed(name), "utf8")
      }
    `), 0)
  })

  it("does not report a read of a helper result for a single literal argument", () => {
    strictEqual(countReports((header + `
      const ROOT = resolve(base, "config")
      function fixed(name) {
        return join(ROOT, name)
      }
      const text = readFileSync(fixed("rules.ts"), "utf8")
    `).replace("import { resolve, sep }", "import { resolve, join, sep }")), 0)
  })

  it("still reports a read through a helper without a containment check and with a non-closed argument", () => {
    strictEqual(countReports(header + `
      function unsafe(file) {
        return resolve(base, file)
      }
      export function load(file) {
        return readFileSync(unsafe(file), "utf8")
      }
    `), 1)
  })

  it("still reports a read of an unconstrained filename parameter", () => {
    strictEqual(countReports(header + `
      export function load(file) {
        return readFileSync(file, "utf8")
      }
    `), 1)
  })

  it("still reports a helper whose check does not guard the path it returns", () => {
    strictEqual(countReports(header + `
      function underRoot(file) {
        const path = resolve(base, file)
        const other = resolve(file)
        if (!other.startsWith(base + sep)) throw new Error("outside")
        return path
      }
      export function load(file) {
        return readFileSync(underRoot(file), "utf8")
      }
    `), 1)
  })

  it("still reports a containment check on a different root than the one resolved", () => {
    strictEqual(countReports(header + `
      const other = "/elsewhere"
      function underRoot(file) {
        const path = resolve(base, file)
        if (!path.startsWith(other + sep)) throw new Error("outside")
        return path
      }
      export function load(file) {
        return readFileSync(underRoot(file), "utf8")
      }
    `), 1)
  })

  it("still reports a containment check that does not throw", () => {
    strictEqual(countReports(header + `
      function underRoot(file) {
        const path = resolve(base, file)
        if (!path.startsWith(base + sep)) console.log("outside")
        return path
      }
      export function load(file) {
        return readFileSync(underRoot(file), "utf8")
      }
    `), 1)
  })

  it("still reports a containment-checked helper that is reassigned to an unsafe function", () => {
    strictEqual(countReports(header + `
      function underRoot(file) {
        const path = resolve(base, file)
        if (!path.startsWith(base + sep)) throw new Error("outside")
        return path
      }
      underRoot = (file) => file
      export function load(file) {
        return readFileSync(underRoot(file), "utf8")
      }
    `), 1)
  })

  it("still reports a helper with a fixed root when a call-site argument is not closed", () => {
    strictEqual(countReports(header + `
      const ROOT = resolve(base, "config")
      function fixed(name) {
        return resolve(ROOT, name)
      }
      export function load(file) {
        return readFileSync(fixed(file), "utf8")
      }
    `), 1)
  })

  it("still reports when resolve and sep come from a module other than path", () => {
    strictEqual(countReports(`
      import { readFileSync } from "node:fs"
      import { resolve, sep } from "./custom-path"
      const base = "/repo"
      function underRoot(file) {
        const path = resolve(base, file)
        if (!path.startsWith(base + sep)) throw new Error("outside")
        return path
      }
      export function load(file) {
        return readFileSync(underRoot(file), "utf8")
      }
    `), 1)
  })

  it("still reports a containment check that can return before it throws", () => {
    strictEqual(countReports(header + `
      function underRoot(file, flag) {
        const path = resolve(base, file)
        if (!path.startsWith(base + sep)) {
          if (flag) return path
          throw new Error("outside")
        }
        return path
      }
      export function load(file, flag) {
        return readFileSync(underRoot(file, flag), "utf8")
      }
    `), 1)
  })

  it("does not report a fixed-root helper whose omitted parameter has a closed default", () => {
    strictEqual(countReports(header + `
      const ROOT = resolve(base, "config")
      function fixed(name = "rules.ts") {
        return resolve(ROOT, name)
      }
      export function load() {
        return readFileSync(fixed(), "utf8")
      }
    `), 0)
  })

  it("still reports a fixed-root helper whose omitted parameter comes from the environment", () => {
    strictEqual(countReports(header + `
      const ROOT = resolve(base, "config")
      function fixed(name = process.argv[2]) {
        return resolve(ROOT, name)
      }
      export function load() {
        return readFileSync(fixed(), "utf8")
      }
    `), 1)
  })

  it("still reports a fixed-root helper whose root is reassigned", () => {
    strictEqual(countReports(header + `
      let ROOT = resolve(base, "config")
      ROOT = resolve(process.argv[2], "x")
      function fixed(name) {
        return resolve(ROOT, name)
      }
      export function load(file) {
        return readFileSync(fixed("rules.ts"), "utf8")
      }
    `), 1)
  })

  it("still reports a fixed-root helper whose root comes from the environment", () => {
    strictEqual(countReports(header + `
      const ROOT = process.argv[2]
      function fixed(name) {
        return resolve(ROOT, name)
      }
      export function load() {
        return readFileSync(fixed("rules.ts"), "utf8")
      }
    `), 1)
  })

  it("still reports a helper with a return that bypasses the containment check", () => {
    strictEqual(countReports(header + `
      function underRoot(file, flag) {
        if (flag) return resolve(base, file)
        const path = resolve(base, file)
        if (!path.startsWith(base + sep)) throw new Error("outside")
        return path
      }
      export function load(file, flag) {
        return readFileSync(underRoot(file, flag), "utf8")
      }
    `), 1)
  })
})
