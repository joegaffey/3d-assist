import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AgentCoordinator } from '../server/agent.mjs';

async function makeAgent(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '3d-assist-agent-'));
  const agent = new AgentCoordinator({ dataDir });
  await agent.init();
  t.after(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  return { dataDir, agent };
}

function makeComments() {
  return [
    {
      id: 'c_first',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      resolved: false,
      model: 'model.glb',
    },
    {
      id: 'c_second',
      createdAt: '2026-01-01T00:01:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
      resolved: false,
      model: 'model.glb',
    },
    {
      id: 'c_resolved',
      createdAt: '2026-01-01T00:02:00.000Z',
      updatedAt: '2026-01-01T00:02:00.000Z',
      resolved: true,
      model: 'model.glb',
    },
  ];
}

test('claims the oldest unresolved note and excludes claimed notes', async (t) => {
  const { agent } = await makeAgent(t);
  const comments = makeComments();
  const first = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });
  assert.equal(first.claim.commentId, 'c_first');
  assert.equal(first.claim.modelVersion, 'v1');
  assert.equal(first.claim.revision, comments[0].updatedAt);

  const second = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });
  assert.equal(second.claim.commentId, 'c_second');

  const none = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });
  assert.equal(none, null);

  const summary = agent.summary(comments);
  assert.equal(summary.pending, 0);
  assert.equal(summary.working, 2);
  assert.equal(summary.status.c_first.status, 'working');
});

test('done completion requires the model to change and records handled state', async (t) => {
  const { agent } = await makeAgent(t);
  const comments = makeComments();
  const { claim } = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'before',
    waitMs: 0,
  });

  await assert.rejects(
    agent.complete(
      claim.claimId,
      { status: 'done' },
      { comments, getModelVersion: async () => 'before' },
    ),
    (error) => error.status === 409 && /not re-exported/.test(error.message),
  );

  const result = await agent.complete(
    claim.claimId,
    { status: 'done', summary: 'Re-exported model' },
    { comments, getModelVersion: async () => 'after' },
  );
  assert.equal(result.handled.status, 'done');
  assert.equal(result.handled.modelVersion, 'after');
  assert.equal(result.handled.claimedVersion, 'before');

  const summary = agent.summary(comments);
  assert.equal(summary.working, 0);
  assert.equal(summary.status.c_first.status, 'done');
  assert.equal(summary.status.c_first.summary, 'Re-exported model');

  const next = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'after',
    waitMs: 0,
  });
  assert.equal(next.claim.commentId, 'c_second');
});

test('blocked and skipped completions do not require a changed model', async (t) => {
  const { agent } = await makeAgent(t);
  const comments = makeComments();

  const first = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });
  const blocked = await agent.complete(
    first.claim.claimId,
    { status: 'blocked', summary: 'Blender bridge offline' },
    { comments, getModelVersion: async () => 'v1' },
  );
  assert.equal(blocked.handled.status, 'blocked');

  const second = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });
  const skipped = await agent.complete(
    second.claim.claimId,
    { status: 'skipped' },
    { comments, getModelVersion: async () => 'v1' },
  );
  assert.equal(skipped.handled.status, 'skipped');
});

test('editing a claimed note invalidates the claim revision', async (t) => {
  const { agent } = await makeAgent(t);
  let comments = makeComments();
  const { claim } = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });

  comments = comments.map((comment) =>
    comment.id === 'c_first'
      ? { ...comment, updatedAt: '2026-01-02T00:00:00.000Z', text: 'Edited' }
      : comment,
  );

  await assert.rejects(
    agent.complete(
      claim.claimId,
      { status: 'done' },
      { comments, getModelVersion: async () => 'v2' },
    ),
    (error) => error.status === 409 && /changed since/.test(error.message),
  );

  const next = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v2',
    waitMs: 0,
  });
  assert.equal(next.claim.commentId, 'c_first');
  assert.equal(next.claim.revision, '2026-01-02T00:00:00.000Z');
});

test('release returns a claim to the queue', async (t) => {
  const { agent } = await makeAgent(t);
  const comments = makeComments();
  const { claim } = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });
  assert.equal(agent.summary(comments).working, 1);

  const released = await agent.release(claim.claimId);
  assert.equal(released.commentId, 'c_first');
  assert.equal(agent.summary(comments).working, 0);
  assert.equal(agent.summary(comments).pending, 2);
});

