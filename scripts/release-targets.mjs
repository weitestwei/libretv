/** Public build targets only. No signing credentials or runtime authorization. */
export const GITHUB_REPOSITORY = 'weitestwei/libretv'
export const GITHUB_UPDATE_URL = 'https://weitestwei.github.io/libretv/latest.json'

const legacy = Object.freeze({ name: 'legacy', applicationId: 'com.libretv.mobile', updateUrl: '' })
const github = Object.freeze({ name: 'github', applicationId: 'io.github.weitestwei.libretv', updateUrl: GITHUB_UPDATE_URL })

export function getDistribution(name = 'legacy') {
  if (name === 'legacy') return legacy
  if (name === 'github') return github
  throw new Error('Distribution must be legacy or github.')
}

/** Extract only this option; each command keeps validation of its remaining arguments. */
export function extractDistribution(args) {
  const rest = []
  let selected
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--distribution' || arg.startsWith('--distribution=')) {
      if (selected !== undefined) throw new Error('Supply distribution only once.')
      selected = arg === '--distribution' ? args[++index] : arg.slice('--distribution='.length)
      if (!selected || selected.startsWith('--')) throw new Error('Distribution requires legacy or github.')
    } else rest.push(arg)
  }
  return { distribution: getDistribution(selected), args: rest }
}
