import { Codacyrc, Engine, FileError, ToolResult } from "codacy-seed"
import { ESLint } from "eslint"
import fs from "fs"

import { createEslintConfig } from "./configCreator"
import { convertResults } from "./convertResults"
import { DEBUG, debug } from "./logging"
import { toolName } from "./toolMetadata"
import fsPromises from "fs/promises";

export const engineImpl: Engine = async function (
  codacyrc?: Codacyrc
): Promise<ToolResult[]> {
  debug("engine: starting")

  if (!codacyrc || codacyrc.tools?.[0]?.name !== toolName) {
    throw new Error("codacyrc is not defined")
  }

  const srcDirPath = "/src"
  const [options, files] = await createEslintConfig(
    srcDirPath,
    codacyrc
  )

  debug(`engine: list of ${files.length} files (or globs) to process in "${srcDirPath}" and options used`)
  debug(files)
  debug(options)

  // Check if there are any glob patterns in the files array
  const results = await lintStubbingMissingPlugins(options, async (eslint) =>
    files.some((file: string) => /\*|\?|\[/.test(file))
      ? convertResults(await eslint.lintFiles(files))
      : lintFilesInChunks(eslint, files)
  )

  debug(`engine: ${results.length} issues/errors found`)

  debug("engine: finished")
  return results.map((r) => r.relativeTo(srcDirPath))
}

export async function lintStubbingMissingPlugins (
  options: ESLint.Options,
  lint: (eslint: ESLint) => Promise<ToolResult[]>
): Promise<ToolResult[]> {
  const stubbedPlugins: Record<string, ESLint.Plugin> = {}
  for (;;) {
    try {
      return await lint(new ESLint({
        ...options,
        "plugins": {
          ...options.plugins,
          ...stubbedPlugins
        }
      }))
    } catch (error) {
      const missingPlugin = missingPluginOf(error)
      if (!options.useEslintrc || !missingPlugin || stubbedPlugins[missingPlugin]) throw error

      console.error(`engine: plugin "${missingPlugin}" is not available, linting without it`)
      stubbedPlugins[missingPlugin] = {
        "rules": {},
        "configs": new Proxy({}, { "get": () => ({}) })
      }
    }
  }
}

interface PluginLoadError {
  "message"?: string;
  "messageTemplate"?: string;
  "messageData"?: { "pluginName"?: string };
}

function missingPluginOf (error: unknown): string | undefined {
  const { message, messageTemplate, messageData } = (error ?? {}) as PluginLoadError
  if (messageTemplate === "plugin-missing") return messageData?.pluginName
  return /^Failed to load plugin '([^']+)' declared in /.exec(message ?? "")?.[1]
}

async function lintFilesInChunks (eslint: ESLint, files: string[]): Promise<ToolResult[]> {
  const maxTotalSizePerChunk = 5 * 1024 * 1024; // size in bytes (5MB)
  const chunksOfFiles = await chunkFilesByTotalSize(files, maxTotalSizePerChunk)

  return lintFilesChunkByChunk(eslint, chunksOfFiles)
}

async function lintFilesChunkByChunk (eslint: ESLint, chunksOfFiles: string[][]): Promise<ToolResult[]> {
  debug("engine: linting chunks started")
  const results: ToolResult[] = []
  let filesLinted = 0
  for (const chunkOfFiles of chunksOfFiles) {
    results.push(...await lintChunk(eslint, chunkOfFiles))
    filesLinted += chunkOfFiles.length
  }
  debug(`engine: linting chunks finished, ${filesLinted} files linted`)

  return results
}

export async function lintChunk (eslint: ESLint, files: string[]): Promise<ToolResult[]> {
  try {
    return convertResults(await eslint.lintFiles(files))
  } catch (error) {
    if (isNoConfigFoundError(error)) {
      const filesWithConfig = await withoutFilesMissingConfig(eslint, files)
      if (!filesWithConfig.length) throw error
      return lintChunk(eslint, filesWithConfig)
    }
    if (!crashedFileOf(error)) throw error

    debug(`engine: a rule crashed, linting ${files.length} files one by one`)
    const results: ToolResult[] = []
    const crashes: FileError[] = []
    for (const file of files) {
      const fileResults = await lintSingleFile(eslint, file)
      if (fileResults instanceof FileError) {
        crashes.push(fileResults)
      } else {
        results.push(...fileResults)
      }
    }
    if (crashes.length === files.length) throw error
    return [...results, ...crashes]
  }
}

async function lintSingleFile (eslint: ESLint, file: string): Promise<ToolResult[] | FileError> {
  try {
    return convertResults(await eslint.lintFiles([file]))
  } catch (error) {
    const crashedFile = crashedFileOf(error)
    if (!crashedFile) throw error

    console.error(`engine: skipping "${crashedFile}" after a rule crashed: ${error.message}`)
    return new FileError(crashedFile, error.message)
  }
}

async function withoutFilesMissingConfig (eslint: ESLint, files: string[]): Promise<string[]> {
  const filesWithConfig: string[] = []
  for (const file of files) {
    try {
      await eslint.calculateConfigForFile(file)
      filesWithConfig.push(file)
    } catch (error) {
      if (!isNoConfigFoundError(error)) throw error
      console.error(`engine: skipping "${file}": ${error.message}`)
    }
  }
  return filesWithConfig
}

function isNoConfigFoundError (error: unknown): boolean {
  return (error as { "messageTemplate"?: string })?.messageTemplate === "no-config-found"
}

function crashedFileOf (error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  return /^Occurred while linting (.+?)(?::\d+)?$/m.exec(error.message)?.[1]
}

async function chunkFilesByTotalSize(files: string[], maxChunkSize: number): Promise<string[][]> {
  const chunks: string[][] = [];
  let currentChunk: string[] = [];
  let currentChunkSize = 0;

  for (const file of files) {
    try {
      // nosemgrep
      const stats = await fsPromises.stat(file);
      const size = stats.size;
      if (currentChunkSize + size <= maxChunkSize || currentChunk.length === 0) {
        currentChunk.push(file);
        currentChunkSize += size;
      } else {
        chunks.push(currentChunk);
        currentChunk = [file];
        currentChunkSize = size;
      }
    } catch (err: any) {
      console.error(`engine: failed to stat "${file}": ${err.message}`);
    }
  }

  if (currentChunk.length > 0) chunks.push(currentChunk);
  return chunks;
}
