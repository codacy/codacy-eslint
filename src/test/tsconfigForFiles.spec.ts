import { deepEqual, equal } from "assert"
import { ESLint } from "eslint"
import fs from "fs"
import os from "os"
import path from "path"

import { createTsconfigForFiles, withProject } from "../tsconfigForFiles"

function createProject (files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codacy-eslint-"))
  for (const [name, content] of Object.entries(files)) {
    // nosemgrep
    fs.mkdirSync(path.dirname(path.join(dir, name)), { "recursive": true })
    // nosemgrep
    fs.writeFileSync(path.join(dir, name), content)
  }
  return dir
}

const baseTsconfig = {
  "compilerOptions": { "strictNullChecks": true },
  "include": ["/src/**/*"],
  "exclude": ["/src/**/node_modules/**/*"]
}

describe("createTsconfigForFiles", () => {
  it("should list only the TypeScript files to lint, plus the declaration files", () => {
    const dir = createProject({
      "base-tsconfig.json": JSON.stringify(baseTsconfig),
      "src/a.ts": "",
      "src/b.js": "",
      "src/pages/[id].tsx": ""
    })

    const tsconfigPath = createTsconfigForFiles(dir, ["src/a.ts", "src/b.js", "src/pages/[id].tsx"], path.join(dir, "base-tsconfig.json"))

    // nosemgrep
    deepEqual(JSON.parse(fs.readFileSync(tsconfigPath, "utf8")), {
      "compilerOptions": baseTsconfig.compilerOptions,
      "files": [path.join(dir, "src/a.ts"), path.join(dir, "src/pages/[id].tsx")],
      "include": [path.join(dir, "**/*.d.ts")],
      "exclude": baseTsconfig.exclude
    })
  })

  it("should add the TypeScript files that augment modules or the global scope", () => {
    const dir = createProject({
      "base-tsconfig.json": JSON.stringify(baseTsconfig),
      "a.ts": "",
      "router.ts": "declare module \"vue-router\" {\n  interface RouteMeta { title: string }\n}\nexport {}\n",
      "window.ts": "declare global {\n  interface Window { app: string }\n}\nexport {}\n",
      "node_modules/lib/augment.ts": "declare global {}\n",
      "other.ts": "export const declared = \"declare module\"\n"
    })

    const tsconfigPath = createTsconfigForFiles(dir, ["a.ts"], path.join(dir, "base-tsconfig.json"))

    // nosemgrep
    deepEqual(JSON.parse(fs.readFileSync(tsconfigPath, "utf8")).files.sort(), [
      path.join(dir, "a.ts"),
      path.join(dir, "router.ts"),
      path.join(dir, "window.ts")
    ])
  })

  it("should not create a tsconfig when files are globs", () => {
    const dir = createProject({
      "base-tsconfig.json": JSON.stringify(baseTsconfig),
      "a.ts": ""
    })

    equal(createTsconfigForFiles(dir, ["**/*.ts"], path.join(dir, "base-tsconfig.json")), undefined)
  })

  it("should not create a tsconfig when there are no TypeScript files", () => {
    const dir = createProject({
      "base-tsconfig.json": JSON.stringify(baseTsconfig),
      "a.js": ""
    })

    equal(createTsconfigForFiles(dir, ["a.js"], path.join(dir, "base-tsconfig.json")), undefined)
  })

  it("should give type-aware rules the types of files outside the list", async () => {
    const dir = createProject({
      "base-tsconfig.json": JSON.stringify(baseTsconfig),
      "a.ts": "import { load } from \"./b\"\nload()\n",
      "b.ts": "export async function load (): Promise<number> { return 1 }\n"
    })
    const tsconfigPath = createTsconfigForFiles(dir, ["a.ts"], path.join(dir, "base-tsconfig.json"))
    const options = withProject({
      "cwd": dir,
      "useEslintrc": false,
      "baseConfig": {
        "parser": "@typescript-eslint/parser",
        "plugins": ["@typescript-eslint"],
        "rules": { "@typescript-eslint/no-floating-promises": "error" },
        "overrides": [
          {
            "files": ["*.ts"],
            "parserOptions": { "project": "/tsconfig.json" }
          }
        ]
      }
    }, tsconfigPath)

    const [result] = await new ESLint(options).lintFiles(["a.ts"])

    deepEqual(result.messages.map((m) => [m.ruleId, m.line]), [["@typescript-eslint/no-floating-promises", 2]])
  })
})
