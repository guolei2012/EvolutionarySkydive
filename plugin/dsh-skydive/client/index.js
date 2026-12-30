// DSH loads this entry directly. React and the UI primitives belong to the host.
window.__ModuleLoader__.load({
  id: 'dsh-skydive',
  meta() {
    return {
      stylesheets: {
        'skydive.css': {
          text: () => `
            /* Another footer action (e.g. Cordis) can occupy the full row. */
            :has(> [data-slot="sidebar.footer.action"] [data-dsh-skydive]) {
              flex-wrap: wrap;
            }
            [data-dsh-skydive] {
              display: flex;
              align-items: center;
              gap: 8px;
              margin: 4px 0 4px auto;
              color: var(--dsw-alias-label-secondary);
              font-size: 13px;
            }
            [data-dsh-skydive="rail"] { margin: 4px auto; }
            [data-dsh-skydive] button {
              display: grid;
              place-items: center;
              position: relative;
              width: 36px;
              height: 36px;
              padding: 0;
              border: 0;
              border-radius: 12px;
              background: transparent;
              cursor: pointer;
            }
            [data-dsh-skydive] button:hover { background: var(--dsw-alias-interactive-bg-hover); }
            [data-dsh-skydive] button:focus-visible {
              outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
            }
            [data-dsh-skydive] svg {
              border-radius: 7px;
              background: radial-gradient(circle at 44% 43%, #e1fbff 1%, #4ac8ed 22%, #184677 40%, #091f43 74%);
              box-shadow: inset 0 0 0 1px #9eeaff52;
            }
            [data-dsh-skydive] button:active svg { transform: scale(.94); }
            [data-dsh-skydive] button:disabled { cursor: progress; }
            [data-dsh-skydive] button:disabled::after {
              content: "";
              position: absolute;
              inset: 0;
              border-radius: 50%;
              border: 2px solid var(--dsw-alias-state-business-primary, #3577eb);
              border-right-color: transparent;
            }
            @media (prefers-reduced-motion: no-preference) {
              [data-dsh-skydive] button:disabled::after { animation: dsh-skydive-spin .8s linear infinite; }
              @keyframes dsh-skydive-spin { to { transform: rotate(360deg); } }
            }
          `,
        },
      },
    }
  },
  factory(require) {
    const { createElement: h, useRef, useState } = require('react')
    const { Tooltip, Toast } = require('@deepseek-ai/dsh-client-ui-primitives')

    function Skydive({ wide, t }) {
      const pending = useRef(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')

      async function open() {
        if (pending.current) return
        pending.current = true
        setBusy(true)
        setError('')
        try {
          const response = await fetch('/api/skydive/open', {
            method: 'POST',
            mode: 'same-origin',
            redirect: 'error',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: '{}',
            signal: AbortSignal.timeout(15000),
          })
          if (!response.ok) {
            const detail = await response.json().catch(() => null)
            setError(typeof detail?.message === 'string' && detail.message.trim()
              ? detail.message
              : t(response.status === 403 ? 'denied' : 'failed'))
          }
        } catch {
          setError(t('offline'))
        } finally {
          pending.current = false
          setBusy(false)
        }
      }

      const label = busy ? t('opening') : 'Skydive'
      return h('div', { 'data-dsh-skydive': wide ? 'wide' : 'rail' },
        busy && wide && h('span', { role: 'status' }, label),
        h(Tooltip, { label, portal: true, side: wide ? 'top' : 'right' },
          h('button', {
            type: 'button', 'aria-label': label, 'aria-busy': busy, disabled: busy, onClick: open,
          },
          h('svg', {
            width: 26, height: 26, viewBox: '0 0 26 26', fill: 'none',
            stroke: '#b7f2ff', strokeWidth: 1.15, 'aria-hidden': true,
          },
          h('ellipse', { cx: 13, cy: 13, rx: 10.8, ry: 4.2, transform: 'rotate(43 13 13)' }),
          h('ellipse', { cx: 13, cy: 13, rx: 10.8, ry: 4.2, transform: 'rotate(-43 13 13)' })))),
        error && h(Toast, {
          text: error, actions: [{ label: t('retry'), prefix: ' ', onClick: open }],
          holdMs: 6000, onDone: () => setError(''),
        }))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('skydive', {
          zh: {
            opening: '正在打开 Skydive…', retry: '重试',
            denied: '仅本机授权用户可以打开 Skydive。',
            failed: '无法打开 Skydive，请检查插件和应用是否已安装。',
            offline: '无法连接到本机 DSH 服务，请检查服务后重试。',
          },
          en: {
            opening: 'Opening Skydive…', retry: 'Retry',
            denied: 'Only the local DSH owner can open Skydive.',
            failed: 'Could not open Skydive. Check the plugin and app installation.',
            offline: 'Cannot reach the local DSH server. Check the connection and retry.',
          },
        }))
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'dsh-skydive', order: 100, locale: 'skydive',
        }, Skydive))
      },
    }
  },
})
