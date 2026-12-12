import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveQqSdk } from './qq-chat-output.js'

async function prepareQqConversations(packageDir, appId, persistence, presetId) {
  const load = path => import(pathToFileURL(join(packageDir, path)).href)
  const { PLUGIN_HOME } = await load('lib/shared/dirs.js')
  const { PrefsStore } = await load('lib/model/prefs-store.js')
  const prefsPath = join(PLUGIN_HOME, 'model-prefs.json')
  let saved
  try {
    saved = JSON.parse(await readFile(prefsPath, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  const owns = key => key.startsWith(`qqbot:${appId}:c2c:`) || key.startsWith(`qqbot:${appId}:group:`)
  const overrides = Object.entries(saved.presets ?? {})
    .filter(([key, preset]) => owns(key) && preset !== presetId)
  const rotate = []
  for (const [key, id] of Object.entries(saved.sessionIds ?? {})) {
    if (!owns(key)) continue
    if (typeof id !== 'string' || id.length === 0) throw new Error('QQ 会话索引无效。')
    const stored = await persistence.stat(id)
    if (stored !== undefined && stored.header.agentPreset !== presetId) rotate.push(key)
  }
  if (rotate.length === 0 && overrides.length === 0) return

  await copyFile(prefsPath, join(PLUGIN_HOME, `model-prefs.before-qq-restricted-${Date.now()}.json`),
    constants.COPYFILE_EXCL)
  const prefs = new PrefsStore(undefined, { path: prefsPath, onError: message => { throw new Error(message) } })
  for (const [key] of overrides) prefs.clearPreset(key)
  for (const key of rotate) prefs.setSessionId(key, `session-${randomUUID()}`)
}

// All imports of QQbot private modules are confined to this version's adapter.
export async function connect(packageDir, persistence, presetId) {
  const { resolveEnv } = await import(pathToFileURL(join(packageDir, 'lib/shared/utils.js')).href)
  return {
    appId: config => resolveEnv(config.appId, 'QQBOT_APPID'),
    prepare: appId => prepareQqConversations(packageDir, appId, persistence, presetId),
    resolveSdk: () => resolveQqSdk(packageDir),
    async mediaRoot() {
      const { MEDIA_ROOT } = await import(pathToFileURL(join(packageDir, 'lib/media/media-cleaner.js')).href)
      return MEDIA_ROOT
    },
  }
}
