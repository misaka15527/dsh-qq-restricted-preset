import { AsyncLocalStorage } from 'node:async_hooks'
import { win32 } from 'node:path'
import { hasRestrictedToolPolicy, runWorkspaceHelper } from './preset.js'

function mediaType(data) {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (data.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg'
  if (/^GIF8[79]a$/.test(data.toString('ascii', 0, 6))) return 'image/gif'
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
}

function imageDownloads(state, root) {
  const mediaDir = win32.normalize(root).toLowerCase()
  const all = [...(state?.downloadedFiles ?? []), ...(state?.downloadedQuoteFiles ?? [])]
  return [...new Set(all
    .filter(file => file?.contentType === 'image' && typeof file.localPath === 'string' &&
      win32.isAbsolute(file.localPath) && win32.dirname(win32.normalize(file.localPath)).toLowerCase() === mediaDir)
    .map(file => file.localPath))]
}

export async function makeImageBlock(attachments, config, path, signal) {
  const name = win32.basename(path)
  const data = await runWorkspaceHelper({ ...config, root: win32.normalize(config.root) }, 'read-qq-image', {
    path: name, maxBytes: config.maxBytes,
  }, signal, config.maxBytes)
  const mime = mediaType(data)
  if (!mime) throw new Error('QQ 图片的文件格式不受支持。')
  const attachment = await attachments.saveImage({ data, mediaType: mime, name })
  return { type: 'image', attachment }
}

/**
 * Correlate transport-owned attachment records to the existing inbox message.
 * The SDK provides these records only after its QQ attachment downloader ran.
 * User text and model arguments never select a path for this bridge.
 */
export function installQqVision(ctx, QQBot, config) {
  const inbound = new AsyncLocalStorage()
  const queued = new WeakMap()
  const emit = QQBot.prototype.emit

  function emitWithImages(event, ...args) {
    if (event !== 'message' || !this.appId || this.appId !== config.appId) return emit.call(this, event, ...args)
    const paths = imageDownloads(args[0]?.state, config.root)
    if (paths.length === 0) return emit.call(this, event, ...args)
    return inbound.run({ paths, used: false }, () => emit.call(this, event, ...args))
  }
  ctx.effect(() => {
    QQBot.prototype.emit = emitWithImages
    return () => {
      if (QQBot.prototype.emit === emitWithImages) QQBot.prototype.emit = emit
      inbound.disable()
    }
  }, 'QQ inbound image binding')

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const capture = inbound.getStore()
    if (!capture || capture.used || message.source.kind !== 'user' ||
        !hasRestrictedToolPolicy(agent)) return
    capture.used = true
    let pending = queued.get(agent)
    if (!pending) {
      pending = new Map()
      queued.set(agent, pending)
    }
    pending.set(message.id, capture.paths)
  }, { global: true })

  ctx.on('agent/inbox/discarded', ({ agent, message }) => {
    queued.get(agent)?.delete(message.id)
  }, { global: true })

  ctx.on('agent/pre-step', async ({ agent, messages: claimed, signal }, next) => {
    const pending = queued.get(agent)
    if (!pending?.size || !hasRestrictedToolPolicy(agent)) return next()
    if (!config.appId) {
      for (const message of claimed) pending.delete(message.id)
      return next()
    }
    const decision = await next()
    if (decision.kind !== 'enter') {
      for (const message of claimed) pending.delete(message.id)
      return decision
    }
    const messages = []
    for (const message of decision.messages) {
      const paths = pending.get(message.id)
      if (!paths) {
        messages.push(message)
        continue
      }

      pending.delete(message.id)
      const images = await Promise.allSettled(paths.map(path =>
        makeImageBlock(config.attachments, config, path, signal)))
      signal.throwIfAborted()
      const content = message.content.map(block => {
        if (block.type !== 'text') return block
        const text = block.text.split('\n').map(line => {
          const index = paths.findIndex(path => line.trimStart().startsWith(`- Image: ${path}`))
          if (index < 0) return line
          return images[index].status === 'fulfilled' ? '- [QQ 图片已附在这条消息中]' : '- [QQ 图片附件无法读取]'
        }).join('\n')
        return { ...block, text }
      })
      for (const result of images) {
        if (result.status === 'fulfilled') content.push(result.value)
      }
      messages.push({ ...message, content })
    }
    return { ...decision, messages }
  }, { global: true })
}
