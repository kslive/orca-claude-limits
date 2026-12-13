import { tr, language } from './i18n.ts'
// Время для людей: сколько осталось до обнуления лимита и когда именно. Общее у воркера (значок,
// подсказка, уведомления) и панели.

const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const dates = {
  ru: new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' }),
  en: new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short' })
}
/** «оживёт в субботу» — день недели в винительном падеже. */
const weekdays = () => [tr('в воскресенье'), tr('в понедельник'), tr('во вторник'), tr('в среду'), tr('в четверг'), tr('в пятницу'), tr('в субботу')]
const shortDays = () => [tr('вс'), tr('пн'), tr('вт'), tr('ср'), tr('чт'), tr('пт'), tr('сб')]

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

const dayStart = (ms: number) => {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** Разница в календарных днях; округление гасит переход на летнее время. */
function daysBetween(from: number, to: number): number {
  return Math.round((dayStart(to) - dayStart(from)) / DAY)
}

/** «сегодня в 22:40», «завтра в 09:00», «в субботу в 12:00», «20 дек в 07:00». */
export function at(ms: number, now = Date.now()): string {
  const days = daysBetween(now, ms)
  const time = timeFmt.format(ms)
  if (days === 0) return tr('сегодня в {0}', time)
  if (days === 1) return tr('завтра в {0}', time)
  if (days === -1) return tr('вчера в {0}', time)
  if (days > 1 && days < 7) return tr('{0} в {1}', weekdays()[new Date(ms).getDay()], time)
  return tr('{0} в {1}', dates[language()].format(ms).replace('.', ''), time)
}

/** Коротко для подсказки значка: «22:40», «завтра 09:00», «вс 07:00», «20 дек 07:00». */
export function whenShort(ms: number, now = Date.now()): string {
  const days = daysBetween(now, ms)
  const time = timeFmt.format(ms)
  if (days === 0) return time
  if (days === 1) return tr('завтра {0}', time)
  if (days > 1 && days < 7) return `${shortDays()[new Date(ms).getDay()]} ${time}`
  return `${dates[language()].format(ms).replace('.', '')} ${time}`
}

/** Сколько осталось: «2 д 10 ч», «12 ч 4 мин», «45 мин», «меньше минуты». Минуты не округляются вверх:
 *  счёт идёт как на часах обратного отсчёта. */
export function left(ms: number): string {
  if (ms < MINUTE) return tr('меньше минуты')
  const minutes = Math.floor(ms / MINUTE)
  const d = Math.floor(minutes / 1440)
  const h = Math.floor((minutes % 1440) / 60)
  const m = minutes % 60
  if (d > 0) return h ? tr('{0} д {1} ч', d, h) : tr('{0} д', d)
  if (h > 0) return m ? tr('{0} ч {1} мин', h, m) : tr('{0} ч', h)
  return tr('{0} мин', m)
}

/** Две старшие части обратного отсчёта для крупного числа: «2 д 10 ч», «11 ч 07 мин», «6 мин 21 с». */
export function countdown(ms: number): { n: string; unit: string }[] {
  const total = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(total / 86_400)
  const h = Math.floor((total % 86_400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (d > 0) return [{ n: String(d), unit: tr('д') }, { n: String(h), unit: tr('ч') }]
  if (h > 0) return [{ n: String(h), unit: tr('ч') }, { n: pad(m), unit: tr('мин') }]
  return [{ n: String(m), unit: tr('мин') }, { n: pad(s), unit: tr('с') }]
}

/** «только что», «5 мин назад», «2 ч назад», «вчера в 23:10». */
export function ago(ms: number | null, now = Date.now()): string {
  if (ms === null) return ''
  const seconds = Math.max(0, Math.round((now - ms) / 1000))
  if (seconds < 45) return tr('только что')
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return tr('{0} мин назад', minutes)
  const hours = Math.round(minutes / 60)
  if (hours < 12) return tr('{0} ч назад', hours)
  return at(ms, now)
}
