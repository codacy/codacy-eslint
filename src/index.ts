import cp from "child_process"
import path from "path"

import { engineExitCode } from "./engineExitCode"

function parseTimeoutMilliseconds(timeoutSecondsString?: string): number | undefined {
  if (timeoutSecondsString === undefined) return undefined
  const number = parseInt(timeoutSecondsString)
  if (isNaN(number) || number < 0) return undefined
  return number * 1000
}

const timeoutMilliseconds = parseTimeoutMilliseconds(process.env.TIMEOUT_SECONDS)

// Create the child process
const child = cp.fork(path.join(__dirname, './runEngine.js'), [], { stdio: "inherit" })

if (timeoutMilliseconds !== undefined) {
  setTimeout(() => {
    process.exit(2)
  }, timeoutMilliseconds);
}

child.on("exit", (code, signal) => {
  if (signal !== null) {
    process.stderr.write(`ESLint engine was killed by ${signal}\n`)
  }
  process.exit(engineExitCode(code, signal))
})
