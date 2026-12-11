import { deepEqual, ok, rejects } from "assert"
import { FileError, Issue } from "codacy-seed"
import { ESLint } from "eslint"
import fs from "fs"
import os from "os"
import path from "path"

import { lintChunk, lintStubbingMissingPlugins } from "../engineImpl"

const crashingPlugin = {
  "rules": {
    "crash-on-bad-files": {
      "create": (context) => ({
        "Program": () => {
          if (context.getFilename().includes("bad")) {
            throw new TypeError("Cannot read properties of null (reading 'type')")
          }
        }
      })
    }
  }
}

function createProject (files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codacy-eslint-"))
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { "recursive": true })
    fs.writeFileSync(path.join(dir, name), content)
  }
  return dir
}

function issueFiles (results: unknown[]): string[] {
  return results.filter((r) => r instanceof Issue).map((r: Issue) => r.filename).sort()
}

describe("lintChunk", () => {
  it("should report a file error for the file where a rule crashed and keep the other files' issues", async () => {
    const dir = createProject({
      "good1.js": "var unused1",
      "bad.js": "var unused2",
      "good2.js": "var unused3"
    })
    const eslint = new ESLint({
      "cwd": dir,
      "useEslintrc": false,
      "plugins": { "crash": crashingPlugin },
      "overrideConfig": {
        "plugins": ["crash"],
        "rules": {
          "crash/crash-on-bad-files": "error",
          "no-unused-vars": "error"
        }
      }
    })

    const results = await lintChunk(eslint, ["good1.js", "bad.js", "good2.js"])

    deepEqual(issueFiles(results), [path.join(dir, "good1.js"), path.join(dir, "good2.js")])
    const fileErrors = results.filter((r) => r instanceof FileError) as FileError[]
    deepEqual(fileErrors.map((e) => e.filename), [path.join(dir, "bad.js")])
    ok(fileErrors[0].message.includes("Cannot read properties of null"))
  })

  it("should fail when a rule crashed on every file", async () => {
    const dir = createProject({
      "bad1.js": "var unused1",
      "bad2.js": "var unused2"
    })
    const eslint = new ESLint({
      "cwd": dir,
      "useEslintrc": false,
      "plugins": { "crash": crashingPlugin },
      "overrideConfig": {
        "plugins": ["crash"],
        "rules": { "crash/crash-on-bad-files": "error" }
      }
    })

    await rejects(lintChunk(eslint, ["bad1.js", "bad2.js"]), /Occurred while linting/)
  })

  it("should fail when the error is not caused by a single file", async () => {
    const dir = createProject({
      ".eslintrc.json": JSON.stringify({
        "root": true,
        "plugins": ["not-installed-codacy-test"]
      }),
      "a.js": "var a"
    })
    const eslint = new ESLint({
      "cwd": dir,
      "useEslintrc": true
    })

    await rejects(lintChunk(eslint, ["a.js"]), /not-installed-codacy-test/)
  })

  it("should skip files without an ESLint configuration when using the repository configuration", async () => {
    const dir = createProject({
      "app/.eslintrc.json": JSON.stringify({
        "root": true,
        "rules": { "no-unused-vars": "error" }
      }),
      "app/a.js": "var unused1",
      "scripts/b.js": "var unused2"
    })
    const eslint = new ESLint({
      "cwd": dir,
      "useEslintrc": true
    })

    const results = await lintChunk(eslint, ["app/a.js", "scripts/b.js"])

    deepEqual(issueFiles(results), [path.join(dir, "app/a.js")])
    deepEqual(results.filter((r) => r instanceof FileError), [])
  })

  it("should fail when no file has an ESLint configuration", async () => {
    const dir = createProject({
      "app/.eslintrc.json": JSON.stringify({ "root": true }),
      "scripts/a.js": "var unused1",
      "scripts/b.js": "var unused2"
    })
    const eslint = new ESLint({
      "cwd": dir,
      "useEslintrc": true
    })

    await rejects(lintChunk(eslint, ["scripts/a.js", "scripts/b.js"]), /No ESLint configuration found/)
  })
})

describe("lintStubbingMissingPlugins", () => {
  const missingPluginConfig = JSON.stringify({
    "root": true,
    "plugins": ["not-installed-codacy-test"],
    "extends": ["plugin:not-installed-codacy-test/recommended"],
    "rules": {
      "not-installed-codacy-test/some-rule": "error",
      "no-unused-vars": "error"
    }
  })

  it("should lint without a missing plugin when using the repository configuration", async () => {
    const dir = createProject({
      ".eslintrc.json": missingPluginConfig,
      "a.js": "var unused"
    })
    const options: ESLint.Options = {
      "cwd": dir,
      "useEslintrc": true
    }

    const results = await lintStubbingMissingPlugins(options, async (eslint) => lintChunk(eslint, ["a.js"]))

    deepEqual(results.map((r: Issue) => r.patternId), ["no-unused-vars"])
  })

  it("should lint without a plugin that fails to load when using the repository configuration", async () => {
    const dir = createProject({
      ".eslintrc.json": JSON.stringify({
        "root": true,
        "plugins": ["broken-codacy-test"],
        "extends": ["plugin:broken-codacy-test/recommended"],
        "rules": {
          "broken-codacy-test/some-rule": "error",
          "no-unused-vars": "error"
        }
      }),
      "node_modules/eslint-plugin-broken-codacy-test/package.json": JSON.stringify({
        "name": "eslint-plugin-broken-codacy-test",
        "main": "index.js"
      }),
      "node_modules/eslint-plugin-broken-codacy-test/index.js": "require(\"not-installed-codacy-test/compiler\")",
      "a.js": "var unused"
    })
    const options: ESLint.Options = {
      "cwd": dir,
      "useEslintrc": true
    }

    const results = await lintStubbingMissingPlugins(options, async (eslint) => lintChunk(eslint, ["a.js"]))

    deepEqual(results.map((r: Issue) => r.patternId), ["no-unused-vars"])
  })

  it("should fail on a missing plugin when not using the repository configuration", async () => {
    const dir = createProject({ "a.js": "var unused" })
    const options: ESLint.Options = {
      "cwd": dir,
      "useEslintrc": false,
      "overrideConfig": { "plugins": ["not-installed-codacy-test"]}
    }

    await rejects(
      lintStubbingMissingPlugins(options, async (eslint) => lintChunk(eslint, ["a.js"])),
      /not-installed-codacy-test/
    )
  })
})
