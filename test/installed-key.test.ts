import { assert, test } from 'orca/testing'
import { installedKey } from '../src/installed-key.ts'

test('the panel command follows the repository publisher and still works in a local folder', () => {
  const id = 'claude-limits'
  const uri = (key: string) => 'file:///Example%20App/plugins/' + key + '/' + 'b'.repeat(64) + '/src/installed-key.ts'
  assert.equal(installedKey(id, uri('sample-team.' + id)), 'sample-team.' + id)
  assert.equal(installedKey(id, uri('local.' + id)), 'local.' + id)
  assert.equal(installedKey(id, uri('other.unknown')), 'local.' + id)
  assert.equal(installedKey(id, 'file:///projects/example/src/installed-key.ts'), 'local.' + id)
})
