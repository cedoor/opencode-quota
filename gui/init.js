'use strict'

const plugin = require('@opencode/plugin')
const ui = require('@opencode/ui')

const PROVIDERS = { anthropic: 'Claude', openai: 'OpenAI' }
const TITLE = Object.freeze({ size: 13, weight: 'semibold', color: 'text-chrome' })
const ROW = Object.freeze({ size: 13, weight: 'medium', lineHeight: 16, tracking: -0.04 })
const SMALL = Object.freeze({ size: 11, lineHeight: 14, color: 'text-muted' })
const TRACK = Object.freeze({ w: 'full', h: 8, radius: 2, fill: 'surface-3', clip: true })
const DIVIDER = Object.freeze({ w: 'full', h: 0.5, fill: 'border-base' })
const clamp = (n) => Math.max(0, Math.min(100, n))

module.exports = plugin.defineWindow((ctx) => {
  const { Dialog, I18n, Server } = ctx.services
  const changed = ctx.CreateSignal()
  let snapshot = null
  let error = null
  let loading = false

  function update() {
    changed.Fire()
    pill.Refresh()
  }

  async function refresh() {
    if (loading) return
    loading = true
    update()
    try {
      const res = await Server.RpcAsync('quota', 'refresh', {})
      const next = res?.ok && res.json?.output
      if (!Array.isArray(next?.providers)) {
        throw new Error(res?.error || (res?.status ? `HTTP ${res.status}` : 'Unexpected response'))
      }
      snapshot = next
      error = null
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      loading = false
      update()
    }
  }

  function rowNode(row) {
    const rem = Number.isFinite(row.percentRemaining) ? clamp(row.percentRemaining) : null
    const tone = rem == null ? 'surface-inverse' : rem <= 10 ? 'status-danger' : rem <= 25 ? 'status-warning' : 'status-success'
    const reset = Date.parse(row.resetsAt)
    const children = [
      ui.row({ w: 'full', align: 'center' }, [
        ui.text(row.window === 'week' ? 'Weekly' : '5-hour', { ...ROW, color: 'text-chrome' }),
        ui.spacer(),
        ui.text(rem == null ? '—' : `${Math.round(rem)}% left`, {
          ...ROW,
          color: rem != null && rem <= 25 ? tone : 'text-chrome',
          tabular: true,
        }),
      ]),
      ui.row(TRACK, [
        ui.box({ h: 8, grow: (rem || 0) / 100, fill: tone }),
        ui.spacer({ grow: 1 - (rem || 0) / 100 }),
      ]),
    ]
    if (Number.isFinite(reset)) {
      children.push(ui.text(`Resets ${I18n.Date(reset, 'monthDayTime')}`, { ...SMALL, tabular: true }))
    }
    return ui.col({ key: row.window, w: 'full', gap: 6 }, children)
  }

  function providerNode(id) {
    const provider = snapshot.providers.find((p) => p.providerId === id)
    const rows = provider?.rows ?? []
    const account = rows.find((r) => r.account)
    const body = []
    rows.forEach((row, i) => {
      if (i) body.push(ui.box(DIVIDER))
      body.push(rowNode(row))
    })
    if (!rows.length || provider?.error) {
      body.push(ui.text(provider?.error || 'No data.', {
        ...SMALL,
        color: provider?.error ? 'status-danger' : 'text-muted',
      }))
    }
    const head = [ui.text(PROVIDERS[id], TITLE)]
    if (account) {
      head.push(ui.row({ h: 16, px: 4, radius: 2, align: 'center', fill: 'surface-3' }, [
        ui.text(account.account, { ...SMALL, weight: 'medium' }),
      ]))
    }
    return ui.col({ key: id, w: 'full', gap: 8 }, [
      ui.row({ w: 'full', gap: 6, align: 'center' }, head),
      ui.frame({ w: 'full', gap: 12, pad: 14, radius: 8, fill: 'bg-base', border: 'border-base', borderWidth: 0.5 }, body),
    ])
  }

  function bodyNode() {
    if (snapshot) return ui.col({ w: 'full', gap: 16 }, Object.keys(PROVIDERS).map(providerNode))
    if (loading || !error) {
      return ui.row({ w: 'full', minH: 120, center: true, gap: 8 }, [
        ui.loader({ size: 16 }),
        ui.text('Loading quota…', { ...ROW, color: 'text-muted' }),
      ])
    }
    return ui.col({ w: 'full', gap: 10, align: 'center', py: 16 }, [
      ui.text("Couldn't load quota", TITLE),
      ui.text(error, { ...SMALL, wrap: true, textAlign: 'center' }),
    ])
  }

  ctx.AddDialog({
    id: 'quota',
    title: 'Quota',
    size: 'normal',
    layer: 'standard',
    radius: 12,
    hideScrollbar: true,
    onDismiss: () => pill.Refresh(),
    render: (view) => view.Memo('quota', `${changed.Version()}:${I18n.Locale().id}`, () => {
      const fresh = snapshot?.providers.some((provider) => provider.rows?.length)
      const status = error && snapshot ? 'Refresh failed' : fresh ? `Updated ${I18n.Date(snapshot.generatedAtMs, 'time')}` : ''
      return ui.col({ w: 'full', gap: 16, pb: 16 }, [
        ui.dialogHeader({ title: 'Quota', closeLabel: 'Close', wrapTitle: false }),
        ui.col({ w: 'full', px: 16 }, [bodyNode()]),
        ui.row({ w: 'full', px: 16, gap: 8, align: 'center' }, [
          ui.text(status, {
            ...SMALL,
            grow: 1,
            shrink: true,
            truncate: true,
            color: error && snapshot ? 'status-danger' : 'text-muted',
          }),
          ui.button({ text: 'Refresh', variant: 'ghost', size: 'small', loading, onPress: refresh }),
        ]),
      ])
    }),
  })

  const pill = ctx.AddTitlebarItem({
    id: 'quota',
    show: () => ({
      label: 'Quota',
      title: 'OpenAI and Claude quota',
      icon: 'quota',
      busy: loading && !snapshot,
      pressed: Dialog.IsOpen('quota'),
    }),
    run: () => {
      Dialog.Open('quota')
      pill.Refresh()
      refresh()
    },
  })
})
