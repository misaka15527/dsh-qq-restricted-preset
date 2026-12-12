import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { resolveWorkspaceConfig, runWorkspaceHelper, sameWorkspaceDirectory } from '../preset.js'
import { filterGroupSilence, restrictQqAgents } from '../qq-channel.js'
import { splitChatText } from '../qq-chat-output.js'
import { Config } from '../qq-settings.js'

const formValues = values => Object.fromEntries(
  Object.entries(Config(values)).map(([key, field]) => [key, field.get()]),
)

test('the DSH form defaults to inheriting model settings', () => {
  assert.deepEqual(formValues({}), {
    root: '', python: '', reasoningEffort: 'inherit',
    splitChatMessages: true, bridgeInboundImages: false,
  })
  assert.throws(() => Config({ root: 'relative/path' }))
  assert.throws(() => Config({ reasoningEffort: 'arbitrary-choice' }))
})

test('form paths take priority over environment defaults', () => {
  const env = {
    DSH_QQ_RESTRICTED_ROOT: 'C:\\QQWorkspace',
    DSH_QQ_RESTRICTED_PYTHON: 'C:\\Python\\python.exe',
  }
  assert.deepEqual(resolveWorkspaceConfig(formValues({}), env), {
    root: env.DSH_QQ_RESTRICTED_ROOT, python: env.DSH_QQ_RESTRICTED_PYTHON,
  })
  assert.equal(resolveWorkspaceConfig(formValues({ root: 'D:\\Bot' }), env).root, 'D:\\Bot')
  assert.throws(() => resolveWorkspaceConfig({ root: 'C:\\work\\..' }, env))
  assert.throws(() => resolveWorkspaceConfig({}, {}))
  assert.equal(sameWorkspaceDirectory('C:/QQWorkspace/', env.DSH_QQ_RESTRICTED_ROOT), true)
  assert.equal(sameWorkspaceDirectory('C:/Other', env.DSH_QQ_RESTRICTED_ROOT), false)
})

test('reasoning settings apply only to admitted QQ agents', () => {
  const makeAgent = () => {
    let selection = { model: 'test-model', reasoningEffort: 'high' }
    return { model: { current: () => selection, select: value => { selection = value } } }
  }
  const qq = makeAgent()
  const ordinary = makeAgent()
  const agents = new Map([['qq', qq], ['ordinary', ordinary]])
  const restricted = restrictQqAgents(agents, { admitted: agent => agent === qq, reasoning: () => 'low' })
  assert.equal(restricted.get('qq').model.current().reasoningEffort, 'low')
  assert.throws(() => restricted.get('ordinary'))
  assert.equal(ordinary.model.current().reasoningEffort, 'high')
})

test('chat bubbles preserve code and quotes', () => {
  assert.deepEqual(splitChatText('第一句\n第二句'), ['第一句', '第二句'])
  for (const text of ['```js\nconst n = 1\n```', '> 第一行\n> 第二行', '「第一行\n第二行」']) {
    assert.equal(splitChatText(text), undefined)
  }
})

test('only an exact silence response suppresses the text', async () => {
  async function* reply(text) {
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const parts = async text => Array.fromAsync(filterGroupSilence(reply(text)))
  assert.deepEqual((await parts('[[QQ_SILENT]]')).map(chunk => chunk.type), ['finish'])
  assert.equal((await parts('我在解释 [[QQ_SILENT]]'))[0].type, 'text-delta')
})

const python = process.env.DSH_TEST_PYTHON
test('the Windows helper keeps file operations in the workspace', {
  skip: process.platform !== 'win32' || !python,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-qq-restricted-'))
  try {
    const root = join(directory, 'workspace')
    await mkdir(root)
    const outside = join(directory, 'outside.txt')
    await writeFile(outside, 'outside')
    const run = (operation, args) => runWorkspaceHelper({ root, python }, operation, args, AbortSignal.timeout(6000))
    await run('write', { path: 'inside.txt', text: 'inside' })
    assert.equal((await run('read', { path: 'inside.txt' })).toString(), 'inside')
    await assert.rejects(run('read', { path: '../outside.txt' }))
    await assert.rejects(run('write', { path: outside, text: 'changed' }))
    assert.equal(await readFile(outside, 'utf8'), 'outside')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
