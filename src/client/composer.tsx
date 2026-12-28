/**
 * The composer credit readout.
 *
 * Sits in the composer's tool row and shows the balance of the account that will
 * serve the next request, but only while the selected model belongs to this
 * plugin. That condition is the point: the row is shared with the shell's own
 * controls, so a plugin that drew there unconditionally would be occupying space
 * the user did not ask it to occupy. The model picker's directory resolves
 * both explicit selections and the default model for a new session.
 *
 * Everything shown comes from the plugin's own host half over the panel bridge:
 * this module makes no upstream call of its own and never reads a token.
 *
 * @module dsh-wtq-pool/client/composer
 */

import * as React from 'react'
import { createPortal } from 'react-dom'

import { PANEL_BASE } from '../panel-route.ts'

export interface ComposerProps {
  directory: {
    subscribe(listener: () => void): () => void
    getSnapshot(): { current: { provider: string; model: string } | null }
  }
}

export const composerZh: Record<string, string> = {
  'composer.title': '账号积分',
  'composer.newChat': '新会话',
  'composer.automatic': '自动选择',
  'composer.enable': '启用并切换',
  'composer.account': '账号',
  'composer.balance': '积分',
  'composer.switching': '切换中…',
  'composer.click': '点击后可以更换账号',
  'composer.refresh': '刷新积分',
  'composer.refreshing': '正在刷新…',
  'composer.refused': '无法使用此账号。请刷新后重试。',
  'composer.saved': '已设为优先账号。积分面板恢复后自动生效。',
  'composer.unavailable': '账号已设为优先，但当前不可用（冷却或已停用）。恢复后自动生效。',
  'composer.planQuota': '套餐',
  'composer.addOnQuota': '资源包',
  'composer.never': '不过期',
  'composer.monthly': '月度',
}

export const composerEn: Record<string, string> = {
  'composer.title': 'Account credits',
  'composer.newChat': 'New chat',
  'composer.automatic': 'Auto-select',
  'composer.enable': 'Enable & switch',
  'composer.account': 'Account',
  'composer.balance': 'Credits',
  'composer.switching': 'Switching…',
  'composer.click': 'Click to change accounts',
  'composer.refresh': 'Refresh credits',
  'composer.refreshing': 'Refreshing…',
  'composer.refused': 'This account cannot be used. Refresh and try again.',
  'composer.saved': 'Set as the preferred account. It will take effect when the credits panel recovers.',
  'composer.unavailable': 'Set as the preferred account, but it is currently unavailable (cooling down or disabled). It will take effect when available.',
  'composer.planQuota': 'Plan',
  'composer.addOnQuota': 'Add-on',
  'composer.never': 'never expires',
  'composer.monthly': 'monthly',
}

/**
 * How often the readout re-reads a cached balance, once it has one.
 *
 * A credit balance moves on the scale of model calls, not seconds, and the host
 * answers from the account probe's own cache - so this is a poll of a cached
 * value, not an upstream read per tick. The host half is what guarantees that:
 * `xd.composerPoints` answers from cache, and the only network it can start is
 * the one background refresh that fills a stale cache.
 */
const REFRESH_INTERVAL_MS = 300_000

/**
 * How often the readout asks again while it has no number yet.
 *
 * The host answers `total: null` for an account whose credits it has not read
 * yet - the first seconds after a session starts, while the account probe is
 * still filling its cache. That is "not read yet", not "no credits": treating it
 * as final would leave the readout showing a dash for a full refresh interval,
 * which is the whole of the time the user is looking at it.
 */
const WARMUP_INTERVAL_MS = 5_000

/** How long the faster cadence may run before the readout settles down. */
const WARMUP_WINDOW_MS = 120_000

/**
 * The id the readout registers under.
 *
 * Stable and namespaced so a reload replaces its own entry rather than adding a
 * second one beside it.
 */
export const COMPOSER_SLOT_ID = 'dsh-wtq-pool-composer-points'

/** One account row of the readout's popup. */
interface ComposerAccount {
  id: string
  needsModel?: boolean
  label?: string
  /** The next request can use a different account from the saved preference. */
  active: boolean
  preferred: boolean
  total?: number
  plan?: string
  packages?: Array<{ packageName?: string; nameKey?: string; remain?: number; monthly?: boolean; neverExpires?: boolean; expiresAtMs?: number }>
}

