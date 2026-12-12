import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { bindWorkspace, cordisRoot, hasRestrictedToolPolicy, resolveWorkspaceConfig, sameWorkspaceDirectory } from './preset.js'
import { installChatSplit } from './qq-chat-output.js'
import { installQqVision } from './qq-vision.js'

export const name = 'qq-restricted-agents'
export const inject = ['loader', 'profileContext', 'sessionPersistence', 'qqRestrictedSettings']

const presetId = 'qq-restricted'
const blocked = () => new Error('QQ 会话的受限预设未生效，已拒绝处理。')
const silentReply = '[[QQ_SILENT]]'

export async function* filterGroupSilence(stream) {
  // QQ group delivery is already non-streaming. Keep the whole response until
  // the final text block distinguishes the control token from an ordinary reply.
  const chunks = []
  const textBlocks = new Map()
  for await (const chunk of stream) {
    chunks.push(chunk)
    if (chunk.type === 'text-delta') {
      textBlocks.set(chunk.index, (textBlocks.get(chunk.index) ?? '') + chunk.text)
    } else if (chunk.type === 'block-end' && chunk.block.type === 'text') {
      textBlocks.set(chunk.index, chunk.block.text)
    }
  }
  const text = [...textBlocks.values()].join('\n').trim()
  const finish = chunks.at(-1)
  if (text !== silentReply || finish?.type !== 'finish' || finish.reason.kind !== 'stop') {
    yield* chunks
    return
  }
  for (const chunk of chunks) {
    if (chunk.type === 'text-delta' ||
        chunk.type === 'block-start' && chunk.blockType === 'text' ||
        chunk.type === 'block-end' && chunk.block.type === 'text') continue
    yield chunk.type === 'finish' ? { type: 'finish', reason: chunk.reason } : chunk
  }
}

export function restrictQqAgents(agents, {
  admitted = hasRestrictedToolPolicy,
  reasoning = () => 'inherit',
  prepare,
} = {}) {
  const check = agent => {
    if (!admitted(agent)) throw blocked()
    const reasoningEffort = reasoning()
    if (reasoningEffort !== 'inherit') {
      const current = agent.model.current()
      if (current && current.reasoningEffort !== reasoningEffort) {
        agent.model.select({ ...current, reasoningEffort })
      }
    }
    return agent
  }
  const checkHandle = async handle => {
    try {
      check(handle.agent)
      return handle
    } catch (error) {
      await handle.dispose()
      throw error
    }
  }
  return {
    get(sessionId) {
      const agent = agents.get(sessionId)
      return agent === undefined ? undefined : check(agent)
    },
    async create(options) {
      if (options.meta?.agentPreset !== presetId) throw blocked()
      await prepare?.()
      return checkHandle(await agents.create(options))
    },
    async resume(options) {
      await prepare?.()
      return checkHandle(await agents.resume(options))
    },
  }
}

function restrictQqPresets(presets, requireWorkspace) {
  const check = id => {
    if (id !== undefined && id !== presetId) throw blocked()
    return presetId
  }
  return {
    async list() {
      return (await presets.list()).filter(preset => preset.id === presetId)
    },
    resolve(id) {
      return presets.resolve(check(id))
    },
    mount(scope, id) {
      requireWorkspace()
      return presets.mount(scope, check(id))
    },
  }
}

async function enableQqEnhancements(ctx, settings, readQqConfig, readWorkspace, adapter, packageDir) {
  let sdk
  try {
    sdk = await adapter.resolveSdk()
  } catch {
    ctx.logger.warn('QQ SDK 接口不可用，已停用分条发送及图片桥接。')
    return
  }
  const { QQBot, MsgType } = sdk
  const activeAccount = () => {
    const config = readQqConfig()
    if (config && readWorkspace()) return adapter.appId(config)
  }
  ctx.effect(() => {
    try {
      return installChatSplit(QQBot, MsgType.MARKDOWN,
        () => settings.splitChatMessages.get() ? activeAccount() : undefined, packageDir)
    } catch {
      ctx.logger.warn('QQ 分条接口不可用，将使用普通发送。')
    }
  }, 'QQ chat message splitting')
  try {
    const attachments = ctx[cordisRoot].get('attachments')
    if (attachments === undefined) throw blocked()
    const root = await adapter.mediaRoot()
    installQqVision(ctx, QQBot, {
      root,
      attachments,
      get appId() {
        if (settings.bridgeInboundImages.get() && readQqConfig()?.vision?.enabled === true) return activeAccount()
      },
      get python() {
        return readWorkspace()?.python
      },
      get maxBytes() {
        return readQqConfig()?.vision?.maxBytes ?? 10 * 1024 * 1024
      },
    })
  } catch {
    ctx.logger.warn('QQ 图片桥接未就绪。')
  }
}

