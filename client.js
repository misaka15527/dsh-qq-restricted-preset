// DSH loads this lazy CommonJS factory when the bundle's settings row is enabled.
window.__ModuleLoader__.load({
  id: '@local/dsh-qq-restricted-preset',
  factory(require) {
    const { createElement: h, useId, useState, useSyncExternalStore } = require('react')
    const settingsId = 'qq-restricted-settings'
    const rowKey = '@local/dsh-qq-restricted-preset#' + settingsId
    const fieldStyle = {
      boxSizing: 'border-box', width: '100%', minHeight: '2.75rem', padding: '0.5rem 0.65rem',
      background: 'var(--dsw-alias-bg-base, Canvas)', color: 'inherit', font: 'inherit',
      border: '1px solid var(--dsw-alias-border-l3, GrayText)', borderRadius: '0.5rem',
    }
    const groupStyle = { display: 'grid', gap: '0.85rem', margin: 0, padding: 0, border: 0 }
    const captionStyle = { fontSize: '0.875rem', color: 'var(--dsw-alias-label-secondary, inherit)' }

    function QQSettingsForm({ form }) {
      const id = useId()
      const [draft, setDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      const [status, setStatus] = useState('')
      if (!form?.state.value) return h('p', { role: 'status' }, 'QQ 受限配置暂不可用。')

      const { revision, value, writable } = form.state
      const values = { ...value, ...draft?.values }
      const changed = Object.entries(draft?.values ?? {}).filter(([key, next]) => next !== value[key])
      const update = (key, next) => {
        setStatus('')
        setDraft(current => ({
          revision: current?.revision ?? revision,
          values: { ...current?.values, [key]: next },
        }))
      }

      async function save(event) {
        event.preventDefault()
        if (saving || !writable || changed.length === 0) return
        setSaving(true)
        setStatus('')
        try {
          const ops = changed.map(([key, next]) => ({ op: 'set', path: [key], value: next }))
          if (await form.mutate(ops, draft.revision)) {
            setDraft(null)
            setStatus('设置已保存。')
          } else {
            setStatus('保存未生效。请检查路径，或还原未保存修改后重试。')
          }
        } catch {
          setStatus('无法保存。请检查 DSH 是否仍在运行，再重试。')
        } finally {
          setSaving(false)
        }
      }

      const textField = (key, label, help) => h('div', { style: { display: 'grid', gap: '0.35rem' } },
        h('label', { htmlFor: id + key }, label),
        h('input', {
          id: id + key, name: key, type: 'text', value: values[key], style: fieldStyle,
          pattern: '[a-zA-Z]:\\\\[^\\\\].*', autoComplete: 'off', spellCheck: false,
          'aria-describedby': id + key + '-note', onChange: event => update(key, event.target.value),
        }),
        h('small', { id: id + key + '-note', style: captionStyle }, help),
      )
      const toggle = (key, label, help) => h('div', null,
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '0.5rem', minHeight: '2rem' } },
          h('input', {
            type: 'checkbox', name: key, checked: values[key], 'aria-describedby': id + key + '-note',
            onChange: event => update(key, event.target.checked),
          }),
          label,
        ),
        h('small', { id: id + key + '-note', style: captionStyle }, help),
      )
      const effort = [['inherit', '跟随所选模型'], ['disabled', '关闭'], ['low', '低'], ['high', '高'], ['max', '最高']]
      return h('form', {
        'aria-label': 'QQ 受限预设配置', onSubmit: save,
        style: { display: 'grid', gap: '1.25rem', maxWidth: '42rem', paddingBlock: '0.35rem' },
      },
        h('fieldset', { style: groupStyle, disabled: saving || !writable },
          h('legend', { style: { fontWeight: 600, marginBottom: '0.6rem' } }, '工作区'),
          textField('root', '工作区目录', '填写 Windows 绝对路径，与 QQbot 的工作目录一致。留空时使用环境变量。'),
          textField('python', 'Python 可执行文件', '填写 python.exe 的绝对路径。留空时使用环境变量。'),
        ),
        h('fieldset', { style: groupStyle, disabled: saving || !writable },
          h('legend', { style: { fontWeight: 600, marginBottom: '0.6rem' } }, 'QQ 消息'),
          h('div', { style: { display: 'grid', gap: '0.35rem' } },
            h('label', { htmlFor: id + 'reasoning' }, '推理强度'),
            h('select', {
              id: id + 'reasoning', name: 'reasoningEffort', value: values.reasoningEffort, style: fieldStyle,
              onChange: event => update('reasoningEffort', event.target.value),
            }, effort.map(([key, label]) => h('option', { key, value: key }, label))),
          ),
          toggle('splitChatMessages', '分条发送', '代码块和引用会整段发送。'),
          toggle('bridgeInboundImages', '桥接入站图片', '需要在 QQbot 中打开视觉，并使用支持图片输入的模型。'),
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' } },
          h('button', { type: 'submit', disabled: saving || !writable || !changed.length }, saving ? '保存中…' : '保存设置'),
          draft && h('button', {
            type: 'button', disabled: saving, onClick: () => { setDraft(null); setStatus('') },
          }, '还原未保存修改'),
          h('span', { role: 'status', style: captionStyle }, status),
        ),
      )
    }

    return {
      name: 'qq-restricted-settings-client',
      inject: ['slots', 'configForms'],
      apply(ctx) {
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: rowKey,
        }, ({ view, form }) => view === 'summary'
          ? '设置 QQ 工作区、推理强度和消息选项。'
          : h(QQSettingsForm, { form })))

        const form = ctx.configForms.get(settingsId)
        const subscribe = listener => form.subscribe(listener)
        const getSnapshot = () => form.getSnapshot()
        const mutate = (ops, revision) => form.mutate(ops, revision)
        function SettingsPage() {
          const state = useSyncExternalStore(subscribe, getSnapshot)
          return h(QQSettingsForm, { form: { state, mutate } })
        }
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: settingsId,
          label: 'QQ 受限预设',
          order: 8,
        }, () => h(SettingsPage)))
      },
    }
  },
})
