import { spawn } from 'node:child_process'
import { win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'qq-restricted-workspace'
export const inject = ['tools', 'workingDirectory']
export const cordisRoot = Symbol.for('cordis.root')

const helper = fileURLToPath(new URL('./workspace.py', import.meta.url))
const limit = 1024 * 1024
const operations = {
  workspace_list: ['list', '列出工作区内一个目录的内容。使用 "." 表示工作区根。'],
  workspace_read: ['read', '读取工作区内的 UTF-8 文本文件（最大 1 MiB）。'],
  workspace_write: ['write', '创建或替换工作区内一个 UTF-8 文本文件（最大 1 MiB，父目录必须存在）。'],
}
const workspaceTools = Object.keys(operations)
const allowed = [...workspaceTools, 'web_search']
const denial = '此 QQ 预设只允许在指定工作区内操作文本文件和搜索网页。'
const policies = new WeakMap()
const workspaces = new WeakMap()

export function hasRestrictedToolPolicy(agent) {
  return policies.get(agent)?.() === true
}

function normalizeDirectory(path) {
  if (typeof path === 'string' && win32.isAbsolute(path)) {
    return win32.normalize(path).replace(/\\+$/, '').toLowerCase()
  }
}

export function sameWorkspaceDirectory(left, right) {
  const normalized = normalizeDirectory(left)
  return normalized !== undefined && normalized === normalizeDirectory(right)
}

export function resolveWorkspaceConfig(config, env = process.env) {
  const root = config?.root || env.DSH_QQ_RESTRICTED_ROOT
  const python = config?.python || env.DSH_QQ_RESTRICTED_PYTHON
  const isDrivePath = path => typeof path === 'string' && /^[a-z]:\\[^\\]/i.test(path)
  if (!isDrivePath(root) || !isDrivePath(python) ||
      win32.normalize(root) === win32.parse(root).root) {
    throw new Error('QQ 受限预设需要绝对工作目录和 Python 路径。请检查 DSH_QQ_RESTRICTED_ROOT 与 DSH_QQ_RESTRICTED_PYTHON。')
  }
  return { root, python }
}

export function bindWorkspace(rootScope, resolveWorkspace) {
  workspaces.set(rootScope, resolveWorkspace)
  return () => {
    if (workspaces.get(rootScope) === resolveWorkspace) workspaces.delete(rootScope)
  }
}

function validArguments(args, write) {
  return args !== null && typeof args === 'object' && !Array.isArray(args) &&
    Object.keys(args).length === (write ? 2 : 1) &&
    typeof args.path === 'string' && args.path.length > 0 && args.path.length <= 2048 &&
    (!write || typeof args.text === 'string' && Buffer.byteLength(args.text) <= limit)
}

export function runWorkspaceHelper(config, operation, args, signal, outputLimit = limit + 4096) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(config.python, ['-I', '-S', helper, config.root, operation], {
      windowsHide: true,
      shell: false,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const chunks = []
    let size = 0
    let failed = false
    child.stdin.on('error', () => { failed = true })
    child.on('error', () => { failed = true })
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size <= outputLimit) chunks.push(chunk)
      else child.kill()
    })
    child.on('close', code => {
      if (failed || size > outputLimit || code === null) {
        reject(new Error('工作区操作中止。'))
        return
      }
      const output = Buffer.concat(chunks)
      if (code === 0) resolve(output)
      else reject(new Error(output.toString('utf8') || '工作区操作失败。'))
    })
    child.stdin.end(JSON.stringify(args))
  })
}

export function apply(ctx) {
  if (process.platform !== 'win32') throw new Error('QQ 受限预设需要 Windows。')
  const getWorkspace = agent => {
    if (!agent) return
    const workspace = workspaces.get(ctx[cordisRoot])?.()
    if (workspace &&
        sameWorkspaceDirectory(agent.session.header.cwd, workspace.root) &&
        sameWorkspaceDirectory(ctx.workingDirectory.get(agent.session), workspace.root)) return workspace
  }
  const active = new WeakSet()
  ctx.effect(() => () => {
    // Agent-owned cleanups may also run later, but a disposed preset stops admitting immediately.
    operational = false
  })
  let operational = true
  const hasExpectedTools = agent => {
    try {
      // The Web tool is exposed only when the agent's selected model route supports search.
      const names = ctx.tools.getAll(agent).map(tool => tool.name)
      return workspaceTools.every(tool => names.includes(tool)) &&
        names.every(tool => allowed.includes(tool))
    } catch {
      return false
    }
  }

  for (const [tool, [operation, description]] of Object.entries(operations)) {
    const write = operation === 'write'
    ctx.tools.register({
      name: tool,
      description,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区内的相对路径。' },
          ...(write ? { text: { type: 'string', description: '文件的完整 UTF-8 文本。' } } : {}),
        },
        required: write ? ['path', 'text'] : ['path'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value || '（空）' }],
      },
      async execute(args, exec) {
        const workspace = getWorkspace(exec.agent)
        if (!workspace || !hasRestrictedToolPolicy(exec.agent)) throw new Error(denial)
        if (!validArguments(args, write)) throw new Error('工作区操作参数无效。')
        const output = await runWorkspaceHelper(workspace, operation, args, exec.signal)
        return output.toString('utf8')
      },
    })
  }

  ctx.tools.guard(exec => {
    if (!hasRestrictedToolPolicy(exec.agent) ||
        !allowed.includes(exec.name) || exec.parent !== undefined) return denial
  })

  ctx.on('agent/created', ({ agent }) => {
    if (!getWorkspace(agent)) throw new Error(denial)
    const tools = agent.ctx.get('tools')
    if (!tools) throw new Error(denial)
    tools.restrict({ allow: allowed })
    active.add(agent)
    const policy = () => operational && active.has(agent) && getWorkspace(agent) !== undefined && hasExpectedTools(agent)
    policies.set(agent, policy)
    agent.ctx.effect(() => () => {
      if (policies.get(agent) === policy) policies.delete(agent)
    })
  })

  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (!hasRestrictedToolPolicy(agent)) return { kind: 'reject' }
    return next()
  }, { prepend: true })
}
