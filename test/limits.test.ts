// Разбор заголовков Anthropic, состояние аккаунта, значок и расписание проверок.
// Synthetic responses for a limited profile and an active profile.
import { assert, test } from 'orca/testing'
import { HOUR, MINUTE } from '../src/shared/format.ts'
import {
  accountView,
  newer,
  parseHeaders,
  probeDue,
  REVIVAL_GRACE_MS,
  REVIVAL_RETRY_MS,
  revivalTime,
  statusItem,
  type Account,
  type AccountMemory,
  type LimitsView,
  type Snapshot
} from '../src/shared/limits.ts'

const NOW = Date.UTC(2025, 3, 5, 10, 0, 0)
const WEEK_RESET_S = Math.floor((NOW + 8 * HOUR) / 1000)

const LIMITED = {
  'anthropic-ratelimit-unified-7d-reset': String(WEEK_RESET_S),
  'anthropic-ratelimit-unified-7d-status': 'rejected',
  'anthropic-ratelimit-unified-7d-utilization': '1.0',
  'anthropic-ratelimit-unified-representative-claim': 'seven_day',
  'anthropic-ratelimit-unified-reset': String(WEEK_RESET_S),
  'anthropic-ratelimit-unified-status': 'rejected',
  'retry-after': '28800'
}

const WORKING = {
  'anthropic-ratelimit-unified-5h-reset': String(Math.floor((NOW + 2 * HOUR) / 1000)),
  'anthropic-ratelimit-unified-5h-status': 'allowed',
  'anthropic-ratelimit-unified-5h-utilization': '0.32',
  'anthropic-ratelimit-unified-7d-reset': String(Math.floor((NOW + 48 * HOUR) / 1000)),
  'anthropic-ratelimit-unified-7d-status': 'allowed_warning',
  'anthropic-ratelimit-unified-7d-utilization': '0.91',
  'anthropic-ratelimit-unified-representative-claim': 'seven_day',
  'anthropic-ratelimit-unified-reset': String(Math.floor((NOW + 48 * HOUR) / 1000)),
  'anthropic-ratelimit-unified-status': 'allowed_warning'
}

const ACCOUNT: Account = { id: 'alpha', label: 'Alpha', keychain: { service: 's', account: 'a' } }

const memory = (snapshot: Snapshot | null, extra: Partial<AccountMemory> = {}): AccountMemory => ({
  snapshot,
  probedAt: snapshot?.at ?? null,
  error: null,
  nudgeAt: null,
  notifiedFor: null,
  ...extra
})

const limited = parseHeaders(LIMITED, 429, NOW, 'probe') as Snapshot
const working = parseHeaders(WORKING, 200, NOW, 'probe') as Snapshot

test('a 429 with unified headers is a limit with an exact revival time, not an error', () => {
  assert.equal(limited.verdict, 'rejected')
  assert.equal(limited.windows['7d'].used, 100)
  assert.equal(revivalTime(limited), WEEK_RESET_S * 1000)
  const view = accountView(ACCOUNT, memory(limited), false, NOW)
  assert.equal(view.state, 'limited')
  assert.equal(view.reason, 'недельный лимит')
  assert.equal(view.revivesAt, WEEK_RESET_S * 1000)
})

test('surpassed-threshold and overage headers do not become windows', () => {
  assert.deepEqual(Object.keys(limited.windows), ['7d'])
})

test('a working account near its weekly cap is a warning with both windows', () => {
  const view = accountView(ACCOUNT, memory(working), false, NOW)
  assert.equal(view.state, 'warning')
  assert.equal(view.weekly?.used, 91)
  assert.equal(view.session?.used, 32)
  assert.equal(view.revivesAt, null)
})

test('the later of two rejected windows decides the revival', () => {
  const both = parseHeaders(
    {
      ...LIMITED,
      'anthropic-ratelimit-unified-5h-status': 'rejected',
      'anthropic-ratelimit-unified-5h-reset': String(WEEK_RESET_S + 3600),
      'anthropic-ratelimit-unified-representative-claim': 'five_hour',
      'anthropic-ratelimit-unified-reset': String(WEEK_RESET_S - 600)
    },
    429,
    NOW,
    'probe'
  ) as Snapshot
  assert.equal(revivalTime(both), (WEEK_RESET_S + 3600) * 1000)
})