function packageText(pack: NonNullable<ComposerAccount['packages']>[number], t: (key: string) => string): string {
  const name = pack.packageName || t(pack.nameKey === 'credits.planQuota' ? 'composer.planQuota'
    : pack.nameKey === 'credits.addOnQuota' ? 'composer.addOnQuota' : 'composer.balance')
  const at = pack.expiresAtMs
  let when = ''
  if (typeof at === 'number' && at > Date.now()) {
    const date = new Date(at)
    when = (date.getMonth() + 1) + '/' + date.getDate()
  } else if (pack.neverExpires === true) when = t('composer.never')
  else if (pack.monthly === true) when = t('composer.monthly')
  const remain = typeof pack.remain === 'number' ? formatCredits(pack.remain) : '—'
  return name + ' ' + remain + (when === '' ? '' : ' · ' + when)
}

/** The document `xd.composerPoints` answers with. */
interface ComposerDocument {
  show?: boolean
  /** The poll retries while our model's window is missing from the snapshot. */
  contextWindow?: number
  /**
   * Whether the selected route is this plugin's at all.
   *
   * `show: false` alone cannot say why nothing is shown, and the two reasons
   * want opposite cadences: another plugin's model is nothing to wait for, while
   * one of ours whose roster has not been declared yet is a balance on its way.
   */
  ours?: boolean
  source?: string
  region?: string
  label?: string
  total?: number | null
  accounts?: ComposerAccount[]
  automatic?: boolean
  /**
   * The choice was stored, but the named account cannot serve yet: the pool
   * skips a cooling, switched-off or reserve-held one, so the marked row is
   * still another account. Answered instead of refused, because the preference
   * does take effect the moment that account recovers.
   */
  unavailable?: boolean
  /**
   * The preference was stored and is already in force. Sent on every answer
   * past the save, so a missing snapshot (`show: false` because the credits
   * chip was switched off between the popup's read and this click) reports the
   * stored choice instead of contradicting it with a refusal.
   */
  saved?: boolean
  /**
   * Whether the credits chip is switched on at all.
   *
   * With it off the host answers `show: false, ours: false`, which is
   * indistinguishable from another plugin's model - and would keep the poll
   * running for the rest of the session over a feature nobody is using. The
   * flag is what tells the two apart.
   */
  enabled?: boolean
}

/**
 * How long one panel-channel call may take from the client side.
 *
 * The refresh channel spends up to its own server-side budget re-probing
 * accounts; everything else answers from cache. The figure covers the former
 * with margin, so a cache read never times out while a real pass still fits.
 */
const INVOKE_TIMEOUT_MS = 20000

/**
 * Ask the plugin's own host half one channel, over the panel bridge's route.
 *
 * The fetch carries its own deadline: the host side bounds what a channel may
 * spend, but the panel bridge itself imposes no call-length cap, so a stuck
 * route would otherwise leave the readout's promise pending forever.
 */
async function invoke(channel: string, payload: Record<string, unknown>): Promise<ComposerDocument> {
  const response = await fetch(`${PANEL_BASE}/invoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ channel, payload }),
    signal: AbortSignal.timeout(INVOKE_TIMEOUT_MS),
  })
  const body = await response.json().catch((error: unknown) => {
    if (response.ok) throw error
    return {}
  }) as { result?: unknown; error?: unknown }
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${response.status}`)
  return (body.result ?? {}) as ComposerDocument
}

/** Group the digits so a four-figure balance stays readable in a narrow row. */
function formatCredits(value: number): string {
  return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 })
}

/** The one balance the readout shows, or undefined when there is none yet. */
function balanceOf(document: ComposerDocument | null): number | undefined {
  return document !== null && typeof document.total === 'number' ? document.total : undefined
}

/** The margin kept between the popup and the edge of the window. */
const PANEL_MARGIN = 8

/** The popup's own width cap, in px. */
const PANEL_MAX_WIDTH = 360

/**
 * The width the popup is padded out to, in px.
 *
 * The stylesheet sizes the box to its contents, and a real row is only an
 * address and a balance, so the box collapsed to roughly 220px and read as
 * cramped next to the composer. A floor keeps that space without forcing the
 * box wide for rows that do not need it.
 */
const PANEL_MIN_WIDTH = 280

/** How tall the popup is allowed to get, in px. */
const PANEL_MAX_HEIGHT = 320

/**
 * Where the popup sits, given its trigger's box.
 *
 * Uses the roomier side of the trigger and caps the height to that space so
 * the account list stays reachable in a short window.
 *
 * Keep the trigger's right alignment while leaving room for the account table.
 * A theme can move the trigger to the left when the sidebar collapses; shift
 * the popup right there instead of squeezing it into the trigger's left margin.
 */
