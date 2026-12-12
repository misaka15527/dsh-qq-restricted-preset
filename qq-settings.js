import z from '@deepseek-ai/schemastery'

export const name = 'qq-restricted-settings'

const optionalWindowsPath = /^(?:[a-z]:\\[^\\].*)?$/i
export const Config = z.object({
  root: z.string().pattern(optionalWindowsPath).default('')
    .description('QQ 工作区的 Windows 绝对路径。需和 QQbot 工作目录相同。留空时读取 DSH_QQ_RESTRICTED_ROOT。').volatile(),
  python: z.string().pattern(optionalWindowsPath).default('')
    .description('Python 可执行文件的 Windows 绝对路径。留空时读取 DSH_QQ_RESTRICTED_PYTHON。').volatile(),
  reasoningEffort: z.union(['inherit', 'disabled', 'low', 'high', 'max'])
    .default('inherit').description('只指定 QQ 会话请求的推理强度。inherit 跟随所选模型。').volatile(),
  splitChatMessages: z.boolean().default(true)
    .description('将日常回复的换行分成两条 QQ 消息。代码和引用整段发送。').volatile(),
  bridgeInboundImages: z.boolean().default(false)
    .description('将 QQ 图片作为模型附件。需在 QQbot 中开启视觉，并使用支持图片输入的模型。').volatile(),
})

export function apply(ctx, config) {
  ctx.provide('qqRestrictedSettings', config)
}
