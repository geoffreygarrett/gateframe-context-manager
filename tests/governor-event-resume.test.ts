import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createGovernorRuntimeState } from '../lib/governor/types.ts';
import type { WorkflowContract } from '../lib/governor/types.ts';
import { createChatMessageTransformHandler, createEventHandler } from '../lib/hooks.ts';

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

test('chat-transform does NOT dispatch resume during pending-compaction re-render', async () => {
  // Regression: the session.summarize() call inside runGovernor re-renders the
  // conversation, which re-fires this transform hook with pendingCompaction still
  // set. Resume must NOT be dispatched here (compaction is not committed yet) -
  // it must come solely from the authoritative session.compacted event handler.
  const dir = mkdtempSync(join(tmpdir(), 'gov-'));
  const contractPath = join(dir, 'contract.json');
  writeFileSync(contractPath, JSON.stringify(buildContract()));

  const promptCalls: any[] = [];
  const client = {
    session: {
      prompt(arg: any) {
        promptCalls.push(arg);
        return Promise.resolve({});
      },
    },
    tui: { showToast() { return Promise.resolve({}); } },
  } as any;

  const logger = { info() {}, error() {}, warn() {}, debug() {}, saveContext() {} } as any;
  const state = {
    sessionId: 's1',
    lastCompaction: 0,
    prune: { messages: { byMessageId: new Map() } },
    governor: createGovernorRuntimeState(),
  } as any;
  state.governor.pendingCompaction = true;
  state.governor.lastContractPath = contractPath;
  state.governor.lastReclaim = { beforeTokens: 1000, afterTokens: 0 };

  const config = {
    manualMode: { enabled: false },
    experimental: { allowSubAgents: false },
    fallback: { enabled: true, autoResume: true, notify: false, hardThreshold: '85%' },
  } as any;

  const handler = createChatMessageTransformHandler(
    client,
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
    /* later pipeline steps may throw with minimal stubs; reconciliation runs first */
  }

  assert.equal(promptCalls.length, 0);
});

const silentLogger = { info() {}, error() {}, warn() {}, debug() {} } as any;

function makeClient() {
  const calls: any[] = [];
  return {
    calls,
    session: {
      prompt(arg: any) {
        calls.push(arg);
        return Promise.resolve({});
      },
    },
    tui: {
      showToast() {
        return Promise.resolve({});
      },
    },
  };
}

function buildContract(): WorkflowContract {
  return {
    capturedAt: 0,
    sessionId: 's1',
    objective: 'do the thing',
    currentStep: 'in progress',
    activePlanOrSpecPath: null,
    activeFiles: [],
    recentlyModifiedFiles: [],
    gitStatusSummary: '(clean)',
    gitDiffSummary: '(no diff)',
    commandsRun: [],
    validationResults: '(unknown)',
    knownFailures: [],
    importantDecisions: [],
    constraints: [],
    openQuestions: [],
    nextIntendedAction: 'fix edge case X',
    confidence: 'low',
    source: 'auto',
  };
}

test('dispatches resume on session.compacted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gov-'));
  const contractPath = join(dir, 'contract.json');
  writeFileSync(contractPath, JSON.stringify(buildContract()));

  const state = { sessionId: 's1', governor: createGovernorRuntimeState() } as any;
  state.governor.lastContractPath = contractPath;
  state.governor.lastDispatchParams = { providerId: 'anthropic', modelId: 'claude-x' };

  const config = { fallback: { enabled: true, autoResume: true } } as any;
  const client = makeClient();
  const handler = createEventHandler(state, silentLogger, client, config, dir);

  await handler({ event: { type: 'session.compacted', properties: { sessionID: 's1' } } });

  assert.equal(client.calls.length, 1);
  assert.ok(/fix edge case X/.test(client.calls[0].body.parts[0].text));
  assert.equal(client.calls[0].body.model.providerID, 'anthropic');
});

test('is idempotent across duplicate session.compacted events', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gov-'));
  const contractPath = join(dir, 'contract.json');
  writeFileSync(contractPath, JSON.stringify(buildContract()));

  const state = { sessionId: 's1', governor: createGovernorRuntimeState() } as any;
  state.governor.lastContractPath = contractPath;
  state.governor.lastDispatchParams = { providerId: 'anthropic', modelId: 'claude-x' };

  const config = { fallback: { enabled: true, autoResume: true } } as any;
  const client = makeClient();
  const handler = createEventHandler(state, silentLogger, client, config, dir);

  await handler({ event: { type: 'session.compacted', properties: { sessionID: 's1' } } });
  await handler({ event: { type: 'session.compacted', properties: { sessionID: 's1' } } });

  assert.equal(client.calls.length, 1);
});

test('does not dispatch when autoResume is false', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gov-'));
  const contractPath = join(dir, 'contract.json');
  writeFileSync(contractPath, JSON.stringify(buildContract()));

  const state = { sessionId: 's1', governor: createGovernorRuntimeState() } as any;
  state.governor.lastContractPath = contractPath;
  state.governor.lastDispatchParams = { providerId: 'anthropic', modelId: 'claude-x' };

  const config = { fallback: { enabled: true, autoResume: false } } as any;
  const client = makeClient();
  const handler = createEventHandler(state, silentLogger, client, config, dir);

  await handler({ event: { type: 'session.compacted', properties: { sessionID: 's1' } } });

  assert.equal(client.calls.length, 0);
});

test('re-arming pendingResumeDispatch yields one dispatch per native compaction', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gov-'));
  const contractPath = join(dir, 'contract.json');
  writeFileSync(contractPath, JSON.stringify(buildContract()));

  const state = { sessionId: 's1', governor: createGovernorRuntimeState() } as any;
  state.governor.lastContractPath = contractPath;
  state.governor.lastDispatchParams = { providerId: 'anthropic', modelId: 'claude-x' };

  const config = { fallback: { enabled: true, autoResume: true } } as any;
  const client = makeClient();
  const handler = createEventHandler(state, silentLogger, client, config, dir);

  // Cycle 1: re-arm (as the compacting hook does in index.ts), then compaction completes.
  state.governor.pendingResumeDispatch = false;
  await handler({ event: { type: 'session.compacted', properties: { sessionID: 's1' } } });

  // Cycle 2: re-arm again before the next native compaction completes.
  state.governor.pendingResumeDispatch = false;
  await handler({ event: { type: 'session.compacted', properties: { sessionID: 's1' } } });

  assert.equal(client.calls.length, 2);
});