test('responses without unified headers are ignored', () => {
  assert.equal(parseHeaders({ 'retry-after': '10' }, 429, NOW, 'probe'), null)
})

test('past the revival time the account is reviving until a check confirms it', () => {
  const after = WEEK_RESET_S * 1000 + 1000
  const view = accountView(ACCOUNT, memory(limited), false, after)
  assert.equal(view.state, 'reviving')
  assert.equal(view.weekly?.used, 0)
})

test('the newer snapshot wins; on a tie the probe wins over OMP', () => {
  const later = { ...working, at: NOW + 1 }
  assert.equal(newer(limited, later), later)
  assert.equal(newer(limited, { ...working, at: NOW - 1 }), limited)
  const omp = { ...working, source: 'omp' as const }
  assert.equal(newer(omp, working), working)
})

test('probes: first run, right after the revival, then retries at most every two minutes', () => {
  assert.equal(probeDue(undefined, NOW, 30 * MINUTE), 'first')
  const revivesAt = WEEK_RESET_S * 1000
  assert.equal(probeDue(memory(limited), revivesAt + REVIVAL_GRACE_MS - 1, null), null)
  assert.equal(probeDue(memory(limited), revivesAt + REVIVAL_GRACE_MS, null), 'revival')
  const checkedRightAfter = memory(limited, { probedAt: revivesAt + REVIVAL_GRACE_MS })
  assert.equal(probeDue(checkedRightAfter, revivesAt + REVIVAL_GRACE_MS + MINUTE, null), null)
  assert.equal(probeDue(checkedRightAfter, revivesAt + REVIVAL_GRACE_MS + REVIVAL_RETRY_MS, null), 'revival')
})

test('probes: a passed weekly reset refreshes a working account once', () => {
  const reset = (working.windows['7d'].resetsAt as number) + REVIVAL_GRACE_MS
  assert.equal(probeDue(memory(working), reset, null), 'reset')
  assert.equal(probeDue(memory(working, { probedAt: reset }), reset + MINUTE, null), null)
})

test('probes: an OMP limit error asks for a check, at most once a minute', () => {
  const nudged = memory(working, { nudgeAt: NOW + 5_000 })
  assert.equal(probeDue(nudged, NOW + 30_000, null), null)
  assert.equal(probeDue(nudged, NOW + MINUTE, null), 'nudge')
})

test('probes: periodic checks follow the setting, manual means none', () => {
  assert.equal(probeDue(memory(working), NOW + 29 * MINUTE, 30 * MINUTE), null)
  assert.equal(probeDue(memory(working), NOW + 30 * MINUTE, 30 * MINUTE), 'periodic')
  assert.equal(probeDue(memory(working), NOW + 30 * MINUTE, null), null)
})

test('status bar: alive count, nearest revival and a tooltip Orca accepts', () => {
  const accounts = [
    accountView({ ...ACCOUNT, id: 'alpha', label: 'Alpha' }, memory(limited), false, NOW),
    accountView({ ...ACCOUNT, id: 'beta', label: 'Beta' }, memory({ ...limited, windows: {}, resetsAt: (WEEK_RESET_S + 2 * 86_400) * 1000 }), false, NOW),
    accountView({ ...ACCOUNT, id: 'gamma', label: 'Gamma' }, memory(working), false, NOW)
  ]
  const view: LimitsView = { accounts, everyMin: 30, probing: false, updatedAt: NOW }
  const item = statusItem(view, NOW)
  assert.equal(item.text, 'Claude 1/3 · 8 ч')
  assert.equal(item.tone, 'neutral')
  assert.ok(item.tooltip.length <= 256)
  assert.equal(item.tooltip.split('\n').length, 4)
})

test('status bar: nothing checked yet shows a placeholder', () => {
  const view: LimitsView = { accounts: [accountView(ACCOUNT, undefined, true, NOW)], everyMin: 30, probing: true, updatedAt: null }
  assert.equal(statusItem(view, NOW).text, 'Claude …')
})
