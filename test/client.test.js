import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

test('both DSH settings entries render the same form', async () => {
  const tree = (tag, props, ...children) => ({ tag, props, children })
  const client = {
    createElement: tree,
    useId: () => 'qa-',
    useState: initial => [initial, () => {}],
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  }
  let module
  runInNewContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: value => { module = value } } },
  })
  assert.equal(module.id, '@local/dsh-qq-restricted-preset')
  const entries = new Map()
  const state = { value: {
    root: '', python: '', reasoningEffort: 'inherit', splitChatMessages: true, bridgeInboundImages: false,
  } }
  module.factory(() => client).apply({
    configForms: {
      get(id) {
        assert.equal(id, 'qq-restricted-settings')
        return { getSnapshot: () => state }
      },
    },
    slots: {
      inject(name, register) {
        assert.ok(['plugins.row.config', 'settings.section'].includes(name))
        register()
      },
      register(options, render) {
        entries.set(options.name, { options, render })
      },
    },
  })
  const row = entries.get('plugins.row.config')
  assert.equal(row.options.key, '@local/dsh-qq-restricted-preset#qq-restricted-settings')
  const component = row.render({ view: 'page', form: { state } })
  const sidebar = entries.get('settings.section')
  assert.equal(sidebar.options.id, 'qq-restricted-settings')
  assert.equal(sidebar.options.label, 'QQ 受限预设')
  const page = sidebar.render()
  const sidebarForm = page.tag(page.props)
  assert.equal(sidebarForm.tag, component.tag)
  assert.equal(sidebarForm.props.form.state, state)
  const rendered = component.tag(component.props)
  const nodes = function* (node) {
    if (node?.tag === undefined) return
    yield node
    for (const child of node.children.flat()) yield* nodes(child)
  }
  const controls = [...nodes(rendered)].filter(node => ['input', 'select'].includes(node.tag))
  assert.equal(rendered.tag, 'form')
  assert.deepEqual(controls.map(node => node.props.name),
    ['root', 'python', 'reasoningEffort', 'splitChatMessages', 'bridgeInboundImages'])
  const absolutePath = new RegExp(`^(?:${controls[0].props.pattern})$`, 'v')
  assert.ok(absolutePath.test('C:\\QQWorkspace'))
  assert.ok(!absolutePath.test('relative/path'))
})