function positionStyle(rect: DOMRect): React.CSSProperties {
  // Viewport measurements include CSS zoom; the body portal's style values do not.
  // Computed zoom may be "normal"; only html and body are ancestors of the portal.
  const zoom = (Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1)
    * (Number.parseFloat(getComputedStyle(document.body).zoom) || 1)
  const viewportWidth = window.innerWidth / zoom
  const top = rect.top / zoom
  const bottom = rect.bottom / zoom
  const above = Math.max(0, top - PANEL_MARGIN * 2)
  const below = Math.max(0, window.innerHeight / zoom - bottom - PANEL_MARGIN * 2)
  const opensAbove = above >= below
  const right = Math.max(PANEL_MARGIN, Math.min((window.innerWidth - rect.right) / zoom,
    viewportWidth - PANEL_MAX_WIDTH - PANEL_MARGIN))
  const width = Math.max(0, Math.min(PANEL_MAX_WIDTH, viewportWidth - right - PANEL_MARGIN))
  // The floor is clamped the same way the cap is, so a window too narrow for it
  // narrows the box instead of pushing it off the edge.
  const floor = Math.min(PANEL_MIN_WIDTH, width)
  return {
    right: right + 'px',
    minWidth: floor + 'px',
    maxWidth: width + 'px',
    top: (opensAbove ? top - PANEL_MARGIN : bottom + PANEL_MARGIN) + 'px',
    maxHeight: Math.min(PANEL_MAX_HEIGHT, opensAbove ? above : below),
    transform: opensAbove ? 'translateY(-100%)' : undefined,
  }
}

const CSS = `
.xd-points{position:relative;display:inline-flex;align-items:center;min-width:0}
.xd-points-btn{border:0;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:1;display:inline-flex;align-items:center;gap:5px;padding:4px 7px;border-radius:999px;cursor:pointer;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.xd-points-btn:hover{background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.12))}
.xd-points-mark{display:inline-block;width:6px;height:6px;flex:0 0 auto;border-radius:50%;background:var(--dsw-alias-state-success-primary,#4f9f7c)}
.xd-points-panel{position:fixed;z-index:1100;box-sizing:border-box;width:max-content;max-width:${PANEL_MAX_WIDTH}px;max-height:${PANEL_MAX_HEIGHT}px;overflow:auto;padding:8px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,#1c1d21);color:var(--dsw-alias-label-primary,#e8e8ea);box-shadow:0 8px 28px rgba(0,0,0,.28);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.25))}
.xd-points-table{width:100%;border-collapse:collapse;font-size:11px;line-height:1.4}
.xd-points-table th{text-align:left;font-weight:600;padding:4px 6px;color:var(--dsw-alias-label-tertiary,#8b8d93)}
.xd-points-table td{padding:4px 6px;vertical-align:top}
/* The row reuses the trigger's button, which is sized for a chip standing alone
   in the composer: its 12px type, 1px leading and 220px cap all fight the cell,
   and its padding would stack on the cell's and double the row's height. Those
   are restated for the table, so the row follows the popup's own type and a long
   account name is bounded by the cell instead of stretching the panel. */
.xd-points-table .xd-points-btn{font-size:inherit;line-height:inherit;padding:0;max-width:250px}
.xd-points-name{overflow:hidden;text-overflow:ellipsis}
.xd-points-enable{color:#4f9f7c;flex:none}
/* The selected row's name is a disabled button. The hosts disagree about how to
   dim one - PI-Desktop has a global button:disabled rule that fades it, DeepSeek
   Harness has none - so the fade is stated here and both read the same. */
.xd-points-table .xd-points-btn:disabled{opacity:.5}
/* A fixed green rather than the host's success token: that one resolves to a
   saturated #22c55e here, which reads brighter than the same dot in the
   PI-Desktop build of this plugin. The two panels are one product, so they carry
   one colour. */
.xd-points-dot{display:inline-block;width:6px;height:6px;margin-right:6px;border-radius:50%;background:#4f9f7c;vertical-align:middle}
.xd-points-row{cursor:pointer}
.xd-points-row:hover{background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.12))}
.xd-points-row.is-disabled{cursor:default}
.xd-points-packs{margin:2px 0 0;padding:0;list-style:none;color:var(--dsw-alias-label-tertiary,#8b8d93)}
.xd-points-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
.xd-points-refresh{border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#8b8d93);font:inherit;font-size:12px;padding:3px 8px;border-radius:999px;cursor:pointer}
.xd-points-refresh:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#e8e8ea)}
.xd-points-refresh:disabled{opacity:.5;cursor:default}
`

