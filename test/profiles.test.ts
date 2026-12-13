import { assert, test } from 'orca/testing'
import { loadProfiles, parseProfiles } from '../src/worker/profiles.ts'

const profile = { id: 'alpha', label: 'Alpha', keychain: { service: 'example.claude', account: 'alpha' } }

test('a fresh install has no accounts and no built-in Keychain references', () => {
  assert.equal(loadProfiles('/nonexistent/empty-profile-test').setup, 'missing')
  assert.equal(parseProfiles([]).accounts.length, 0)
  assert.equal(parseProfiles([profile]).accounts[0].label, 'Alpha')
  assert.equal(parseProfiles([profile, { id: 'beta', label: 'Beta', keychain: { ...profile.keychain, account: 'beta' } }]).accounts.length, 2)
})

test('malformed or duplicate profiles reject the file without echoing any fields', () => {
  for (const bad of [null, {}, [profile, profile], [profile, { ...profile, id: 'other' }],
    [{ ...profile, id: 'constructor' }], [{ ...profile, id: '__proto__' }],
    [{ ...profile, token: 'PRIVATE' }], [{ ...profile, keychain: { ...profile.keychain, password: 'PRIVATE' } }],
    [{ ...profile, label: 'PRIVATE\nline' }], [{ ...profile, note: 'Bearer PRIVATE' }], [{ ...profile, keychain: { account: 'PRIVATE' } }]]) {
    const result = parseProfiles(bad)
    assert.equal(result.setup, 'invalid')
    assert.equal(result.accounts.length, 0)
    assert.ok(!JSON.stringify(result).includes('PRIVATE'))
  }
})
