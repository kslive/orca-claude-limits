import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Account } from '../shared/limits.ts'

type ProfileList = { accounts: Account[]; setup?: 'missing' | 'invalid' }

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function field(value: unknown, length: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= length &&
    value.trim() === value && !/[\u0000-\u001f\u007f]|sk-ant-|bearer\s/i.test(value)
}

/** A file is accepted as a unit, so a typo cannot silently select a different profile.
 * Only references belong here. Never copy configuration values into diagnostics. */
export function parseProfiles(input: unknown): ProfileList {
  const invalid: ProfileList = { accounts: [], setup: 'invalid' }
  if (!Array.isArray(input) || input.length > 32) return invalid
  if (input.length === 0) return { accounts: [], setup: 'missing' }
  const accounts: Account[] = []
  const ids = new Set<string>()
  const keys = new Set<string>()
  for (const row of input) {
    if (!record(row) || Object.keys(row).some((k) => !['id', 'label', 'note', 'keychain'].includes(k))) return invalid
    const { id, label, note, keychain } = row
    if (!field(id, 48) || !/^[a-z0-9][a-z0-9_-]*$/.test(id) || id in Object.prototype || ids.has(id)) return invalid
    if (!field(label, 48) || (note !== undefined && !field(note, 64))) return invalid
    if (!record(keychain) || Object.keys(keychain).some((k) => k !== 'service' && k !== 'account')) return invalid
    const { service, account } = keychain
    if (!field(service, 180) || !field(account, 180)) return invalid
    const key = JSON.stringify([service, account])
    if (keys.has(key)) return invalid
    keys.add(key)
    ids.add(id)
    accounts.push({ id, label, ...(note ? { note } : {}), keychain: { service, account } })
  }
  return { accounts }
}

export function loadProfiles(home: string): ProfileList {
  try {
    const data = readFileSync(join(home, '.config', 'orca-claude-limits', 'accounts.json'), 'utf8')
    return parseProfiles(JSON.parse(data))
  } catch (error) {
    return { accounts: [], setup: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'invalid' }
  }
}
