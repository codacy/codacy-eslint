import { Linter, Rule } from "eslint"

import { isBlacklisted } from "./blacklist"
import { withContainedPathGuard } from "./patches/containedPathGuard"
import { withInferWildcardAnyExemption } from "./patches/inferWildcardAny"
import { withMappedTypeKeyExemption } from "./patches/tsMappedTypeKeyBinder"
import { withOwnPropertyGuard } from "./patches/objectInjectionGuard"

export interface Plugin {
  "packageName": string;
  "name": string;
  "rules": Rule.RuleModule[];
  "docsBaseUrl"?: URL;
  "versionPrefix"?: string | boolean;
}

// plugins that break the tool:
//   "eslint-plugin-canonical"
// plugins without rules (no point including them):
//   "eslint-plugin-header"
//   "eslint-plugin-html"
//   "eslint-plugin-markdown"
//   "eslint-plugin-vitest-globals"

const packageNames: string[] = [
  "@angular-eslint/eslint-plugin",
  "@babel/eslint-plugin",
  "@lwc/eslint-plugin-lwc",
  "@salesforce/eslint-plugin-aura",
  "@salesforce/eslint-plugin-lightning",
  "@shopify/eslint-plugin",
  "@stylistic/eslint-plugin",
  "@tanstack/eslint-plugin-query",
  "@tailwindcss/forms",
  "@typescript-eslint/eslint-plugin",
  "eslint-plugin-angular",
  "eslint-plugin-ava",
  "eslint-plugin-awscdk",
  "eslint-plugin-backbone",
  "eslint-plugin-cdk",
  "eslint-plugin-chai-expect",
  "eslint-plugin-chai-friendly",
  "eslint-plugin-codeceptjs",
  "eslint-plugin-compat",
  "eslint-plugin-css-modules",
  "eslint-plugin-cypress",
  "eslint-plugin-deprecation",
  "eslint-plugin-ember",
  "eslint-plugin-ember-suave",
  "eslint-plugin-es-x",
  "eslint-plugin-eslint-plugin",
  "eslint-plugin-filenames",
  "eslint-plugin-flowtype",
  "eslint-plugin-formatjs",
  "eslint-plugin-fp",
  "eslint-plugin-functional",
  "eslint-plugin-i18next",
  "eslint-plugin-import",
  "eslint-plugin-import-alias",
  "eslint-plugin-import-newlines",
  "eslint-plugin-jasmine",
  "eslint-plugin-jest",
  "eslint-plugin-jest-dom",
  "eslint-plugin-jest-extended",
  "eslint-plugin-jest-formatting",
  "eslint-plugin-jira-ticket-todo-comment",
  "eslint-plugin-jsdoc",
  "eslint-plugin-json",
  "eslint-plugin-jsonc",
  "eslint-plugin-jsx",
  "eslint-plugin-jsx-a11y",
  "eslint-plugin-lit",
  "eslint-plugin-lodash",
  "eslint-plugin-lodash-fp",
  "eslint-plugin-meteor",
  "eslint-plugin-mocha",
  "eslint-plugin-monorepo",
  "eslint-plugin-n",
  "eslint-plugin-no-only-tests",
  "eslint-plugin-no-unsanitized",
  "eslint-plugin-nuxt",
  "eslint-plugin-perfectionist",
  "eslint-plugin-playwright",
  "eslint-plugin-prefer-arrow",
  "eslint-plugin-prefer-object-spread",
  "eslint-plugin-prettier",
  "eslint-plugin-prettier-vue",
  "eslint-plugin-promise",
  "eslint-plugin-ramda",
  "eslint-plugin-react",
  "eslint-plugin-react-hooks",
  "eslint-plugin-react-native",
  "eslint-plugin-react-native-a11y",
  "eslint-plugin-react-perf",
  "eslint-plugin-react-redux",
  "eslint-plugin-react-refresh",
  "eslint-plugin-redux-saga",
  "eslint-plugin-regexp",
  "eslint-plugin-relay",
  "eslint-plugin-rxjs",
  "eslint-plugin-rxjs-angular",
  "eslint-plugin-security",
  "eslint-plugin-security-node",
  "eslint-plugin-simple-import-sort",
  "eslint-plugin-sonarjs",
  "eslint-plugin-sort",
  "eslint-plugin-sort-destructure-keys",
  "eslint-plugin-sort-imports-es6-autofix",
  "eslint-plugin-sort-keys-custom-order-fix",
  "eslint-plugin-sort-keys-fix",
  "eslint-plugin-spellcheck",
  "eslint-plugin-storybook",
  "eslint-plugin-suitescript",
  "eslint-plugin-tailwindcss",
  "eslint-plugin-test-selectors",
  "eslint-plugin-testing-library",
  "eslint-plugin-tsdoc",
  "eslint-plugin-turbo",
  "eslint-plugin-typescript-sort-keys",
  "eslint-plugin-unicorn",
  "eslint-plugin-unused-imports",
  "eslint-plugin-vue",
  "eslint-plugin-vuetify",
  "eslint-plugin-vue-scoped-css",
  "eslint-plugin-vuejs-accessibility",
  "eslint-plugin-wdio",
  "eslint-plugin-xss",
  "eslint-plugin-yml",
  "eslint-plugin-you-dont-need-lodash-underscore"

]

