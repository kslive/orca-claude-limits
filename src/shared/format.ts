// Время для людей: сколько осталось до обнуления лимита и когда именно. Общее у воркера (значок,
// подсказка, уведомления) и панели.

const timeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })
const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' })
/** «оживёт в субботу» — день недели в винительном падеже. */
const WEEKDAY_IN = ['в воскресенье', 'в понедельник', 'во вторник', 'в среду', 'в четверг', 'в пятницу', 'в субботу']
const WEEKDAY_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']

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
  if (days === 0) return `сегодня в ${time}`
  if (days === 1) return `завтра в ${time}`
  if (days === -1) return `вчера в ${time}`
  if (days > 1 && days < 7) return `${WEEKDAY_IN[new Date(ms).getDay()]} в ${time}`
  return `${dateFmt.format(ms).replace('.', '')} в ${time}`
}

/** Коротко для подсказки значка: «22:40», «завтра 09:00», «вс 07:00», «20 дек 07:00». */
export function whenShort(ms: number, now = Date.now()): string {
  const days = daysBetween(now, ms)
  const time = timeFmt.format(ms)
  if (days === 0) return time
  if (days === 1) return `завтра ${time}`
  if (days > 1 && days < 7) return `${WEEKDAY_SHORT[new Date(ms).getDay()]} ${time}`
  return `${dateFmt.format(ms).replace('.', '')} ${time}`
}

/** Сколько осталось: «2 д 10 ч», «12 ч 4 мин», «45 мин», «меньше минуты». Минуты не округляются вверх:
 *  счёт идёт как на часах обратного отсчёта. */
export function left(ms: number): string {
  if (ms < MINUTE) return 'меньше минуты'
  const minutes = Math.floor(ms / MINUTE)
  const d = Math.floor(minutes / 1440)
  const h = Math.floor((minutes % 1440) / 60)
  const m = minutes % 60
  if (d > 0) return h ? `${d} д ${h} ч` : `${d} д`
  if (h > 0) return m ? `${h} ч ${m} мин` : `${h} ч`
  return `${m} мин`
}

/** Две старшие части обратного отсчёта для крупного числа: «2 д 10 ч», «11 ч 07 мин», «6 мин 21 с». */
export function countdown(ms: number): { n: string; unit: string }[] {
  const total = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(total / 86_400)
  const h = Math.floor((total % 86_400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (d > 0) return [{ n: String(d), unit: 'д' }, { n: String(h), unit: 'ч' }]
  if (h > 0) return [{ n: String(h), unit: 'ч' }, { n: pad(m), unit: 'мин' }]
  return [{ n: String(m), unit: 'мин' }, { n: pad(s), unit: 'с' }]
}

/** «только что», «5 мин назад», «2 ч назад», «вчера в 23:10». */
export function ago(ms: number | null, now = Date.now()): string {
  if (ms === null) return ''
  const seconds = Math.max(0, Math.round((now - ms) / 1000))
  if (seconds < 45) return 'только что'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} мин назад`
  const hours = Math.round(minutes / 60)
  if (hours < 12) return `${hours} ч назад`
  return at(ms, now)
}