export async function apply(ctx) {
  const settings = ctx.qqRestrictedSettings
  const readQqConfig = () => {
    const entry = [...ctx.loader.entries()].find(entry => entry.options.id === 'im-qqbot')
    if (entry?.options.name === '@tencent-connect/dsh-qqbot' &&
        entry.options.isolate?.agents === 'qq-restricted-channel' &&
        entry.options.isolate?.agentPresets === 'qq-restricted-channel') return entry.options.config
  }
  const requireWorkspace = () => {
    const rawConfig = readQqConfig()
    if (!rawConfig) throw blocked()
    const workspace = resolveWorkspaceConfig({ root: settings.root.get(), python: settings.python.get() })
    if (rawConfig.preset !== presetId || !sameWorkspaceDirectory(rawConfig.cwd, workspace.root)) {
      throw new Error('请在 QQbot 里选择 qq-restricted，并将工作目录设为与受限插件的 root 相同。')
    }
    return workspace
  }
  const readWorkspace = () => {
    try { return requireWorkspace() } catch { return undefined }
  }
  // The Loader activates sibling declarations concurrently on a cold start.
  const deadline = Date.now() + 5000
  let presets
  for (;;) {
    presets = ctx[cordisRoot].get('agentPresets')
    if (presets === undefined) {
      if (Date.now() >= deadline) throw blocked()
      await delay(50)
      continue
    }
    let preset
    try {
      preset = await presets.resolve(presetId)
    } catch (error) {
      if (error?.code !== 'agent-preset/not-found' || Date.now() >= deadline) throw error
      await delay(50)
      continue
    }
    if (preset.id !== presetId || preset.broken !== undefined) throw blocked()
    break
  }

  const resolve = createRequire(join(ctx.profileContext.dir, 'package.json')).resolve
  const manifestPath = resolve('@tencent-connect/dsh-qqbot/package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (manifest.version !== '0.5.6') {
    throw new Error('QQ 渠道包版本已变化，需要验证受限接入。')
  }
  const packageDir = dirname(manifestPath)
  const agents = ctx[cordisRoot].get('agents')
  if (agents === undefined) throw blocked()
  const { connect } = await import('./qqbot-0.5.6.js')
  const adapter = await connect(packageDir, ctx.sessionPersistence, presetId)
  const historyPreparations = new Map()
  const prepare = async () => {
    requireWorkspace()
    const appId = adapter.appId(readQqConfig())
    if (appId && !historyPreparations.has(appId)) {
      historyPreparations.set(appId, adapter.prepare(appId).catch(error => {
        historyPreparations.delete(appId)
        throw error
      }))
    }
    await historyPreparations.get(appId)
    requireWorkspace()
  }
  if (readWorkspace()) await prepare()
  await enableQqEnhancements(ctx, settings, readQqConfig, readWorkspace, adapter, packageDir)
  ctx.effect(() => bindWorkspace(ctx[cordisRoot], readWorkspace))
  ctx.on('llm/stream', (request, next) => {
    const system = request.messages.find(message => message.role === 'system')
    if (request.purpose !== undefined || request.sessionId === undefined ||
        !system?.content.some(block => block.type === 'text' && block.text.includes(silentReply))) return next()
    const agent = agents.get(request.sessionId)
    if (!hasRestrictedToolPolicy(agent)) return next()
    return filterGroupSilence(next())
  })
  ctx.provide('agentPresets', restrictQqPresets(presets, requireWorkspace))
  ctx.provide('agents', restrictQqAgents(agents, { prepare, reasoning: () => settings.reasoningEffort.get() }))
}
