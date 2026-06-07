import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGovernorRuntimeState } from '../lib/governor/types.ts';
import { createChatMessageTransformHandler } from '../lib/hooks.ts';

test('createGovernorRuntimeState initializes lastDispatchParams to null', () => {
  const s = createGovernorRuntimeState();
  assert.equal(s.lastDispatchParams, null);
});

test('chat-transform caches provider/model params on lastDispatchParams', async () => {
  const logger = { info() {}, error() {}, warn() {}, debug() {}, saveContext() {} } as any;
  const state = {
    sessionId: 's1',
    lastCompaction: 0,
    prune: { messages: { byMessageId: new Map() } },
    governor: createGovernorRuntimeState(),
  } as any;
  const config = {
    manualMode: { enabled: false },
    experimental: { allowSubAgents: false },
  } as any;

  const handler = createChatMessageTransformHandler(
    undefined as any,
    state,
    logger,
    config,
    undefined as any,
    undefined as any,
    undefined as any,
  );

  const messages = [
    {
      info: {
        id: 'm1',
        sessionID: 's1',
        role: 'user',
        time: { created: 1 },
        model: { providerID: 'anthropic', modelID: 'claude-x' },
      },
      parts: [{ type: 'text', text: 'hello' }],
    },
  ];

  try {
    await handler({}, { messages } as any);
  } catch {
    /* later pipeline steps may throw with minimal stubs; cache runs first */
  }

  assert.deepEqual(state.governor.lastDispatchParams, {
    providerId: 'anthropic',
    modelId: 'claude-x',
  });
});
