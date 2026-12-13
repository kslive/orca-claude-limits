// Контракт панели «Лимиты Claude» и воркера.
import type { LimitsView } from './limits.ts'

declare module 'orca' {
  interface PluginRequests {
    /** Что известно сейчас, без новых проверок. */
    'limits.get': { output: LimitsView }
    /** Проверить все аккаунты сейчас (кнопка «Обновить») и вернуть свежий вид. */
    'limits.refresh': { output: LimitsView }
  }
  interface PluginPanelEvents {
    /** Воркер шлёт его, когда меняются данные, начинается или заканчивается проверка. */
    'limits.changed': LimitsView
  }
}
