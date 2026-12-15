import fs from "fs"
import os from "os"
import path from "path"

export function createProject (files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codacy-eslint-"))
  for (const [name, content] of Object.entries(files)) {
    // nosemgrep
    fs.mkdirSync(path.dirname(path.join(dir, name)), { "recursive": true })
    // nosemgrep
    fs.writeFileSync(path.join(dir, name), content)
  }
  return dir
}
