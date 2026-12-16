// Release helpers, run by the Docker bundle stage and the release workflow.
//   node scripts/release.mjs notes <version> [CHANGELOG.md]   print the changelog section
//   node scripts/release.mjs version <version> <file.json>... set "version" in JSON files
import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/

export function isSemver(version) {
  return SEMVER.test(version)
}

/** The body of `## [version]` in a Keep a Changelog file, or `undefined` when missing or empty. */
export function sectionFor(changelog, version) {
  const lines = changelog.split('\n')
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`))
  if (start === -1) return undefined
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => l.startsWith('## '))
  const body = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
  return body === '' ? undefined : body
}

/** The same JSON text with a new top-level `version`. */
export function withVersion(json, version) {
  const data = JSON.parse(json)
  data.version = version
  return `${JSON.stringify(data, null, 2)}\n`
}

function main(argv) {
  const [command, version, ...files] = argv
  if (!version || !isSemver(version)) {
    throw new Error(`"${version ?? ''}" is not a version like 1.2.3`)
  }
  if (command === 'notes') {
    const section = sectionFor(readFileSync(files[0] ?? 'CHANGELOG.md', 'utf8'), version)
    if (!section) throw new Error(`CHANGELOG.md has no entry for ${version}`)
    process.stdout.write(`${section}\n`)
  } else if (command === 'version' && files.length > 0) {
    for (const file of files) writeFileSync(file, withVersion(readFileSync(file, 'utf8'), version))
  } else {
    throw new Error('usage: release.mjs notes <version> [file] | version <version> <file>...')
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`release: ${error.message}\n`)
    process.exit(1)
  }
}
