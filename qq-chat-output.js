import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Keep preformatted material intact, even when it contains ordinary text too.
const formattedLine = /^(?:\t| {4}|\s{0,3}(?:>|\||\[Quoted message |\[引用\]|引用[：:]|[-*+]\s|\d+[.)、]\s|#{1,6}\s))/
const quotedText = /[`“”「」『』]|~~~|\[rf:/i
const codeLine = /^\s*(?:(?:const|let|var|function|def|class|import)\s+\w|(?:if|for|while)\s*\(|[{}][,;]?\s*$)/

export function splitChatText(text) {
  const lines = text.split(/\r\n?|\n/)
  if (lines.length < 2 || quotedText.test(text) ||
      lines.some(line => formattedLine.test(line) || codeLine.test(line))) return
  const [first, ...rest] = lines.map(line => line.trim()).filter(Boolean)
  if (rest.length === 0) return
  return [first, rest.join(' ')]
}

export async function resolveQqSdk(packageDir) {
  const sdk = '@tencent-connect/qqbot-nodejs'
  const qq = createRequire(join(packageDir, 'lib', 'gateway', 'bootstrap.js'))
  for (const root of qq.resolve.paths(sdk) ?? []) {
    const directory = join(root, sdk)
    let manifest
    try {
      manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    return import(pathToFileURL(join(directory, manifest.exports['.'].import)).href)
  }
  throw new Error('QQ 聊天发送组件不可用。')
}

/**
 * The pinned QQ channel builds its sender inside bootstrapGateway, with no
 * outbound extension API. Intercept only this account's assistant sends from
 * that channel's two final-text paths. Plugins, controls and other SDK calls
 * keep the original sender. The owning Cordis fiber restores it on unload.
 */
export function installChatSplit(QQBot, markdownType, account, packageDir) {
  const prototype = QQBot.prototype
  const send = prototype.send
  const transport = pathToFileURL(join(packageDir, 'lib', 'transport') + '/').href
  const fromAssistant = stack => stack.split('\n').some(frame =>
    frame.includes(`OutboundRouter.onMessage (${transport}outbound.js:`) ||
    frame.includes(`OutboundBuffer.flush (${transport}outbound-buffer.js:`))

  async function sendChat(options) {
    const text = options.markdown?.content
    if (!this.appId || this.appId !== account() || options.msgType !== markdownType || typeof text !== 'string' ||
        !['c2c', 'group'].includes(options.target.scope) || options.keyboard ||
        options.messageReference || options.extra?.message_reference ||
        options.markdown.custom_template_id) return send.call(this, options)
    const parts = splitChatText(text)
    if (!parts || !fromAssistant(new Error().stack ?? '')) return send.call(this, options)

    const [first, second] = parts
    const result = await send.call(this, { ...options, markdown: { ...options.markdown, content: first } })
    await send.call(this, { ...options, markdown: { ...options.markdown, content: second } })
    return result
  }

  prototype.send = sendChat
  return () => {
    if (prototype.send === sendChat) prototype.send = send
  }
}
