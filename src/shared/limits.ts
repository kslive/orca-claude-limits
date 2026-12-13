import { tr } from './i18n.ts'
// Лимиты подписки Claude по заголовкам ответов Anthropic (`anthropic-ratelimit-unified-*`).
// Страница лимитов (/api/oauth/usage) долгоживущим токенам из `claude setup-token` закрыта (403: нет
// права user:profile), но каждый ответ /v1/messages, и успешный, и 429, несёт состояние окон: 5 часов,
// неделя и недельные лимиты отдельных моделей. Здесь только чистые функции: разбор заголовков, состояние
// аккаунта, вид для панели, значок и расписание проверок.
import { left, MINUTE, whenShort } from './format.ts'

export type Verdict = 'allowed' | 'allowed_warning' | 'rejected'

/** Одно окно лимита: занято в процентах, когда обнулится, что о нём сказал Anthropic. */
export type LimitWindow = { used: number | null; resetsAt: number | null; verdict: Verdict | null }

/** Окна по ключу из заголовка: «5h», «7d», «7d_oi» (недельный лимит модели) и другие «7d_*». */
export type Windows = Record<string, LimitWindow>

/** Последнее известное состояние лимитов аккаунта: из проверки воркера или из ответа в OMP. */
export type Snapshot = {
  at: number
  source: 'probe' | 'omp'
  httpStatus: number
  /** Можно ли работать прямо сейчас (`anthropic-ratelimit-unified-status`). */
  verdict: Verdict
  /** Какой лимит главный: five_hour, seven_day… */
  claim: string | null
  /** Когда обнулится главный лимит. */
  resetsAt: number | null
  windows: Windows
}

export type ProbeError = { at: number; kind: 'keychain' | 'auth' | 'network' | 'server'; text: string }

export type AccountState = 'ok' | 'warning' | 'limited' | 'reviving' | 'unknown' | 'error'

export type Account = {
  id: string
  label: string
  /** Серая пометка у названия. */
  note?: string
  /** Local Keychain reference. Never include a token in the profile configuration. */
  keychain: { service: string; account: string }
}

/** Что воркер помнит об аккаунте между перезапусками (orca.storage). */
export type AccountMemory = {
  snapshot: Snapshot | null
  /** Когда воркер сам проверял аккаунт в последний раз (удачно или нет). */
  probedAt: number | null
  error: ProbeError | null
  /** OMP поймал ошибку лимита: аккаунт надо проверить, чтобы узнать точное время обнуления. */
  nudgeAt: number | null
  /** Обнуление, о котором уже было уведомление «снова в строю». */
  notifiedFor: number | null
}

export type AccountView = {
  id: string
  label: string
  note: string | null
  state: AccountState
  /** «недельный лимит», «лимит 5 часов» — почему аккаунт стоит. */
  reason: string | null
  reasonKey?: string | null
  /** Когда аккаунт снова сможет работать. */
  revivesAt: number | null
  weekly: LimitWindow | null
  session: LimitWindow | null
  /** Недельные лимиты отдельных моделей. */
  models: { id: string; label: string; window: LimitWindow }[]
  checkedAt: number | null
  source: 'probe' | 'omp' | null
  /** Последняя ошибка проверки, если она новее данных. */
  error: string | null
  checking: boolean
}

export type LimitsView = {
  setup?: 'missing' | 'invalid'
  accounts: AccountView[]
  /** Как часто воркер сам проверяет аккаунты; null — только вручную. */
  everyMin: number | null
  probing: boolean
  /** Самые свежие данные среди аккаунтов. */
  updatedAt: number | null
}

const PREFIX = 'anthropic-ratelimit-unified-'
const WINDOW_HEADER = /^(5h|7d(?:_[a-z0-9]+)?)-(utilization|reset|status)$/
/** Перед проверкой после обнуления: часы Anthropic и Мака могут чуть расходиться. */
export const REVIVAL_GRACE_MS = 20_000
/** Если после обнуления Anthropic всё ещё отказывает, проверять не чаще этого. */
export const REVIVAL_RETRY_MS = 2 * MINUTE
/** OMP сообщил об ошибке лимита: проверить не чаще этого. */
export const NUDGE_GAP_MS = MINUTE

const verdictOf = (value: string | undefined): Verdict | null =>
  value === 'allowed' || value === 'allowed_warning' || value === 'rejected' ? value : null

