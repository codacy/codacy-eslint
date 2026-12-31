import { ok } from "assert"

import { getAllRules, getPluginsName } from "../eslintPlugins"

describe("getPluginsName", () => {
  it("should name every plugin that has rules", async function () {
    this.timeout(30000)
    const names = await getPluginsName()
    const ruleNames = (await getAllRules()).map(([patternId]) => patternId)

    for (const ruleName of ruleNames.filter((name) => name.includes("/"))) {
      ok(names.some((name) => ruleName.startsWith(`${name}/`)), `no plugin name for rule "${ruleName}"`)
    }
  })
})
