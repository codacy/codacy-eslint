// Exit code a signal-killed process reports by convention (128 + SIGKILL), which
// codacy-worker records as the tool running out of memory.
export const OUT_OF_MEMORY_EXIT_CODE = 137

// Signals a Node engine dies of when it runs out of memory: V8 aborts on its heap
// limit (SIGABRT), and the kernel's OOM killer sends SIGKILL.
const OUT_OF_MEMORY_SIGNALS: ReadonlySet<NodeJS.Signals> = new Set(["SIGABRT", "SIGKILL"])

// The exit code the tool reports for the forked engine's exit. Node gives a null
// code when a signal killed the engine; passing null to process.exit would exit 0
// and make a crashed run look like a clean run with no issues.
export function engineExitCode (code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code
  if (signal !== null && OUT_OF_MEMORY_SIGNALS.has(signal)) return OUT_OF_MEMORY_EXIT_CODE
  return 1
}
