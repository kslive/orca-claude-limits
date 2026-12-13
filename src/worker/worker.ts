import { connectWorkerLanguage } from '../shared/locale-worker.ts'
import { tr } from '../shared/i18n.ts'
// The profile list is local to this Mac. The worker keeps tokens out of plugin storage.
import { installedKey } from '../installed-key.ts'
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, watch, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { loadProfiles } from './profiles.ts'
import { MINUTE } from '../shared/format.ts'
import {
  accountView,
  limitReason,
  newer,
  parseHeaders,
  probeDue,
  statusItem,
  type Account,
  type AccountMemory,
  type LimitsView,
  type ProbeError,
  type Snapshot
} from '../shared/limits.ts'

declare global {
  namespace NodeJS {
    interface Process {
      /** Electron: папка Resources приложения Orca; в ней лежит CLI `bin/orca`. */
      resourcesPath?: string
    }
  }
}

const PANEL_ID = 'main'
const STATUS_ID = 'limits'
const STORE_KEY = 'state'
const HOME = homedir()
/** Сюда пишет расширение OMP (omp/claude-limits.ts). */
const OBSERVED_DIR = join(HOME, '.cache', 'orca-claude-limits')
const TICK_MS = 20_000
const PROBE_TIMEOUT_MS = 20_000

// ------------------------------------------------------------------ токены

function readToken(account: Account): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  execFile(
    '/usr/bin/security',
    ['find-generic-password', '-a', account.keychain.account, '-s', account.keychain.service, '-w'],
    { timeout: 10_000 },
    (error, stdout) => {
      const token = String(stdout).trim()
      if (error || !token.startsWith('sk-ant-oat')) reject(new Error(tr('нет токена')))
      else resolve(token)
    }
  )
  return promise
}

/** Тот же отпечаток считает расширение OMP: первые 16 знаков SHA-256 токена. */
const fingerprintOf = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 16)

// ------------------------------------------------------------------ проверка

const PROBE_URL = 'https://api.anthropic.com/v1/messages?beta=true'
/** Самая дешёвая модель; если Anthropic её снимет (404), берётся следующая. */
const PROBE_MODELS = ['claude-haiku-4-5', 'claude-haiku-5-5']
/** Версия Claude Code на проводе. Если Anthropic назовёт минимальную новее, воркер берёт её (как OMP). */
let claudeCodeVersion = '2.1.336'

type ProbeResult = { snapshot: Snapshot } | { error: ProbeError }

/** Текст ошибки Anthropic из тела ответа (`{ error: { message } }`), обрезанный для подписи. */
function apiMessage(body: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return ''
  }
  if (typeof parsed !== 'object' || parsed === null || !('error' in parsed)) return ''
  const { error } = parsed
  if (typeof error !== 'object' || error === null || !('message' in error)) return ''
  return typeof error.message === 'string' ? error.message.slice(0, 140) : ''
}

function probeError(status: number): ProbeError {
  const at = Date.now()
  if (status === 401) return { at, kind: 'auth', text: tr('Токен не принят — нужен новый: claude setup-token') }
  if (status === 403) return { at, kind: 'auth', text: tr('Доступ закрыт') }
  if (status === 429) return { at, kind: 'server', text: tr('Anthropic просит подождать') }
  if (status >= 500) return { at, kind: 'server', text: tr('Anthropic недоступен ({0})', status) }
  return { at, kind: 'server', text: tr('Ответ {0}', status) }
}

