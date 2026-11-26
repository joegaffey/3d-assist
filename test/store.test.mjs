import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { formatFeedback, openIndex } from '../server/feedback.mjs';
import { CommentStore, serializeComment } from '../server/store.mjs';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function makeStore(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '3d-assist-test-'));
  const dataDir = path.join(root, '.data');
  const shotsDir = path.join(dataDir, 'shots');
  const feedbackFile = path.join(root, 'FEEDBACK.md');
  const store = new CommentStore({ dataDir, shotsDir, feedbackFile });
  await store.init();
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, dataDir, shotsDir, feedbackFile, store };
}

test('init creates storage and an empty feedback file', async (t) => {
  const { dataDir, shotsDir, feedbackFile, store } = await makeStore(t);
  assert.deepEqual(store.list(), []);
  await fs.access(dataDir);
  await fs.access(shotsDir);
  const feedback = await fs.readFile(feedbackFile, 'utf8');
  assert.match(feedback, /# 3D Assist feedback/);
  assert.match(feedback, /No open feedback/);
});

test('add stores a note, sanitizes coordinates and saves a screenshot', async (t) => {
  const { dataDir, feedbackFile, store } = await makeStore(t);
  const comment = await store.add({
    text: '  Move the cube left  ',
    kind: 'instruction',
    objectName: 'Review Cube',
    point: [1.234567, 0, -2],
    camera: { position: [4, 3, 5], target: [0, 1, 0], fov: 48.456 },
    model: 'sample.glb',
    screenshot: PNG,
  });

  assert.match(comment.id, /^c_[a-f0-9]{8}$/);
  assert.equal(comment.text, 'Move the cube left');
  assert.equal(comment.kind, 'instruction');
  assert.deepEqual(comment.point, [1.2346, 0, -2]);
  assert.deepEqual(comment.camera.position, [4, 3, 5]);
  assert.equal(comment.camera.fov, 48.46);
  assert.equal(comment.resolved, false);
  assert.match(comment.screenshot, /^shots\/c_[a-f0-9]{8}\.png$/);

  await fs.access(path.join(dataDir, comment.screenshot));
  assert.equal(serializeComment(comment).screenshotUrl, `/${comment.screenshot}`);

  await store.setActiveModel('sample.glb');
  const feedback = await fs.readFile(feedbackFile, 'utf8');
  assert.match(feedback, /# 3D Assist feedback/);
  assert.match(feedback, /Open items: 1/);
  assert.match(feedback, /## Instructions/);
  assert.match(feedback, /Review Cube/);
  assert.match(feedback, /Move the cube left/);
  assert.match(feedback, /Current model: `sample\.glb`/);
  assert.match(feedback, new RegExp(`shots[/\\\\]${comment.id}\\.png`));
});

test('add stores face and vertex selections', async (t) => {
  const { store } = await makeStore(t);
  const face = await store.add({
    text: 'Bevel this face',
    pick: {
      type: 'face',
      faceIndex: 12,
      vertexIndices: [3, 4, 5],
      triangle: [
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
      ],
      barycentric: [0.25, 0.25, 0.5],
    },
  });
  assert.deepEqual(face.pick, {
    type: 'face',
    faceIndex: 12,
    vertexIndex: null,
    vertexIndices: [3, 4, 5],
    triangle: [
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ],
    barycentric: [0.25, 0.25, 0.5],
  });

  const vertex = await store.add({
    text: 'Move this corner',
    pick: {
      type: 'vertex',
      faceIndex: 12,
      vertexIndex: 4,
      vertexIndices: [3, 4, 5],
      triangle: [
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
      ],
    },
  });
  assert.equal(vertex.pick.type, 'vertex');
  assert.equal(vertex.pick.vertexIndex, 4);
  assert.equal(vertex.pick.faceIndex, 12);
  assert.equal(vertex.pick.barycentric, null);

  const invalid = await store.add({ text: 'No usable pick', pick: { type: 'face', faceIndex: -1 } });
  assert.equal(invalid.pick, null);

  const markdown = store.feedback();
  assert.match(markdown, /Target:\*\* GLB triangle `12`/);
  assert.match(markdown, /Target:\*\* GLB vertex `4` on triangle `12`/);
  assert.match(markdown, /Triangle \(GLB world\)/);
  assert.match(markdown, /Barycentric:\*\* `\(0\.250, 0\.250, 0\.500\)`/);
});

test('add rejects invalid input and unknown kinds fall back to feedback', async (t) => {
  const { store } = await makeStore(t);

  await assert.rejects(store.add({}), (error) => error.status === 400);
  await assert.rejects(store.add({ text: '   ' }), (error) => error.status === 400);
  await assert.rejects(
    store.add({ text: 'bad shot', screenshot: 'data:text/plain;base64,aGk=' }),
    (error) => error.status === 400 && /screenshot/.test(error.message),
  );

  const comment = await store.add({
    text: 'Use a warmer accent',
    kind: 'not-a-kind',
    point: ['x', 1, 2],
    camera: { position: [1, 2], target: [0, 0, 0] },
  });
  assert.equal(comment.kind, 'feedback');
  assert.equal(comment.point, null);
  assert.equal(comment.camera, null);
});

test('update resolves, edits and persists across store instances', async (t) => {
  const { dataDir, feedbackFile, store } = await makeStore(t);
  const comment = await store.add({ text: 'Original note', model: 'sample.glb' });

  const updated = await store.update(comment.id, {
    resolved: true,
    text: 'Tighten the bevel',
    kind: 'note',
  });
  assert.equal(updated.resolved, true);
  assert.equal(updated.text, 'Tighten the bevel');
  assert.equal(updated.kind, 'note');

  const feedback = await fs.readFile(feedbackFile, 'utf8');
  assert.match(feedback, /No open feedback|Open items/);
  assert.match(feedback, /## Recently resolved/);
  assert.match(feedback, /Tighten the bevel/);

  const reloaded = new CommentStore({
    dataDir,
    shotsDir: path.join(dataDir, 'shots'),
    feedbackFile,
  });
  await reloaded.init();
  const persisted = reloaded.get(comment.id);
  assert.equal(persisted.resolved, true);
  assert.equal(persisted.text, 'Tighten the bevel');
  assert.equal(reloaded.feedback(), store.feedback());
});

test('update and remove report missing comments', async (t) => {
  const { store } = await makeStore(t);
  await assert.rejects(store.update('c_missing', { resolved: true }), (error) => error.status === 404);
  await assert.rejects(store.remove('c_missing'), (error) => error.status === 404);
});

test('remove deletes the note and its screenshot', async (t) => {
  const { dataDir, store } = await makeStore(t);
  const comment = await store.add({ text: 'Delete me', screenshot: PNG });
  const shot = path.join(dataDir, comment.screenshot);
  await fs.access(shot);

  const removed = await store.remove(comment.id);
  assert.equal(removed.id, comment.id);
  assert.equal(store.get(comment.id), null);
  await assert.rejects(fs.access(shot));
});

test('active model is stored and rendered into feedback', async (t) => {
  const { store } = await makeStore(t);
  await store.setActiveModel('current.glb');
  assert.equal(store.activeModel, 'current.glb');
  assert.match(store.feedback(), /Current model: `current\.glb`/);

  await store.setActiveModel(null);
  assert.equal(store.activeModel, null);
  assert.doesNotMatch(store.feedback(), /Current model:/);
});

test('openIndex numbers only unresolved notes in creation order', () => {
  const comments = [
    { id: 'a', resolved: false, createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'b', resolved: true, createdAt: '2026-01-01T00:01:00.000Z' },
    { id: 'c', resolved: false, createdAt: '2026-01-01T00:02:00.000Z' },
  ];
  assert.deepEqual(
    [...openIndex(comments).entries()],
    [
      ['a', 1],
      ['c', 2],
    ],
  );
});

test('formatFeedback organises instructions, feedback and resolved items', () => {
  const markdown = formatFeedback(
    [
      {
        id: 'c_00000001',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        kind: 'feedback',
        text: 'Too heavy',
        point: [1, 2, 3],
        resolved: false,
      },
      {
        id: 'c_00000002',
        createdAt: '2026-01-01T00:01:00.000Z',
        updatedAt: '2026-01-01T00:01:00.000Z',
        kind: 'instruction',
        text: 'Duplicate the handle',
        camera: { position: [1, 2, 3], target: [0, 0, 0], fov: 50 },
        screenshot: 'shots/c_00000002.png',
        resolved: false,
      },
      {
        id: 'c_00000003',
        createdAt: '2026-01-01T00:02:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
        kind: 'feedback',
        text: 'Old issue',
        resolved: true,
      },
    ],
    { shotsDir: '/tmp/3d-assist/shots', model: 'demo.glb', generatedAt: new Date('2026-02-01T00:00:00Z') },
  );

  assert.match(markdown, /Open items: 2\*\* — 1 instruction, 1 feedback item\./);
  assert.match(markdown, /## Instructions/);
  assert.match(markdown, /### 2\. \[Instruction\]/);
  assert.match(markdown, /## Feedback/);
  assert.match(markdown, /### 1\. \[Feedback\]/);
  assert.match(markdown, /\/tmp\/3d-assist\/shots\/c_00000002\.png/);
  assert.match(markdown, /fov `50\.0`/);
  assert.match(markdown, /## Recently resolved/);
  assert.match(markdown, /Old issue/);
  assert.match(markdown, /Current model: `demo\.glb`/);
});
