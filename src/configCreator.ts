import { Codacyrc, Parameter, ParameterSpec, Pattern } from "codacy-seed"
import { ESLint, Linter } from "eslint"
import { existsSync } from "fs-extra"
import { cloneDeep, fromPairs, isEmpty, partition } from "lodash"
import path from "path"

import { isBlacklisted } from "./blacklist"
import { DocGenerator } from "./docGenerator"
import { defaultOptions } from "./eslintDefaultOptions"
import { getAllRules, getPluginsName } from "./eslintPlugins"
import { DEBUG, debug } from "./logging"
import { patternIdToEslint } from "./model/patterns"
import { createTsconfigForFiles, withProject } from "./tsconfigForFiles"

export async function createEslintConfig (
  srcDirPath: string,
  codacyrc: Codacyrc
): Promise<[ESLint.Options, string[]]> {
  debug("config: creating")

  const options = await generateEslintOptions(srcDirPath, codacyrc)
  const files = generateFilesToAnalyze(codacyrc)
  const project = options.baseConfig && createTsconfigForFiles(srcDirPath, files, "/tsconfig.json")

  debug("config: finished")
  return [project ? withProject(options, project) : options, files]
}

function generateFilesToAnalyze(codacyrc: Codacyrc): string[] {
  debug("files: creating");

  const defaultFilesToAnalyze = [
    "**/*.ts",
    "**/*.tsx",
    "**/*.js",
    "**/*.jsx",
    "**/*.mjs",
    "**/*.jsm",
    "**/*.vue",
  ];

  const files = codacyrc?.files && codacyrc.files.length
    ? codacyrc.files
    : defaultFilesToAnalyze;

  // Files to exclude
  const excludedFiles = [
    "package.json",
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml"
  ];

  // Filter out excluded files
  const filteredFiles = files.filter(
    file => !excludedFiles.some(excluded => file.endsWith(excluded))
  );

  debug("files: finished");
  return filteredFiles;
}

async function generateEslintOptions (
  srcDirPath: string,
  codacyrc: Codacyrc
): Promise<ESLint.Options> {
  debug("options: creating")

  let patterns = codacyrc.tools[0].patterns || []
  debug(`options: ${patterns.length} patterns in codacyrc`)

  const existsEslintConfig = existsEslintConfigInRepoRoot(srcDirPath)
  const useCodacyPatterns = patterns.length
  const useRepoPatterns = !useCodacyPatterns
  const baseOptions: ESLint.Options = {
    "cwd": srcDirPath,
    "errorOnUnmatchedPattern": false,
    "useEslintrc": useRepoPatterns
  }

  if (!DEBUG && useRepoPatterns) {
    debug("options: using eslintrc from repo root")
    return baseOptions
  }

  const options: ESLint.Options = { ...baseOptions, ...defaultOptions }


  if (DEBUG && useRepoPatterns && !existsEslintConfig) {
    const patternsSet = "recommended"
    patterns = await retrieveCodacyPatterns(patternsSet)
    options.baseConfig.rules = convertPatternsToEslintRules(patterns)
    debug(`options: setting ${patternsSet} (${patterns.length}) patterns`)
  } else if (useCodacyPatterns) {
    //TODO: move this logic to a generic (or specific) plugin function

    // There are some plugins that their rules should only apply for
    // some specific file types / files names. So when those are enabled
    // explicitly we need to apply them with a bit of customization.
    //
    //   example: a rule for the storybook should only apply to files with
    //            "story" or "stories" in the name. If enabled for all files it
    //            reports false positives on normal files.
    //            check: conf file @ eslint-plugin-storybook/configs/recommended.js

    const [storybookPatterns, otherPatterns] = partition(patterns, (p: Pattern) =>
      p.patternId.startsWith("storybook")
    )

    // configure override in case storybook plugin rules being turned on
    if (storybookPatterns.length) {
      debug(`options: setting ${storybookPatterns.length} storybook patterns`)
      options.baseConfig.overrides.push({
        "files": [
          "*.stories.@(ts|tsx|js|jsx|mjs|cjs)",
          "*.story.@(ts|tsx|js|jsx|mjs|cjs)"
        ],
        "rules": convertPatternsToEslintRules(storybookPatterns)
      })
    }

    // explicitly use only the rules being passed by codacyrc
    if (otherPatterns.length) {
      debug(`options: setting ${otherPatterns.length} patterns`)
      options.baseConfig.rules = convertPatternsToEslintRules(otherPatterns)
    }
  }

  // load only the plugins that are being used in loaded rules
  const prefixes = getPatternsUniquePrefixes(patterns)
  const pluginNames = await getPluginsName();
  for (const prefix of prefixes) {
    if (!prefix) continue;
    if (pluginNames.includes(prefix)) {
      options.baseConfig.plugins.push(prefix);
    } else {
      debug(`options: plugin ${prefix} not found`);
    }
  }

  debug("options: finished")

  return options
}

function getPatternsUniquePrefixes (patterns: Pattern[]) {
  const prefixes = patterns.map(item => {
    const patternId = patternIdToEslint(item.patternId)
    return patternId.substring(0, patternId.lastIndexOf("/"))
  })
  return [...new Set(prefixes)]
}

function convertPatternsToEslintRules (patterns: Pattern[]): {
  [name: string]: Linter.RuleLevel | Linter.RuleLevelAndOptions;
} {
  const pairs = patterns.map((pattern: Pattern) => {
    const patternId = patternIdToEslint(pattern.patternId)
    if (!pattern.parameters) {
      return [patternId, "error"]
    }

    const [unnamedParameters, namedParameters]: [Parameter[], Parameter[]] = partition(
      pattern.parameters,
      (p) => p.name === "unnamedParam"
    );
    const namedOptions = fromPairs(namedParameters.map((p) => [p.name, p.value]))
    const unnamedOptions = unnamedParameters.map((p) => p.value)

    return [
      patternId,
      isEmpty(namedOptions)
        ? ["error", ...unnamedOptions]
        : ["error", ...unnamedOptions, namedOptions]
    ]
  })

  return fromPairs(pairs)
}

function existsEslintConfigInRepoRoot (srcDirPath: string): boolean {
  const filenames = [
    ".eslintrc",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.yaml",
    ".eslintrc.yml",
    ".eslintrc.json"
  ]
  // nosemgrep: path-join-resolve-traversal
  const found = filenames.some(filename => existsSync(path.join(srcDirPath, filename)))
  debug(`options: eslintrc config file ${found ? "" : "not "}found`)

  return found
}

async function retrieveCodacyPatterns (set: "recommended" | "all" = "recommended"): Promise<Pattern[]> {
  const patterns: Pattern[] = [];
  (await getAllRules())
    .filter(([patternId, rule]) =>
      !isBlacklisted(patternId)
      && !(rule?.meta?.deprecated && rule.meta.deprecated === true)
      // problems with the path generated (win vs nix) for this specific pattern
      && (!DEBUG || patternId != "spellcheck_spell-checker")
      && (set !== "recommended" || DocGenerator.isDefaultPattern(patternIdToEslint(patternId), rule.meta))
    )
    .forEach(([patternId, rule]) => {
      const pattern = new Pattern(
        patternId,
        DocGenerator.generateParameters(patternId, rule.meta?.schema)
          .map((parameterSpec: ParameterSpec): Parameter => {
            return new Parameter(
              parameterSpec.name,
              parameterSpec.default
            )
          })
      )
      patterns.push(pattern)
    })

  debug(`options: returning ${set} (${patterns.length}) patterns`)
  return patterns
}