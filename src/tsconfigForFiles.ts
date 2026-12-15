import { ESLint } from "eslint"
import fs from "fs-extra"
import { cloneDeep } from "lodash"
import os from "os"
import path from "path"

import { debug } from "./logging"

const typedExtensions = [".ts", ".tsx", ".mts", ".cts", ".vue"]
const typeScriptExtensions = [".ts", ".tsx", ".mts", ".cts"]
const skippedDirectories = ["node_modules", "build", ".git"]
const augmentation = /^\s*declare\s+(module\s+["'`]|global\b)/m
const moduleSyntax = /^(import|export)\b(?!\s*\()/m

function declaresGlobals (source: string): boolean {
  return augmentation.test(source) || !moduleSyntax.test(source)
}

function findFilesDeclaringGlobals (dirPath: string): string[] {
  const found: string[] = []
  // nosemgrep
  for (const entry of fs.readdirSync(dirPath, { "withFileTypes": true })) {
    // nosemgrep
    const entryPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      if (!skippedDirectories.includes(entry.name)) found.push(...findFilesDeclaringGlobals(entryPath))
    } else if (
      entry.isFile()
      && typeScriptExtensions.includes(path.extname(entry.name))
      && !entry.name.endsWith(".d.ts")
      // nosemgrep
      && declaresGlobals(fs.readFileSync(entryPath, "utf8"))
    ) {
      found.push(entryPath)
    }
  }
  return found
}

export function createTsconfigForFiles (
  srcDirPath: string,
  files: string[],
  baseTsconfigPath: string
): string | undefined {
  // nosemgrep
  const allFilesExist = files.every((file) => fs.existsSync(path.resolve(srcDirPath, file)))
  if (!allFilesExist) return undefined

  const typedFiles = files.filter((file) => typedExtensions.includes(path.extname(file)))
  if (!typedFiles.length) return undefined

  try {
    // nosemgrep
    const filesToLint = typedFiles.map((file) => path.resolve(srcDirPath, file))
    const tsconfig = {
      "extends": baseTsconfigPath,
      "files": [...new Set([...filesToLint, ...findFilesDeclaringGlobals(srcDirPath)])],
      // nosemgrep
      "include": [path.join(srcDirPath, "**/*.d.ts")]
    }

    const tsconfigPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "codacy-eslint-")), "tsconfig.json")
    fs.writeJsonSync(tsconfigPath, tsconfig)
    debug(`tsconfig: ${typedFiles.length} files in ${tsconfigPath}`)
    return tsconfigPath
  } catch (error) {
    console.error(`tsconfig: could not create a tsconfig for the files to lint, using ${baseTsconfigPath}: ${error.message}`)
    return undefined
  }
}

export function withProject (options: ESLint.Options, project: string): ESLint.Options {
  if (!options.baseConfig?.overrides) return options

  const baseConfig = cloneDeep(options.baseConfig)
  for (const override of baseConfig.overrides) {
    if (override.parserOptions?.project) override.parserOptions.project = project
  }
  return {
    ...options,
    baseConfig
  }
}