async function probe(token: string): Promise<ProbeResult> {
  const models = [...PROBE_MODELS]
  let adoptedVersion = false
  while (models.length > 0) {
    let response: Response
    try {
      response = await fetch(PROBE_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${token}`,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
          'user-agent': `claude-cli/${claudeCodeVersion} (external, cli)`,
          'x-app': 'cli',
          'content-type': 'application/json',
          accept: 'application/json'
        },
        body: JSON.stringify({
          model: models[0],
          max_tokens: 1,
          system: [{ type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." }],
          messages: [{ role: 'user', content: 'quota' }]
        })
      })
    } catch {
      return { error: { at: Date.now(), kind: 'network', text: tr('Нет связи с Anthropic') } }
    }
    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value
    })
    const body = await response.text().catch(() => '')
    const snapshot = parseHeaders(headers, response.status, Date.now(), 'probe')
    if (snapshot) return { snapshot }
    const message = apiMessage(body)
    if (response.status === 404 && models.length > 1) {
      models.shift()
      continue
    }
    const required = /version (\d+\.\d+\.\d+) or newer is required/i.exec(message)?.[1]
    if (required && !adoptedVersion && required !== claudeCodeVersion) {
      claudeCodeVersion = required
      adoptedVersion = true
      continue
    }
    return { error: probeError(response.status) }
  }
  return { error: { at: Date.now(), kind: 'server', text: tr('Anthropic не прислал лимиты') } }
}

// ------------------------------------------------------------------ данные из OMP

type Observed = { at: number; status: number; headers: Record<string, string>; errorAt: number | null }

/** Файлы расширения OMP: отпечаток токена → последние заголовки и время последней ошибки лимита. */
function readObserved(): Map<string, Observed> {
  const found = new Map<string, Observed>()
  let names: string[] = []
  try {
    names = readdirSync(OBSERVED_DIR)
  } catch {
    return found
  }
  for (const name of names) {
    const match = /^([0-9a-f]{16})\.json$/.exec(name)
    if (!match) continue
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(join(OBSERVED_DIR, name), 'utf8'))
    } catch {
      continue // файл пишется прямо сейчас или испорчен: возьмём на следующем проходе
    }
    if (typeof raw !== 'object' || raw === null || !('v' in raw) || raw.v !== 1) continue
    if (!('at' in raw) || typeof raw.at !== 'number' || !('status' in raw) || typeof raw.status !== 'number') continue
    const headers: Record<string, string> = {}
    if ('headers' in raw && typeof raw.headers === 'object' && raw.headers !== null) {
      for (const [key, value] of Object.entries(raw.headers)) if (typeof value === 'string') headers[key] = value
    }
    const errorAt = 'errorAt' in raw && typeof raw.errorAt === 'number' ? raw.errorAt : null
    found.set(match[1], { at: raw.at, status: raw.status, headers, errorAt })
  }
  return found
}

// ------------------------------------------------------------------ воркер

/** CLI Orca: им воркер открывает панель по щелчку на значке. */
function orcaCli(): string | null {
  const candidates = [
    process.env.ORCA_CLI,
    process.resourcesPath ? join(process.resourcesPath, 'bin', 'orca') : undefined,
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    join(HOME, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca')
  ]
  return candidates.find((file): file is string => Boolean(file) && existsSync(file as string)) ?? null
}

type Stored = { v: 1; accounts: Record<string, AccountMemory> }

/** Хранилище пишет только этот воркер (`save`); запись другой версии формата не читается. */
function storedMemory(value: unknown): Record<string, AccountMemory> {
  if (typeof value !== 'object' || value === null || !('v' in value) || value.v !== 1) return {}
  return (value as Stored).accounts
}

let stopWorker: () => void = () => {}

export default function activate(orca: OrcaWorkerApi): void {
  const { accounts: profiles, setup } = loadProfiles(HOME)
  let memory: Record<string, AccountMemory> = {}
  /** Отпечаток токена → аккаунт: так данные из OMP находят свой аккаунт. */
  const fingerprints = new Map<string, string>()
  const inflight = new Map<string, Promise<void>>()
  let everyMs: number | null = 30 * MINUTE
  let notifyRevived = true
  let shownItem = ''
  let postedView = ''
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let scanTimer: ReturnType<typeof setTimeout> | undefined
  let watcher: FSWatcher | null = null

  const memoryOf = (id: string): AccountMemory =>
    (memory[id] ??= { snapshot: null, probedAt: null, error: null, nudgeAt: null, notifiedFor: null })

  const view = (now = Date.now()): LimitsView => {
    const accounts = profiles.map((a) => accountView(a, memory[a.id], inflight.has(a.id), now))
    const updatedAt = accounts.reduce<number | null>((max, a) => (a.checkedAt !== null && (max === null || a.checkedAt > max) ? a.checkedAt : max), null)
    return { accounts, ...(setup ? { setup } : {}), everyMin: everyMs === null ? null : everyMs / MINUTE, probing: inflight.size > 0, updatedAt }
  }

  const publish = () => {
    const now = Date.now()
    const current = view(now)
    const item = statusItem(current, now)
    const itemKey = JSON.stringify(item)
    if (itemKey !== shownItem) {
      shownItem = itemKey
      orca.host.call('statusBar.update', { id: STATUS_ID, ...item }).catch((error: unknown) => {
        shownItem = ''
        orca.log(`statusBar.update: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
    const viewKey = JSON.stringify(current)
    if (viewKey !== postedView) {
      postedView = viewKey
      orca.panels.post('limits.changed', current)
    }
  }

  const save = () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      orca.storage.set(STORE_KEY, { v: 1, accounts: memory }).catch((error: unknown) => orca.log(`storage.set: ${String(error)}`))
    }, 500)
  }

  /** Новые данные об аккаунте. Если он стоял на лимите, а теперь Anthropic его принимает, — уведомление. */
  const accept = (account: Account, snapshot: Snapshot): boolean => {
    const memoryEntry = memoryOf(account.id)
    const before = memoryEntry.snapshot
    if (newer(before, snapshot) !== snapshot) return false
    memoryEntry.snapshot = snapshot
    if (before?.verdict === 'rejected' && snapshot.verdict !== 'rejected' && notifyRevived && memoryEntry.notifiedFor !== before.at) {
      memoryEntry.notifiedFor = before.at
      const reason = limitReason(before)
      orca.host
        .call('notifications.show', {
          title: tr('{0} снова в строю', account.label),
          body: tr('{0}{1} обнулился — можно работать в OMP.', reason.charAt(0).toUpperCase(), reason.slice(1))
        })
        .catch((error: unknown) => orca.log(`notifications.show: ${String(error)}`))
    }
    return true
  }

  const probeAccount = (account: Account, reason: string): Promise<void> => {
    const running = inflight.get(account.id)
    if (running) return running
    const run = (async () => {
      const memoryEntry = memoryOf(account.id)
      try {
        let token: string
        try {
          token = await readToken(account)
        } catch {
          memoryEntry.error = { at: Date.now(), kind: 'keychain', text: tr('Нет токена в связке ключей') }
          return
        }
        fingerprints.set(fingerprintOf(token), account.id)
        const result = await probe(token)
        if ('snapshot' in result) {
          accept(account, result.snapshot)
          memoryEntry.error = null
          orca.log('Usage check completed: ' + reason)
        } else {
          memoryEntry.error = result.error
          orca.log('Usage check failed: ' + result.error.kind)
        }
      } finally {
        memoryEntry.probedAt = Date.now()
        inflight.delete(account.id)
        save()
        publish()
      }
    })()
    inflight.set(account.id, run)
    publish()
    return run
  }

  const runDue = () => {
    const now = Date.now()
    for (const account of profiles) {
      const reason = probeDue(memory[account.id], now, everyMs)
      if (reason) void probeAccount(account, reason)
    }
  }

  const scanObserved = () => {
    if (!profiles.length) return
    let changed = false
    for (const [fingerprint, observed] of readObserved()) {
      const account = profiles.find((a) => a.id === fingerprints.get(fingerprint))
      if (!account) continue
      const snapshot = parseHeaders(observed.headers, observed.status, observed.at, 'omp')
      if (snapshot && accept(account, snapshot)) changed = true
      const memoryEntry = memoryOf(account.id)
      if (observed.errorAt !== null && observed.errorAt > (memoryEntry.nudgeAt ?? 0)) {
        memoryEntry.nudgeAt = observed.errorAt
        changed = true
      }
    }
    if (changed) {
      save()
      publish()
      runDue()
    }
  }

  const applySettings = async () => {
    const settings = await orca.settings.get().catch(() => ({}) as Record<string, unknown>)
    const every = settings.probeEvery
    everyMs = every === 'manual' ? null : (Number(every) || 30) * MINUTE
    notifyRevived = settings.notifyRevived !== false
  }

  const stopLanguage = connectWorkerLanguage(orca, publish)
  const ready = (async () => {
    if (setup) {
      publish()
      return
    }
    const stored = storedMemory(await orca.storage.get(STORE_KEY).catch(() => null))
    for (const { id } of profiles) if (stored?.[id]) memory[id] = stored[id]
    await applySettings()
    await Promise.all(
      profiles.map(async (account) => {
        try {
          fingerprints.set(fingerprintOf(await readToken(account)), account.id)
        } catch {
          // нет токена: покажет первая проверка
        }
      })
    )
    try {
      mkdirSync(OBSERVED_DIR, { recursive: true, mode: 0o700 })
      watcher = watch(OBSERVED_DIR, () => {
        clearTimeout(scanTimer)
        scanTimer = setTimeout(scanObserved, 250)
      })
    } catch (error) {
      orca.log('Cache watch unavailable. Using periodic reads.')
    }
    scanObserved()
    publish()
    runDue()
  })()

  orca.settings.onDidChange((event) => {
    if (event.key === 'language') return
    void applySettings().then(() => {
      publish()
      runDue()
    })
  })

  orca.panels.handle('limits.get', async () => {
    await ready
    return view()
  })
  const refreshAll = async () => {
    await ready
    await Promise.all(profiles.map((account) => probeAccount(account, 'manual')))
  }
  orca.panels.handle('limits.refresh', async () => {
    await refreshAll()
    return view()
  })

  orca.commands.register('open', async () => {
    const cli = orcaCli()
    if (!cli) {
      orca.log(tr('не нашёл CLI Orca, панель не открыть'))
      return
    }
    const { promise, resolve } = Promise.withResolvers<void>()
    execFile(cli, ['plugin', 'open', installedKey('claude-limits'), '--panel', PANEL_ID, '--json'], { timeout: 15_000 }, (error) => {
      if (error) orca.log(tr('панель не открылась: {0}', error.message))
      resolve()
    })
    await promise
  })
  orca.commands.register('refresh', async () => {
    await refreshAll()
    return statusItem(view()).text
  })

  // Раз в 20 с: значок досчитывает время до обнуления, подбираются данные OMP (слежка за папкой на
  // macOS может пропустить запись) и проверки, которым пришёл срок.
  const tick = setInterval(() => {
    void ready.then(() => {
      scanObserved()
      publish()
      runDue()
    })
  }, TICK_MS)

  stopWorker = () => {
    stopLanguage()
    clearInterval(tick)
    clearTimeout(scanTimer)
    clearTimeout(saveTimer)
    watcher?.close()
    if (!setup) orca.storage.set(STORE_KEY, { v: 1, accounts: memory }).catch(() => {})
  }
}

export function deactivate(): void {
  stopWorker()
}
