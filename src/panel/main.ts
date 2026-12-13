import { connectPanelLanguage, languagePicker } from './locale-panel.ts'
import { tr } from '../shared/i18n.ts'
// Панель «Лимиты Claude» справа: кто из Claude оживёт ближайшим и через сколько, состояние каждого.
// Данные даёт воркер (`limits.get`, `limits.refresh`) и присылает при каждом изменении (`limits.changed`);
// сроки панель досчитывает сама раз в секунду.
import { ago, at, countdown, left, whenShort } from '../shared/format.ts'
import { accountReason, nextRevival, type AccountState, type AccountView, type LimitsView, type LimitWindow } from '../shared/limits.ts'
import { applyGeometry, bar, dot, esc, groupHeader, ico, sk, spinner, srOnly, type Tone } from './ui/orca-ui.ts'

// Иконки Lucide — те же, что рисует Orca.
const ICONS = {
  refresh:
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  hourglass:
    '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/>'
} as const
const svg = (name: keyof typeof ICONS) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`

/** Панель сама проверяет аккаунты при открытии, если данным больше этого. */
const STALE_MS = 10 * 60_000

const app = document.getElementById('app') as HTMLElement
let view: LimitsView | null = null
let failure: string | null = null
let refreshing = false

// Палитра как у остальных плагинов: зелёный — работает, синий — ждём и проверяем, красный — упёрся в лимит.
// Жёлтого нет: «почти лимит» видно по проценту.
const TONE: Record<AccountState, Tone> = {
  ok: 'success',
  warning: 'success',
  limited: 'danger',
  reviving: 'accent',
  error: 'danger',
  unknown: 'muted'
}

const pct = (window: LimitWindow | null) => (window?.used === null || window?.used === undefined ? null : Math.round(window.used))
const isAlive = (a: AccountView) => a.state === 'ok' || a.state === 'warning'

/** Обнуление наступило, а проверка воркера ещё не пришла: показываем «проверяю» сразу, без ожидания. */
function atNow(current: LimitsView, now: number): LimitsView {
  return {
    ...current,
    accounts: current.accounts.map((a) => (a.state === 'limited' && a.revivesAt !== null && a.revivesAt <= now ? { ...a, state: 'reviving' } : a))
  }
}

/** Крупное число: «11 ч 07 мин», меньше часа — «6 мин 21 с». */
const bigLeft = (ms: number) =>
  countdown(ms)
    .map((part) => `${esc(part.n)}<small>${esc(part.unit)}</small>`)
    .join('')

// ── шапка ──────────────────────────────────────────────────────────────────────────────────

function headHtml(v: LimitsView | null): string {
  const accounts = v?.accounts ?? []
  const alive = accounts.filter(isAlive).length
  const [tone, text]: [Tone, string] = !v
    ? failure
      ? ['danger', tr('нет связи с воркером')]
      : ['muted', tr('жду данные')]
    : v.setup
      ? ['muted', tr('настройка')]
    : !accounts.some((a) => a.state !== 'unknown')
      ? ['muted', tr('проверяю')]
      : alive === accounts.length
        ? ['success', tr('все доступны')]
        : alive === 0
          ? ['danger', tr('все на лимите')]
          : ['success', tr('доступно {0} из {1}', alive, accounts.length)]
  const busy = refreshing || Boolean(v?.probing)
  return (
    `<header class="head"><div class="title"><h1>${tr('Лимиты Claude')}</h1><span class="sub">· OMP</span>${languagePicker(true)}` +
    `<button type="button" class="icon-btn${busy ? ' spin' : ''}" data-act="refresh"${v?.setup ? ' disabled' : ''} title="${tr('Проверить все аккаунты сейчас')}" aria-label="${tr('Проверить все аккаунты сейчас')}"${busy ? ' aria-busy="true"' : ''}>${svg('refresh')}</button></div>` +
    `<span class="status" role="status">${dot(tone)}<span>${esc(text)}</span></span></header>`
  )
}

// ── строка-герой ───────────────────────────────────────────────────────────────────────────

function heroHtml(v: LimitsView | null, now: number): string {
  if (!v) return `<section class="hero"><div class="hero-top"><span class="main">${sk('w50')}${sk('w70')}</span></div>${srOnly(tr('Загружаю лимиты'))}</section>`
  const top = (tone: Tone, name: string, dim: string, facts: string, big: string, cap: string) =>
    `<section class="hero"><div class="hero-top">${dot(tone)}<span class="main"><span class="title-line"><span class="name">${esc(name)}</span><span class="dim">${esc(dim)}</span></span><span class="facts">${facts}</span></span><span class="big-num">${big}<span class="cap">${esc(cap)}</span></span></div></section>`
  if (v.setup) return top('muted', v.setup === 'invalid' ? tr('Проверьте accounts.json') : tr('Добавьте профиль Claude'), '',
    tr('Скопируйте accounts.example.json из плагина в ~/.config/orca-claude-limits/accounts.json. Укажите имена записей связки ключей и перезапустите плагин. Токены в файл не вставляйте.'), '', '')
  const next = nextRevival(v, now)
  if (next && next.revivesAt !== null) {
    const after = v.accounts
      .filter((a) => a !== next && a.state === 'limited' && a.revivesAt !== null && a.revivesAt > now)
      .sort((a, b) => (a.revivesAt as number) - (b.revivesAt as number))[0]
    const facts = [esc(accountReason(next)), after?.revivesAt ? tr('следом {0} {1}', esc(after.label), esc(at(after.revivesAt, now))) : ''].filter(Boolean).join(' · ')
    return top('accent', next.label, tr('сброс {0}', at(next.revivesAt, now)), facts, `<b data-count="${next.revivesAt}">${bigLeft(next.revivesAt - now)}</b>`, tr('до обнуления'))
  }
  const reviving = v.accounts.find((a) => a.state === 'reviving')
  if (reviving) return top('accent', reviving.label, tr('лимит обнулился'), tr('проверяю, принимает ли Anthropic запросы'), `<b>${spinner()}</b>`, tr('проверка'))
  const alive = v.accounts.filter(isAlive)
  if (alive.length === 0) {
    const reason = v.accounts.some((a) => a.error) ? tr('проверка не удалась — подробности ниже') : tr('аккаунты ещё не проверены')
    return top('muted', 'Claude', '', esc(reason), '<b>—</b>', '')
  }
  const busiest = alive.reduce((a, b) => ((pct(b.weekly) ?? 0) > (pct(a.weekly) ?? 0) ? b : a))
  const week = pct(busiest.weekly)
  const reset = busiest.weekly?.resetsAt
  const facts = week === null ? tr('Лимиты не исчерпаны') : tr('Максимум за неделю у профиля «{0}» — {1}%{2}', esc(busiest.label), week, reset ? tr(', сброс {0}', esc(at(reset, now))) : '')
  return top('success', tr('Все доступны'), '', facts, `<b>${alive.length}<small>${tr('из {0}', v.accounts.length)}</small></b>`, tr('работают'))
}

// ── аккаунты ───────────────────────────────────────────────────────────────────────────────

function stateLine(a: AccountView, now: number): string {
  const session = pct(a.session)
  const week = a.weekly?.resetsAt ? tr('сброс недели {0}', esc(whenShort(a.weekly.resetsAt, now))) : ''
  const parts: string[] = []
  switch (a.state) {
    case 'limited':
      parts.push(`<span class="t-danger">${esc(accountReason(a))}</span>`, a.revivesAt === null ? tr('время обнуления неизвестно') : tr('сброс {0}', esc(at(a.revivesAt, now))))
      break
    case 'reviving':
      parts.push(`<span class="t-accent">${tr('лимит обнулился')}</span>`, tr('проверяю'))
      break
    case 'ok':
    case 'warning':
      parts.push(a.state === 'warning' ? tr('почти лимит') : tr('работает'), session === null ? '' : tr('за 5 ч {0}%', session), week)
      break
    case 'error':
      parts.push(`<span class="t-danger">${esc(a.error ?? tr('проверка не удалась'))}</span>`)
      break
    default:
      parts.push(a.checking ? tr('проверяю…') : tr('ещё не проверен'))
  }
  if (a.error && a.state !== 'error') parts.push(tr('не проверить: {0}', esc(a.error)))
  return parts.filter(Boolean).join(' · ')
}

function accountRow(a: AccountView, now: number): string {
  const number = a.label.match(/\d{1,2}$/)?.[0] ?? Array.from(a.label)[0]?.toUpperCase() ?? '·'
  const icon = a.checking && a.state === 'unknown' ? ico(spinner(), 'muted') : ico(esc(number), TONE[a.state])
  const due =
    a.state === 'limited' && a.revivesAt !== null
      ? `<span class="due">${svg('hourglass')}<span data-until="${a.revivesAt}">${tr('через {0}', esc(left(a.revivesAt - now)))}</span></span>`
      : ''
  const week = pct(a.weekly)
  const meter =
    week === null
      ? ''
      : `${bar(week, a.weekly?.verdict === 'rejected' || week >= 100 ? 'danger' : 'accent')}<span class="val">${week}%</span>`
  const title = a.checkedAt === null ? '' : ` title="${esc(`${a.source === 'omp' ? tr('Данные из OMP') : tr('Проверка')} ${ago(a.checkedAt, now)}`)}"`
  return (
    `<div class="row tall"${title}>${icon}<span class="main"><span class="acct-line"><span class="name strong">${esc(a.label)}</span>` +
    `${a.note ? `<span class="dim">${esc(a.note)}</span>` : ''}${due}</span><span class="line">${stateLine(a, now)}</span></span>${meter}</div>`
  )
}

function accountsHtml(v: LimitsView | null, now: number): string {
  if (v?.setup) return ''
  if (!v) {
    const skeleton = `<div class="row tall">${ico('')}<span class="main">${sk('w40')}${sk('w70')}</span></div>`
    return `<section class="section">${groupHeader(tr('Аккаунты'))}${skeleton.repeat(3)}</section>`
  }
  return `<section class="section">${groupHeader(tr('Аккаунты'), { count: v.accounts.length, right: tr('неделя') })}${v.accounts.map((a) => accountRow(a, now)).join('')}</section>`
}

// ── подвал ─────────────────────────────────────────────────────────────────────────────────

function footHtml(v: LimitsView | null, now: number): string {
  if (!v) return `<footer class="foot"><span class="when"><span>${esc(failure ?? '')}</span></span></footer>`
  if (v.setup) return ''
  const status =
    refreshing || v.probing
      ? `${spinner()}<span>${tr('Проверяю аккаунты…')}</span>`
      : v.updatedAt === null
        ? `<span>${tr('Данных ещё нет')}</span>`
        : `<i class="beat${now - v.updatedAt > STALE_MS ? ' stale' : ''}"></i><span data-ago="${v.updatedAt}">${tr('Обновлено {0}', esc(ago(v.updatedAt, now)))}</span>`
  return `<footer class="foot"><span class="when">${status}</span><span class="every">${esc(v.everyMin === null ? tr('вручную') : tr('каждые {0} мин', v.everyMin))}</span></footer>`
}

// ── отрисовка ──────────────────────────────────────────────────────────────────────────────

let calmTimer: ReturnType<typeof setTimeout> | undefined

function render(): void {
  const now = Date.now()
  const v = view && atNow(view, now)
  app.classList.toggle('setup', Boolean(v?.setup))
  const calm = app.classList.contains('calm')
  app.innerHTML = headHtml(v) + heroHtml(v, now) + accountsHtml(v, now) + footHtml(v, now)
  // Первый показ: полоски вырастают из нуля. Дальше перерисовка ставит ширину сразу, без повторного роста.
  if (calm) {
    app.querySelectorAll<HTMLElement>('[data-w]').forEach((el) => {
      el.style.width = `${el.dataset.w}%`
    })
  } else applyGeometry(app)
  if (v && !calm) calmTimer ??= setTimeout(() => app.classList.add('calm'), 900)
}

/** Раз в секунду: сроки и «обновлено N мин назад» без перерисовки строк. */
function tick(): void {
  const now = Date.now()
  let expired = false
  app.querySelectorAll<HTMLElement>('[data-count]').forEach((el) => {
    const target = Number(el.dataset.count)
    if (target <= now) expired = true
    else el.innerHTML = bigLeft(target - now)
  })
  app.querySelectorAll<HTMLElement>('[data-until]').forEach((el) => {
    const target = Number(el.dataset.until)
    if (target <= now) expired = true
    else el.textContent = tr('через {0}', left(target - now))
  })
  app.querySelectorAll<HTMLElement>('[data-ago]').forEach((el) => {
    el.textContent = tr('Обновлено {0}', ago(Number(el.dataset.ago), now))
  })
  // Обнуление наступило: перерисовать сразу, не дожидаясь проверки воркера.
  if (expired) render()
}

function show(next: LimitsView): void {
  view = next
  failure = null
  render()
}

function refresh(): void {
  if (refreshing) return
  refreshing = true
  render()
  orca.plugin
    .request('limits.refresh', undefined, { timeoutMs: 90_000 })
    .then(show)
    .catch((error: unknown) => {
      failure = error instanceof Error ? error.message : String(error)
    })
    .finally(() => {
      refreshing = false
      render()
    })
}

app.addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('[data-act="refresh"]')) refresh()
})

connectPanelLanguage(render, { ru: 'Лимиты Claude', en: 'Claude Limits' })
orca.plugin.on('limits.changed', show)
orca.plugin
  .request('limits.get')
  .then((first) => {
    show(first)
    if (!first.setup && !first.probing && (first.updatedAt === null || Date.now() - first.updatedAt > STALE_MS)) refresh()
  })
  .catch((error: unknown) => {
    failure = error instanceof Error ? error.message : String(error)
    render()
  })

// Скрытая панель не тикает; раз в минуту полная перерисовка обновляет «завтра в …» и подписи.
let ticks = 0
setInterval(() => {
  if (document.hidden) return
  if (++ticks % 60 === 0) render()
  else tick()
}, 1000)

render()
