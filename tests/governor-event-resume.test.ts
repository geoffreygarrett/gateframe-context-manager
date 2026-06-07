import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGovernorRuntimeState } from '../lib/governor/types.ts';

test('createGovernorRuntimeState initializes lastDispatchParams to null', () => {
  const s = createGovernorRuntimeState();
  assert.equal(s.lastDispatchParams, null);
});