/**
 * Inject the readout's stylesheet once per document.
 *
 * Keyed on the tag's own data attribute so a plugin reload does not stack a
 * second copy, and guarded because the module is evaluated where a document may
 * not exist at all.
 */
function injectStyle(): void {
  if (typeof document === 'undefined') return
  const id = 'dsh-wtq-pool/composer-points.css'
  if (document.querySelector(`style[data-plugin-css="${id}"]`) !== null) return
  const tag = document.createElement('style')
  tag.dataset['plugin'] = 'dsh-wtq-pool'
  tag.dataset['pluginCss'] = id
  tag.textContent = CSS
  document.head.appendChild(tag)
}

injectStyle()

/**
 * The readout.
 *
 * Returns nothing at all - not a hidden node - while the switch is off or the
 * selected model is another plugin's. The row is shared, so the honest state is
 * to be absent from it.
 */
export function ComposerPoints({ directory }: ComposerProps): React.ReactElement | null {
  const t = (key: string): string => {
    const dict = typeof document !== 'undefined' && document.documentElement.lang.toLowerCase().startsWith('en')
      ? composerEn
      : composerZh
    return dict[key] ?? composerEn[key] ?? key
  }

  const subscribe = React.useCallback((listener: () => void) => directory.subscribe(listener), [directory])
  const getSelection = React.useCallback(() => directory.getSnapshot().current, [directory])
  const selection = React.useSyncExternalStore(subscribe, getSelection)
  const provider = selection?.provider ?? ''
  const model = selection?.model ?? ''
  const route = provider + '\n' + model
  const routeRef = React.useRef({ route })
  if (routeRef.current.route !== route) routeRef.current = { route }

  // Named `points`, not `document`: the dismissal effect below reads the DOM's
  // own `document`, and a state variable of that name would shadow it.
  const [points, setPoints] = React.useState<ComposerDocument | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [refreshing, setRefreshing] = React.useState(false)
  const [open, setOpen] = React.useState(false)
  // The account a stored-but-not-serving notice is about. A cooling account
  // recovers on its own, so without this the notice outlived the condition it
  // described and eventually contradicted the active dot beside it.
  const [errorFor, setErrorFor] = React.useState('')
  const [error, setError] = React.useState('')
  const rootRef = React.useRef<HTMLSpanElement | null>(null)
  const panelRef = React.useRef<HTMLDivElement | null>(null)
  const restartPollRef = React.useRef<() => void>(() => {})

  React.useEffect(() => {
    setPoints(null)
    if (provider === '' || model === '') return undefined
    let stopped = false
    let timer = 0
    let request = 0
    let startedAt: number | null = null
    let lastVisibleRefresh = 0
    // Re-armed rather than fixed-interval: the readout asks again quickly while
    // a balance of ours is still unread, and slowly once it has one - or once
    // the route turns out not to be ours, in which case there is nothing coming
    // and no reason to keep asking.
    const schedule = (retrySoon: boolean): void => {
      startedAt = retrySoon ? (startedAt ?? Date.now()) : null
      const warming = startedAt !== null && Date.now() - startedAt < WARMUP_WINDOW_MS
      window.clearTimeout(timer)
      timer = window.setTimeout(pull, warming ? WARMUP_INTERVAL_MS : REFRESH_INTERVAL_MS)
    }
    const pull = (): void => {
      const current = ++request
      invoke('xd.composerPoints', { provider, model })
        .then((next) => {
          if (stopped || current !== request) return
          // The chip is switched off in the panel: `show: false` alone cannot
          // say that, and the readout renders nothing while it stays off. Keep
          // the slow poll, though: the panel can switch it back on without a
          // route change, and stopping here for good left the chip hidden until
          // the user happened to pick another model.
          if (next.enabled === false) {
            setPoints(null)
            setOpen(false)
            schedule(next.ours === true && typeof next.contextWindow !== 'number')
            return
          }
          const shown = next.show === true ? next : null
          setPoints(shown)
          if (shown === null) setOpen(false)
          schedule(next.ours === true && (typeof next.contextWindow !== 'number'
            || next.show === true && typeof next.total !== 'number'))
        })
        .catch(() => {
          if (stopped || current !== request) return
          setPoints(null)
          setOpen(false)
          schedule(true)
        })
    }
    restartPollRef.current = () => { window.clearTimeout(timer); startedAt = null; pull() }
    const refreshWhenVisible = (): void => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastVisibleRefresh < 250) return
      lastVisibleRefresh = now
      restartPollRef.current()
    }
    window.addEventListener('focus', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    pull()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      window.removeEventListener('focus', refreshWhenVisible)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
      restartPollRef.current = () => {}
      if (routeRef.current.route === route) routeRef.current = { route }
    }
  }, [provider, model])
  // Dismissal follows the shell's own convention for an anchored popup: any
  // pointer landing outside both the trigger and the panel closes it, and so
  // does Escape.
  React.useEffect(() => {
    if (!open) return undefined
    const onPointer = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (rootRef.current?.contains(target) === true) return
      if (panelRef.current?.contains(target) === true) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    // The popup's position is read from the trigger's box once, when it opens,
    // and nothing re-reads it: a scroll or a resize moves the trigger out from
    // under a box that then hangs over whatever is there now. Closing is the
    // least code that keeps the popup anchored to something true.
    // Its own scrolling does not count. The panel scrolls once it has more rows
    // than fit (`max-height`), so every wheel turn inside it closed it: the one
    // control that exists to be read could not be read past the first screenful.
    const onViewport = (event: Event): void => {
      const target = event.target
      if (target instanceof Node && panelRef.current?.contains(target) === true) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey)
    // Captured, so a scroll inside any scrolling container counts: the trigger
    // moves with whichever one holds it.
    window.addEventListener('scroll', onViewport, true)
    window.addEventListener('resize', onViewport)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onViewport, true)
      window.removeEventListener('resize', onViewport)
    }
  }, [open])

  // A model change invalidates the popup's contents: it listed the accounts of
  // the route that was selected a moment ago.
  React.useEffect(() => {
    setOpen(false)
    setError('')
    setErrorFor('')
    setBusy(false)
    setRefreshing(false)
  }, [provider, model])

  // A cooling account recovers by itself, so the notice that named it has to go
  // when that account starts serving: it described a state that no longer holds,
  // and it is this popup's own marking that says so.
  React.useEffect(() => {
    if (errorFor === '') return
    const row = (points?.accounts ?? []).find((account) => account.id === errorFor)
    if (row?.active === true) {
      setError('')
      setErrorFor('')
    }
  }, [points, errorFor])

  if (points === null) return null
  const balance = balanceOf(points)

  const pickDisabled = (account: ComposerAccount): boolean => busy || (account.preferred && !account.needsModel)
  const pick = (account: ComposerAccount): void => {
    if (pickDisabled(account)) return
    const requestedRoute = routeRef.current
    setBusy(true)
    setError('')
    setErrorFor('')
    invoke('xd.composerPrefer', {
      provider,
      model,
      source: points.source ?? '',
      region: points.region ?? '',
      accountId: account.id,
    }).then((next) => {
      if (routeRef.current !== requestedRoute) return
      setBusy(false)
      // `saved` is the host's word for "the preference is stored and already in
      // force", so it is the one thing that separates a refusal from a snapshot
      // that merely went missing between the popup's read and this click.
      if (next.saved !== true) {
        setError(t('composer.refused'))
        return
      }
      const shown = next.show === true ? next : null
      if (shown === null && account.id !== '') {
        setError(t('composer.saved'))
        setErrorFor(account.id)
        return
      }
      setPoints(shown)
      restartPollRef.current()
      // `unavailable` means the choice was stored but the account cannot serve
      // yet - the pool skips a cooling, switched-off or reserve-held one - so
      // the marked row is still someone else and the click would look ignored
      // if the popup closed on it.
      if (next.unavailable === true) {
        setError(t('composer.unavailable'))
        setErrorFor(account.id)
        return
      }
      setOpen(false)
    }).catch((failure: unknown) => {
      if (routeRef.current !== requestedRoute) return
      setBusy(false)
      setError(failure instanceof Error ? failure.message : String(failure))
    })
  }

  const refresh = (): void => {
    if (refreshing || busy) return
    const requestedRoute = routeRef.current
    setRefreshing(true)
    setError('')
    invoke('xd.composerRefresh', { provider, model })
      .then((next) => {
        if (routeRef.current !== requestedRoute) return
        setRefreshing(false)
        if (next.show === true) setPoints(next)
        // The manual read is the freshest answer there is; re-arm the poll from
        // it so unread credits retry on the fast cadence instead of waiting out
        // the slow timer a settled answer set.
        restartPollRef.current()
      })
      .catch((failure: unknown) => {
        if (routeRef.current !== requestedRoute) return
        setRefreshing(false)
        setError(failure instanceof Error ? failure.message : String(failure))
      })
  }

  let accounts = Array.isArray(points.accounts) ? points.accounts : []
  const multi = accounts.length > 1
  const title = points.source === 'doubao-work' && multi ? t('composer.newChat') + ' · ' + t('composer.title') : t('composer.title')
  if (multi || accounts[0]?.preferred) {
    const automatic = points.automatic === true
    const previewNewChat = points.source === 'doubao-work' && automatic
    if (previewNewChat) accounts = accounts.map(account => ({ ...account, active: false }))
    const label = previewNewChat && points.label
      ? t('composer.automatic') + ' · ' + points.label : t('composer.automatic')
    accounts = [{ id: '', label, active: previewNewChat, preferred: automatic, total: automatic ? balance : undefined }, ...accounts]
  }
  const rect = open && rootRef.current !== null ? rootRef.current.getBoundingClientRect() : null

  return React.createElement('span', { className: 'xd-points', ref: rootRef },
    React.createElement('button', {
      type: 'button',
      className: 'xd-points-btn',
      title: multi ? title : t('composer.click'),
      'aria-expanded': open,
      onClick: () => {
        if (!open && points.source === 'doubao-work') restartPollRef.current()
        setOpen(!open)
      },
    },
      React.createElement('span', { className: 'xd-points-mark', 'aria-hidden': 'true' }),
      balance === undefined ? '—' : formatCredits(balance),
    ),
    // The composer seat is the containing block for fixed descendants while a
    // conversation is open - its `will-change: transform` is what keeps the
    // backdrop blur sampling the transcript - so a popup left inside it lands
    // hundreds of pixels below the fold and the trigger looks dead. In a new
    // conversation the seat carries no transform and the same popup works,
    // which is why only that phase worked. Portaled to the body, the fixed
    // coordinates are the viewport's again in both phases.
    open && rect !== null && typeof document !== 'undefined'
      ? createPortal(React.createElement('div', {
          className: 'xd-points-panel',
          ref: panelRef,
          role: 'dialog',
          'aria-label': title,
          style: positionStyle(rect),
        },
          React.createElement('div', { className: 'xd-points-bar' },
            React.createElement('span', null, title),
            React.createElement('button', {
              type: 'button',
              className: 'xd-points-refresh',
              disabled: refreshing || busy,
              onClick: refresh,
            }, refreshing ? t('composer.refreshing') : t('composer.refresh')),
          ),
          error === '' ? null : React.createElement('p', { role: 'alert' }, error),
          busy ? React.createElement('p', { role: 'status' }, t('composer.switching')) : null,
          React.createElement('table', { className: 'xd-points-table' },
            React.createElement('thead', null, React.createElement('tr', null,
              React.createElement('th', null, t('composer.account')),
              React.createElement('th', null, t('composer.balance')),
            )),
            React.createElement('tbody', null, accounts.map(account => React.createElement('tr', {
              key: account.id,
              className: 'xd-points-row' + (pickDisabled(account) ? ' is-disabled' : ''),
              onClick: () => pick(account),
            },
              React.createElement('td', null,
                account.active === true
                  ? React.createElement('span', { className: 'xd-points-dot', 'aria-hidden': 'true' })
                  : null,
                React.createElement('button', {
                  type: 'button',
                  className: 'xd-points-btn',
                  // The name is the row's identity and is bounded by the cell, so
                  // a long one is ellipsised rather than stretching the panel.
                  // The full value stays reachable on hover instead of being lost.
                  title: account.label ?? '',
                  'aria-current': account.preferred === true ? 'true' : undefined,
                  disabled: pickDisabled(account),
                },
                  React.createElement('span', { className: 'xd-points-name' }, account.label ?? '—'),
                  account.needsModel ? React.createElement('span', { className: 'xd-points-enable' }, t('composer.enable')) : null,
                ),
              ),
              React.createElement('td', null,
                typeof account.total === 'number' ? formatCredits(account.total) : (account.plan ?? '—'),
                points.source === 'qoder' && Array.isArray(account.packages)
                  ? React.createElement('ul', { className: 'xd-points-packs' }, account.packages.map((pack, index) =>
                      React.createElement('li', { key: index }, packageText(pack, t))))
                  : null,
              ),
            ))),
          ),
        ), document.body)
      : null,
  )
}