function pluginName (packageName: string): string {
  return packageName.replace(/(\/eslint-plugin$|eslint-plugin-)/, "")
}

let plugins: Promise<Plugin[]> | undefined

function loadPlugins (): Promise<Plugin[]> {
  plugins ??= Promise.all(packageNames.map(async (packageName) => ({
    packageName,
    "name": pluginName(packageName),
    "rules": await getModuleRules(packageName)
  })))
  return plugins
}

const baseRules = Array.from(new Linter().getRules().entries())
  .map(([ruleId, rule]): [string, Rule.RuleModule] => [
    ruleId,
    ruleId === "no-unused-vars" ? withMappedTypeKeyExemption(rule) : rule
  ])

// Rules whose upstream form cannot see a guard, containment check or type-level wildcard
// that makes a report a false positive. Each wrapper only drops reports it can prove safe.
const ruleWrappers: Record<string, Record<string, (rule: Rule.RuleModule) => Rule.RuleModule>> = {
  "eslint-plugin-security": {
    "detect-object-injection": withOwnPropertyGuard,
    "detect-non-literal-fs-filename": withContainedPathGuard
  },
  "@typescript-eslint/eslint-plugin": {
    "no-explicit-any": withInferWildcardAnyExemption
  }
let baseRules: [string, Rule.RuleModule][] | undefined

function getBaseRules (): [string, Rule.RuleModule][] {
  baseRules ??= Array.from(new Linter().getRules().entries())
  return baseRules
}

async function getModuleRules (packageName: string) {
  const module = await import(packageName)
  const rules: Record<string, Rule.RuleModule> = { ...(module.rules || {}) }
  for (const [ruleName, wrap] of Object.entries(ruleWrappers[packageName] ?? {})) {
    if (rules[ruleName]) {
      rules[ruleName] = wrap(rules[ruleName])
    }
  }
  return rules
}

async function getPluginsRules (): Promise<[string, Rule.RuleModule][]> {
  return (await loadPlugins())
    .filter((plugin) => plugin.rules)
    .flatMap((plugin) => Object.entries(plugin.rules)
      .map(([patternId, rule]) => [
        `${plugin.name}/${patternId}`,
        rule
      ]) as [string, Rule.RuleModule][]
    )
}

export async function pluginByPackageName (packageName: string): Promise<Plugin> {
  const defaultPlugin = {
    "packageName": "eslint",
    "name": "eslint",
    "rules": getBaseRules().map(([, rule]) => rule)
  }

  return (await loadPlugins()).find(plugin => plugin.packageName === packageName) ?? defaultPlugin
}

export async function getPluginsName (): Promise<string[]> {
  return packageNames.map(pluginName)
}

export async function getAllRules (): Promise<[string, Rule.RuleModule][]> {
  return getBaseRules()
    .concat(await getPluginsRules())
    .filter(([patternId ]) =>
      patternId
      && !isBlacklisted(patternId)
    )
}
