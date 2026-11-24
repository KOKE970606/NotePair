import test from 'node:test';
import assert from 'node:assert/strict';
import { RETRY_MAX, RETRY_WAITS_MS, retryNextAt } from '../src/retry.ts';

test('retry: 失败后依次等 1、5、15、60 分钟，未失败或满 5 次不再约', () => {
  assert.equal(RETRY_MAX, 5);
  assert.deepEqual(RETRY_WAITS_MS, [1, 5, 15, 60].map((minutes) => minutes * 60_000));
  const now = 1_000_000;
  assert.equal(retryNextAt(now, 0), 0);
  assert.equal(retryNextAt(now, 1), now + 60_000);
  assert.equal(retryNextAt(now, 2), now + 5 * 60_000);
  assert.equal(retryNextAt(now, 3), now + 15 * 60_000);
  assert.equal(retryNextAt(now, 4), now + 60 * 60_000);
  assert.equal(retryNextAt(now, 5), 0);
  assert.equal(retryNextAt(now, 9), 0);
});