const finite = (value: string | undefined): number | null => {
  if (value === undefined || value.trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** Секунды эпохи из заголовка → мс; 0 и мусор → null. */
const epochMs = (value: string | undefined): number | null => {
  const n = finite(value)
  return n !== null && n > 0 ? n * 1000 : null
}

/** Заголовки ответа (ключи в нижнем регистре) → состояние лимитов; null, если Anthropic их не прислал. */
export function parseHeaders(headers: Record<string, string>, httpStatus: number, at: number, source: Snapshot['source']): Snapshot | null {
  const verdict = verdictOf(headers[`${PREFIX}status`])
  if (!verdict) return null
  const windows: Windows = {}
  for (const [key, value] of Object.entries(headers)) {
    if (!key.startsWith(PREFIX)) continue
    const match = WINDOW_HEADER.exec(key.slice(PREFIX.length))
    if (!match) continue
    const [, id, field] = match
    const window = (windows[id] ??= { used: null, resetsAt: null, verdict: null })
    if (field === 'utilization') {
      const fraction = finite(value)
      window.used = fraction === null ? null : Math.max(0, Math.min(100, Math.round(fraction * 1000) / 10))
    } else if (field === 'reset') window.resetsAt = epochMs(value)
    else window.verdict = verdictOf(value)
  }
  return {
    at,
    source,
    httpStatus,
    verdict,
    claim: headers[`${PREFIX}representative-claim`] || null,
    resetsAt: epochMs(headers[`${PREFIX}reset`]),
    windows
  }
}

/** Новее по времени; при равенстве — проверка воркера. */
export function newer(a: Snapshot | null, b: Snapshot | null): Snapshot | null {
  if (!a) return b
  if (!b) return a
  return b.at > a.at || (b.at === a.at && b.source === 'probe') ? b : a
}

/** Когда аккаунт, получивший отказ, снова сможет работать: позднейшее обнуление среди отказавших общих
 *  окон (5 ч, неделя), иначе главный лимит из заголовка. */
export function revivalTime(snapshot: Snapshot): number | null {
  if (snapshot.verdict !== 'rejected') return null
  const blocked = ['5h', '7d']
    .map((id) => snapshot.windows[id])
    .filter((w): w is LimitWindow => w?.verdict === 'rejected' && w.resetsAt !== null)
    .map((w) => w.resetsAt as number)
  return blocked.length ? Math.max(...blocked) : snapshot.resetsAt
}

const CLAIMS: Record<string, string> = {
  get five_hour() { return tr('лимит 5 часов') },
  get seven_day() { return tr('недельный лимит') },
  get seven_day_opus() { return tr('недельный лимит Opus') },
  get seven_day_sonnet() { return tr('недельный лимит Sonnet') }
}

/** «недельный лимит», «лимит 5 часов» — почему аккаунт получил отказ. */
function claimKey(snapshot: Snapshot): string | null {
  if (snapshot.claim && Object.hasOwn(CLAIMS, snapshot.claim)) return snapshot.claim
  if (snapshot.windows['7d']?.verdict === 'rejected') return 'seven_day'
  if (snapshot.windows['5h']?.verdict === 'rejected') return 'five_hour'
  return null
}

export function limitReason(snapshot: Snapshot): string {
  const key = claimKey(snapshot)
  return key ? CLAIMS[key] : tr('лимит')
}

// Render the reason in the frame's current language, even before the next
// worker event. Older account views only carry a formatted reason.
export function accountReason(view: Pick<AccountView, 'reason' | 'reasonKey'>): string {
  if (view.reasonKey === undefined) return view.reason ?? tr('лимит')
  return view.reasonKey && Object.hasOwn(CLAIMS, view.reasonKey) ? CLAIMS[view.reasonKey] : tr('лимит')
}

/** «7d_oi» → недельный лимит Fable (так его подписывает OMP), прочие «7d_x» — по имени. */
function modelLabel(id: string): string {
  const name = id.slice(3)
  return name === 'oi' ? 'Fable' : name.charAt(0).toUpperCase() + name.slice(1)
}

/** Окно, обнулившееся после снимка, показывается пустым: его проценты устарели. */
function current(window: LimitWindow | undefined, snapshotAt: number, now: number): LimitWindow | null {
  if (!window) return null
  if (window.resetsAt !== null && window.resetsAt <= now && snapshotAt < window.resetsAt) return { used: 0, resetsAt: null, verdict: null }
  return window
}

export function accountView(account: Account, memory: AccountMemory | undefined, checking: boolean, now = Date.now()): AccountView {
  const snapshot = memory?.snapshot ?? null
  const error = memory?.error && (!snapshot || memory.error.at > snapshot.at) ? memory.error.text : null
  const base = { id: account.id, label: account.label, note: account.note ?? null, checking, error }
  if (!snapshot) {
    return { ...base, state: error ? 'error' : 'unknown', reason: null, revivesAt: null, weekly: null, session: null, models: [], checkedAt: null, source: null }
  }
  const revivesAt = revivalTime(snapshot)
  const state: AccountState =
    snapshot.verdict === 'rejected'
      ? revivesAt !== null && revivesAt <= now
        ? 'reviving'
        : 'limited'
      : snapshot.verdict === 'allowed_warning'
        ? 'warning'
        : 'ok'
  const models = Object.keys(snapshot.windows)
    .filter((id) => id.startsWith('7d_'))
    .sort()
    .flatMap((id) => {
      const window = current(snapshot.windows[id], snapshot.at, now)
      return window ? [{ id, label: modelLabel(id), window }] : []
    })
  return {
    ...base,
    state,
    reason: snapshot.verdict === 'rejected' ? limitReason(snapshot) : null,
    reasonKey: snapshot.verdict === 'rejected' ? claimKey(snapshot) : null,
    revivesAt,
    weekly: current(snapshot.windows['7d'], snapshot.at, now),
    session: current(snapshot.windows['5h'], snapshot.at, now),
    models,
    checkedAt: snapshot.at,
    source: snapshot.source
  }
}

/** Ближайшее «оживление» среди стоящих аккаунтов. */
export function nextRevival(view: LimitsView, now = Date.now()): AccountView | null {
  return view.accounts
    .filter((a) => a.state === 'limited' && a.revivesAt !== null && a.revivesAt > now)
    .reduce<AccountView | null>((best, a) => (!best || (a.revivesAt as number) < (best.revivesAt as number) ? a : best), null)
}

/** Тон как у значков других плагинов: обычный, красный — только когда не работает ни один аккаунт. */
export type StatusItem = { text: string; tone: 'neutral' | 'danger'; tooltip: string }

/** Orca принимает подсказку значка не длиннее 256 символов и иначе не обновляет значок совсем. */
const TOOLTIP_MAX = 256

/** Строка аккаунта в подсказке значка, коротко: три аккаунта и подсказка о щелчке влезают в 256 символов. */
function tooltipLine(a: AccountView, now: number): string {
  switch (a.state) {
    case 'limited':
      return a.revivesAt === null
        ? tr('{0} — {1}, время обнуления неизвестно', a.label, a.reason)
        : tr('{0} — {1} до {2} ({3})', a.label, a.reason, whenShort(a.revivesAt, now), left(a.revivesAt - now))
    case 'reviving':
      return tr('{0} — лимит обнулился, проверяю', a.label)
    case 'ok':
    case 'warning': {
      const week = a.weekly?.used
      return tr('{0} — работает{1}', a.label, week === null || week === undefined ? '' : tr(', неделя {0}%', Math.round(week)))
    }
    case 'error':
      return `${a.label} — ${a.error ?? tr('ошибка проверки')}`
    default:
      return tr('{0} — ещё не проверен', a.label)
  }
}

/** Значок в строке состояния: «Claude 1/3 · 12 ч 4 мин» — сколько аккаунтов работает и когда оживёт ближайший. */
export function statusItem(view: LimitsView, now = Date.now()): StatusItem {
  if (view.setup) return { text: 'Claude', tone: 'neutral', tooltip: tr('Настройте профили Claude в accounts.json') }
  const total = view.accounts.length
  const alive = view.accounts.filter((a) => a.state === 'ok' || a.state === 'warning').length
  const known = view.accounts.some((a) => a.state !== 'unknown')
  const next = nextRevival(view, now)
  const text = !known ? 'Claude …' : `Claude ${alive}/${total}${next ? ` · ${left((next.revivesAt as number) - now)}` : ''}`
  const tone: StatusItem['tone'] = known && alive === 0 ? 'danger' : 'neutral'
  const lines = view.accounts.map((a) => tooltipLine(a, now))
  const hint = tr('Нажмите, чтобы открыть панель.')
  let tooltip = [...lines, hint].join('\n')
  while (tooltip.length > TOOLTIP_MAX && lines.length > 1) {
    lines.pop()
    tooltip = [...lines, hint].join('\n')
  }
  return { text, tone, tooltip: tooltip.length > TOOLTIP_MAX ? `${tooltip.slice(0, TOOLTIP_MAX - 1)}…` : tooltip }
}

export type ProbeReason = 'first' | 'revival' | 'reset' | 'nudge' | 'periodic'

/** Без данных (первый запуск, ошибка) пробуем снова не чаще этого. */
export const RETRY_EMPTY_MS = 5 * MINUTE

/** Пора ли воркеру проверить аккаунт сам и зачем. Сам — только когда без этого данные врут: первый
 *  запуск, обнуление лимита прошло, OMP поймал отказ, или подошёл срок регулярной проверки (everyMs;
 *  null — регулярных нет, только кнопка «Обновить» и проверка сразу после обнуления). */
export function probeDue(memory: AccountMemory | undefined, now: number, everyMs: number | null): ProbeReason | null {
  const snapshot = memory?.snapshot ?? null
  const probedAt = memory?.probedAt ?? null
  if (!snapshot) return probedAt === null || now - probedAt >= RETRY_EMPTY_MS ? 'first' : null
  const lastTry = probedAt ?? 0
  const revivesAt = revivalTime(snapshot)
  if (revivesAt !== null && now >= revivesAt + REVIVAL_GRACE_MS) {
    if (lastTry < revivesAt + REVIVAL_GRACE_MS || now - lastTry >= REVIVAL_RETRY_MS) return 'revival'
    return null
  }
  const weekReset = snapshot.windows['7d']?.resetsAt ?? null
  if (snapshot.verdict !== 'rejected' && weekReset !== null && snapshot.at < weekReset && now >= weekReset + REVIVAL_GRACE_MS && lastTry < weekReset + REVIVAL_GRACE_MS) {
    return 'reset'
  }
  const nudgeAt = memory?.nudgeAt ?? null
  if (nudgeAt !== null && nudgeAt > Math.max(lastTry, snapshot.at) && now - lastTry >= NUDGE_GAP_MS) return 'nudge'
  if (everyMs !== null && now - Math.max(lastTry, snapshot.at) >= everyMs) return 'periodic'
  return null
}
