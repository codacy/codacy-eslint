import { equal } from "assert"

import { engineExitCode, OUT_OF_MEMORY_EXIT_CODE } from "../engineExitCode"

describe("engineExitCode", () => {
  it("passes on the engine's own exit code", () => {
    equal(engineExitCode(0, null), 0)
    equal(engineExitCode(2, null), 2)
    equal(engineExitCode(137, null), 137)
  })

  it("reports out of memory when V8 aborts on its heap limit", () => {
    equal(engineExitCode(null, "SIGABRT"), OUT_OF_MEMORY_EXIT_CODE)
  })

  it("reports out of memory when the OOM killer kills the engine", () => {
    equal(engineExitCode(null, "SIGKILL"), OUT_OF_MEMORY_EXIT_CODE)
  })

  it("reports a failure, never 0, for any other signal", () => {
    equal(engineExitCode(null, "SIGSEGV"), 1)
    equal(engineExitCode(null, "SIGTERM"), 1)
  })
})
