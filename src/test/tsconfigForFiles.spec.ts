import { deepEqual, equal } from "assert"
import { ESLint } from "eslint"
import fs from "fs"
import path from "path"
import ts from "typescript"

import { createTsconfigForFiles, withProject } from "../tsconfigForFiles"
import { createProject } from "./createProject"

const baseTsconfig = JSON.stringify({
  "compilerOptions": { "strictNullChecks": true },
  "include": ["**/*"],
  "exclude": ["**/node_modules/**/*"]
})

function resolvedFiles (tsconfigPath: string): string[] {
  const parsed = ts.getParsedCommandLineOfConfigFile(tsconfigPath, {}, {
    ...ts.sys,
    "onUnRecoverableConfigFileDiagnostic": () => undefined
  })
  return parsed.fileNames.sort()
}

function generatedFiles (tsconfigPath: string): string[] {
  // nosemgrep
  return JSON.parse(fs.readFileSync(tsconfigPath, "utf8")).files.sort()
}

describe("createTsconfigForFiles", () => {
  it("should resolve to the files to lint and the declaration files, keeping the base exclusions", () => {
    const dir = createProject({
      "tsconfig.json": baseTsconfig,
      "src/a.ts": "export const a = 1\n",
      "src/b.js": "",
      "src/c.ts": "export const c = 1\n",
      "src/pages/[id].tsx": "export default 1\n",
      "src/types/global.d.ts": "declare const VERSION: string\n",
      "node_modules/lib/index.d.ts": "declare const LIB: string\n"
    })

    const tsconfigPath = createTsconfigForFiles(dir, ["src/a.ts", "src/b.js", "src/pages/[id].tsx"], path.join(dir, "tsconfig.json"))

    deepEqual(resolvedFiles(tsconfigPath), [
      path.join(dir, "src/a.ts"),
      path.join(dir, "src/pages/[id].tsx"),
      path.join(dir, "src/types/global.d.ts")
    ])
    equal(ts.getParsedCommandLineOfConfigFile(tsconfigPath, {}, {
      ...ts.sys,
      "onUnRecoverableConfigFileDiagnostic": () => undefined
    }).options.strictNullChecks, true)
  })

  it("should add the TypeScript files that declare globals", () => {
    const dir = createProject({
      "tsconfig.json": baseTsconfig,
      "a.ts": "export const a = 1\n",
      "router.ts": "declare module \"vue-router\" {\n  interface RouteMeta { title: string }\n}\nexport {}\n",
      "window.ts": "declare global {\n  interface Window { app: string }\n}\nexport {}\n",
      "globals.ts": "interface AppConfig { name: string }\n",
      "namespace.ts": "namespace App {\n  export const name = \"app\"\n}\n",
      "lazy.ts": "export const load = () => import(\"./a\")\n",
      "other.ts": "export const declared = \"declare module\"\n",
      "node_modules/lib/augment.ts": "declare global {}\n"
    })

    const tsconfigPath = createTsconfigForFiles(dir, ["a.ts"], path.join(dir, "tsconfig.json"))

    deepEqual(generatedFiles(tsconfigPath), [
      path.join(dir, "a.ts"),
      path.join(dir, "globals.ts"),
      path.join(dir, "namespace.ts"),
      path.join(dir, "router.ts"),
      path.join(dir, "window.ts")
    ])
  })

  it("should not create a tsconfig when files are globs", () => {
    const dir = createProject({
      "tsconfig.json": baseTsconfig,
      "a.ts": ""
    })

    equal(createTsconfigForFiles(dir, ["**/*.ts"], path.join(dir, "tsconfig.json")), undefined)
  })

  it("should not create a tsconfig when there are no TypeScript files", () => {
    const dir = createProject({
      "tsconfig.json": baseTsconfig,
      "a.js": ""
    })

    equal(createTsconfigForFiles(dir, ["a.js"], path.join(dir, "tsconfig.json")), undefined)
  })

  it("should not create a tsconfig when it cannot be written", () => {
    const dir = createProject({
      "tsconfig.json": baseTsconfig,
      "a.ts": "export const a = 1\n",
      "not-a-directory": ""
    })
    const tmpdir = process.env.TMPDIR
    process.env.TMPDIR = path.join(dir, "not-a-directory")

    try {
      equal(createTsconfigForFiles(dir, ["a.ts"], path.join(dir, "tsconfig.json")), undefined)
    } finally {
      if (tmpdir === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = tmpdir
    }
  })

  it("should give type-aware rules the types of files outside the list", async () => {
    const dir = createProject({
      "tsconfig.json": baseTsconfig,
      "a.ts": "import { load } from \"./b\"\nload()\n",
      "b.ts": "export async function load (): Promise<number> { return 1 }\n"
    })
    const tsconfigPath = createTsconfigForFiles(dir, ["a.ts"], path.join(dir, "tsconfig.json"))
    const options = withProject({
      "cwd": dir,
      "useEslintrc": false,
      "resolvePluginsRelativeTo": __dirname,
      "baseConfig": {
        "parser": require.resolve("@typescript-eslint/parser"),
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