test('expired claims return to the queue', async (t) => {
  const { agent } = await makeAgent(t);
  const comments = makeComments();
  const { claim } = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });
  agent.claims[claim.claimId].expiresAt = new Date(0).toISOString();
  const summary = agent.summary(comments);
  assert.equal(summary.working, 0);
  assert.equal(summary.pending, 2);
});

test('agent state persists across coordinator instances', async (t) => {
  const { dataDir, agent } = await makeAgent(t);
  const comments = makeComments();
  const { claim } = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });
  await agent.complete(
    claim.claimId,
    { status: 'done' },
    { comments, getModelVersion: async () => 'v2' },
  );

  const reloaded = new AgentCoordinator({ dataDir });
  await reloaded.init();
  const summary = reloaded.summary(comments);
  assert.equal(summary.status.c_first.status, 'done');
  assert.equal(summary.status.c_first.modelVersion, 'v2');
});

test('completion stores an undo snapshot and undo restores it', async (t) => {
  const { agent } = await makeAgent(t);
  const comments = makeComments();
  const { claim } = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    snapshotModel: async (claimId, model) => `backups/${claimId}.glb`,
    waitMs: 0,
  });
  assert.equal(claim.snapshot, `backups/${claim.claimId}.glb`);

  const result = await agent.complete(
    claim.claimId,
    { status: 'done' },
    { comments, getModelVersion: async () => 'v2' },
  );
  assert.equal(result.handled.snapshot, claim.snapshot);
  assert.equal(agent.summary(comments).status.c_first.undoable, true);

  const restored = [];
  const deleted = [];
  const undone = await agent.undo(comments[0].id, {
    confirm: true,
    restoreSnapshot: async (snapshot, model) => restored.push([snapshot, model]),
    deleteSnapshot: async (snapshot) => deleted.push(snapshot),
  });
  assert.deepEqual(restored, [[claim.snapshot, 'model.glb']]);
  assert.deepEqual(deleted, [claim.snapshot]);
  assert.deepEqual(undone.reverted, ['c_first']);
  assert.equal(agent.summary(comments).status.c_first, undefined);
  assert.equal(agent.summary(comments).pending, 2);
});

test('undo requires confirmation when later notes changed the same model', async (t) => {
  const { agent } = await makeAgent(t);
  const comments = makeComments();
  const snapshots = {};

  const first = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    snapshotModel: async (claimId) => {
      snapshots[claimId] = `backups/${claimId}.glb`;
      return snapshots[claimId];
    },
    waitMs: 0,
  });
  await agent.complete(
    first.claim.claimId,
    { status: 'done' },
    { comments, getModelVersion: async () => 'v2' },
  );

  const second = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v2',
    snapshotModel: async (claimId) => {
      snapshots[claimId] = `backups/${claimId}.glb`;
      return snapshots[claimId];
    },
    waitMs: 0,
  });
  await agent.complete(
    second.claim.claimId,
    { status: 'done' },
    { comments, getModelVersion: async () => 'v3' },
  );

  await assert.rejects(
    agent.undo(comments[0].id, {
      restoreSnapshot: async () => {},
      deleteSnapshot: async () => {},
    }),
    (error) => error.status === 409 && /also revert 1 later note/.test(error.message),
  );

  const restored = [];
  const undone = await agent.undo(comments[0].id, {
    confirm: true,
    restoreSnapshot: async (snapshot, model) => restored.push([snapshot, model]),
    deleteSnapshot: async () => {},
  });
  assert.deepEqual(restored, [[first.claim.snapshot, 'model.glb']]);
  assert.deepEqual(undone.reverted, ['c_first', 'c_second']);
  const summary = agent.summary(comments);
  assert.equal(summary.status.c_first, undefined);
  assert.equal(summary.status.c_second, undefined);
});

test('undo rejects notes without a snapshot', async (t) => {
  const { agent } = await makeAgent(t);
  const comments = makeComments();
  const { claim } = await agent.claimNext({
    getComments: () => comments,
    getModelVersion: async () => 'v1',
    waitMs: 0,
  });
  await agent.complete(
    claim.claimId,
    { status: 'done' },
    { comments, getModelVersion: async () => 'v2' },
  );
  await assert.rejects(
    agent.undo(comments[0].id, {
      restoreSnapshot: async () => {},
      deleteSnapshot: async () => {},
    }),
    (error) => error.status === 409 && /no undo snapshot/.test(error.message),
  );
});
