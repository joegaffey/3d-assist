import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createReadStream, createWriteStream, watch } from 'node:fs';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AgentCoordinator } from './agent.mjs';
import { CommentStore, HttpError, serializeComment } from './store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WEB_DIR = path.join(ROOT, 'web');
const MODELS_DIR = path.join(ROOT, 'models');
const DATA_DIR = path.join(ROOT, '.data');
const SHOTS_DIR = path.join(DATA_DIR, 'shots');
const BACKUP_DIR = path.join(DATA_DIR, 'model-backups');
const FEEDBACK_FILE = path.join(ROOT, 'FEEDBACK.md');
const THREE_BUILD = path.join(ROOT, 'node_modules/three/build');
const THREE_ADDONS = path.join(ROOT, 'node_modules/three/examples/jsm');

const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST ?? '0.0.0.0';
const BLENDER_HOST = process.env.BLENDER_HOST ?? '127.0.0.1';
const BLENDER_PORT = Number(process.env.BLENDER_PORT ?? 9876);
const MAX_BODY = 12 * 1024 * 1024;
const MAX_MODEL_BYTES = 256 * 1024 * 1024;
const MODEL_VERSION_CACHE = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.hdr': 'application/octet-stream',
  '.ktx2': 'image/ktx2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

function safeJoin(base, relative) {
  const resolved = path.resolve(base, relative);
  if (resolved !== base && !resolved.startsWith(`${base}${path.sep}`)) return null;
  return resolved;
}

function sendJson(res, status, payload) {
  const body = `${JSON.stringify(payload)}\n`;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'request body is too large');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid JSON body');
  }
}

async function listModels(dir = MODELS_DIR, prefix = '') {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const models = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      models.push(...(await listModels(full, relative)));
      continue;
    }
    if (!entry.isFile()) continue;
    if (!/\.(glb|gltf)$/i.test(entry.name)) continue;
    const stat = await fs.stat(full);
    models.push({
      name: relative,
      url: `/models/${relative.split('/').map(encodeURIComponent).join('/')}`,
      size: stat.size,
      modified: stat.mtimeMs,
    });
  }
  return models.sort((a, b) => a.name.localeCompare(b.name));
}

async function snapshotModel(claimId, name) {
  const source = safeJoin(MODELS_DIR, name);
  if (!source) return null;
  const stat = await fs.stat(source).catch(() => null);
  if (!stat || !stat.isFile()) return null;
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  const extension = path.extname(source).toLowerCase() || '.glb';
  const relative = path.join('model-backups', `${claimId}${extension}`);
  await fs.copyFile(source, path.join(DATA_DIR, relative));
  return relative;
}

async function restoreModelSnapshot(snapshot, name) {
  const source = safeJoin(DATA_DIR, snapshot);
  const target = safeJoin(MODELS_DIR, name);
  if (!source || !target) throw new HttpError(400, 'invalid undo snapshot or model');
  const stat = await fs.stat(source).catch(() => null);
  if (!stat || !stat.isFile()) throw new HttpError(409, 'undo snapshot is missing');
  const temp = path.join(
    MODELS_DIR,
    `.restore-${process.pid}-${randomBytes(4).toString('hex')}${path.extname(target) || '.glb'}`,
  );
  await fs.copyFile(source, temp);
  await fs.rename(temp, target);
  MODEL_VERSION_CACHE.clear();
}

async function deleteModelSnapshot(snapshot) {
  const file = safeJoin(DATA_DIR, snapshot);
  if (!file) return;
  await fs.unlink(file);
}

async function modelVersion(name) {
  if (!name) return null;
  const file = safeJoin(MODELS_DIR, name);
  if (!file) return null;
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const key = `${file}:${stat.size}:${stat.mtimeMs}`;
  if (MODEL_VERSION_CACHE.has(key)) return MODEL_VERSION_CACHE.get(key);
  if (MODEL_VERSION_CACHE.size > 100) MODEL_VERSION_CACHE.clear();
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const digest = hash.digest('hex');
  MODEL_VERSION_CACHE.set(key, digest);
  return digest;
}

async function sendFile(req, res, file, { cache = false } = {}) {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const headers = {
    'content-type': mimeFor(file),
    'content-length': stat.size,
    'cache-control': cache ? 'public, max-age=3600' : 'no-store',
    'last-modified': stat.mtime.toUTCString(),
  };
  if (cache) headers.etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  createReadStream(file).pipe(res);
  return true;
}

// --- server-sent events -----------------------------------------------------

const sseClients = new Set();

function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

setInterval(() => broadcast('ping', { at: Date.now() }), 20000).unref();

// --- Blender health probe ---------------------------------------------------

let blenderCache = { at: 0, online: false };

function probeBlender() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: BLENDER_HOST, port: BLENDER_PORT });
    let settled = false;
    const done = (online) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(online);
    };
    socket.setTimeout(600);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function blenderHealth() {
  if (Date.now() - blenderCache.at > 2000) {
    blenderCache = { at: Date.now(), online: await probeBlender() };
  }
  return {
    online: blenderCache.online,
    host: BLENDER_HOST,
    port: BLENDER_PORT,
  };
}

// --- application ------------------------------------------------------------

const store = new CommentStore({
  dataDir: DATA_DIR,
  shotsDir: SHOTS_DIR,
  feedbackFile: FEEDBACK_FILE,
});
const agent = new AgentCoordinator({ dataDir: DATA_DIR });

function modelName(value) {
  const requested = String(value ?? '').trim();
  const name = path.basename(requested);
  if (
    !name ||
    name !== requested ||
    name.startsWith('.') ||
    /[\\/\0]/.test(name) ||
    !/\.(glb|gltf)$/i.test(name)
  ) {
    throw new HttpError(400, 'name must be a .glb or .gltf filename without a path');
  }
  return name;
}

async function saveModelUpload(req, name, overwrite) {
  const target = path.join(MODELS_DIR, name);
  const exists = await fs
    .stat(target)
    .then(() => true)
    .catch(() => false);
  if (exists && !overwrite) throw new HttpError(409, `${name} already exists`);

  const temp = path.join(
    MODELS_DIR,
    `.upload-${process.pid}-${randomBytes(6).toString('hex')}.tmp`,
  );
  let size = 0;
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;
      if (size > MAX_MODEL_BYTES) {
        callback(new HttpError(413, 'model is too large'));
        return;
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(req, limiter, createWriteStream(temp, { flags: 'wx' }));
    if (!size) throw new HttpError(400, 'model file is empty');

    if (/\.glb$/i.test(name)) {
      const handle = await fs.open(temp, 'r');
      try {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(4), 0, 4, 0);
        if (bytesRead < 4 || buffer.toString('ascii') !== 'glTF') {
          throw new HttpError(400, 'not a valid GLB file');
        }
      } finally {
        await handle.close();
      }
    } else {
      const raw = await fs.readFile(temp, 'utf8');
      let gltf;
      try {
        gltf = JSON.parse(raw);
      } catch {
        throw new HttpError(400, 'not a valid glTF JSON file');
      }
      if (!gltf || typeof gltf !== 'object' || !gltf.asset) {
        throw new HttpError(400, 'not a valid glTF JSON file');
      }
      const external = [...(gltf.buffers ?? []), ...(gltf.images ?? [])].some(
        (resource) => resource.uri && !String(resource.uri).startsWith('data:'),
      );
      if (external) {
        throw new HttpError(400, 'upload a self-contained GLB or a data-URI glTF');
      }
    }

    if (overwrite) {
      await fs.rename(temp, target);
    } else {
      try {
        await fs.link(temp, target);
      } catch (error) {
        if (error.code === 'EEXIST') throw new HttpError(409, `${name} already exists`);
        throw error;
      }
      await fs.unlink(temp).catch(() => {});
    }
  } catch (error) {
    await fs.unlink(temp).catch(() => {});
    throw error;
  }

  const stat = await fs.stat(target);
  return {
    name,
    url: `/models/${encodeURIComponent(name)}`,
    size: stat.size,
    modified: stat.mtimeMs,
  };
}

async function handleApi(req, res, pathname, url) {
  if (pathname === '/api/health' && req.method === 'GET') {
    const models = await listModels();
    return sendJson(res, 200, {
      ok: true,
      blender: await blenderHealth(),
      models: models.length,
      openComments: store.list().filter((c) => !c.resolved).length,
      feedbackFile: FEEDBACK_FILE,
    });
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    return sendJson(res, 200, {
      models: await listModels(),
      comments: store.list().map(serializeComment),
      activeModel: store.activeModel,
      feedbackFile: FEEDBACK_FILE,
      agent: agent.summary(store.list()),
    });
  }

  if (pathname === '/api/agent/state' && req.method === 'GET') {
    return sendJson(res, 200, agent.summary(store.list()));
  }

  if (pathname === '/api/agent/next' && req.method === 'GET') {
    const waitSeconds = Math.min(
      Math.max(Number(url.searchParams.get('wait') ?? 0) || 0, 0),
      60,
    );
    const leaseSeconds = Math.min(
      Math.max(Number(url.searchParams.get('lease') ?? 900) || 900, 1),
      86400,
    );
    const result = await agent.claimNext({
      getComments: () => store.list(),
      getModelVersion: modelVersion,
      getActiveModel: () => store.activeModel,
      snapshotModel,
      waitMs: waitSeconds * 1000,
      leaseMs: leaseSeconds * 1000,
      owner: url.searchParams.get('owner'),
    });
    if (!result) return sendJson(res, 200, { claim: null, note: null });
    broadcast('agent', {
      at: Date.now(),
      action: 'claimed',
      claim: result.claim,
      commentId: result.claim.commentId,
    });
    const note = serializeComment(result.comment);
    note.screenshotPath = result.comment.screenshot
      ? path.join(SHOTS_DIR, path.basename(result.comment.screenshot))
      : null;
    return sendJson(res, 200, { claim: result.claim, note });
  }

  const undoMatch = /^\/api\/agent\/comments\/([A-Za-z0-9_-]+)\/undo$/.exec(pathname);
  if (undoMatch && req.method === 'POST') {
    const body = await readJson(req);
    const result = await agent.undo(undoMatch[1], {
      confirm: body.confirm === true,
      restoreSnapshot: restoreModelSnapshot,
      deleteSnapshot: deleteModelSnapshot,
    });
    broadcast('agent', {
      at: Date.now(),
      action: 'undone',
      commentId: result.commentId,
      reverted: result.reverted,
    });
    broadcast('models', { at: Date.now(), undone: result.commentId });
    return sendJson(res, 200, result);
  }

  const claimMatch = /^\/api\/agent\/claims\/([A-Za-z0-9_-]+)\/(complete|release)$/.exec(
    pathname,
  );
  if (claimMatch && req.method === 'POST') {
    const claimId = claimMatch[1];
    if (claimMatch[2] === 'complete') {
      const body = await readJson(req);
      const result = await agent.complete(claimId, body, {
        comments: store.list(),
        getModelVersion: modelVersion,
      });
      broadcast('agent', {
        at: Date.now(),
        action: 'completed',
        claimId,
        commentId: result.claim.commentId,
        status: result.handled.status,
      });
      return sendJson(res, 200, {
        claim: result.claim,
        handled: result.handled,
        note: serializeComment(result.comment),
      });
    }
    const claim = await agent.release(claimId);
    broadcast('agent', {
      at: Date.now(),
      action: 'released',
      claimId,
      commentId: claim.commentId,
    });
    return sendJson(res, 200, { claim });
  }

  if (pathname === '/api/models' && req.method === 'GET') {
    return sendJson(res, 200, { models: await listModels() });
  }

  if (pathname === '/api/models' && req.method === 'POST') {
    const name = modelName(url.searchParams.get('name'));
    const overwrite = url.searchParams.get('overwrite') === '1';
    const model = await saveModelUpload(req, name, overwrite);
    broadcast('models', { at: Date.now(), uploaded: model.name });
    return sendJson(res, 201, { model });
  }

  if (pathname === '/api/comments' && req.method === 'GET') {
    return sendJson(res, 200, { comments: store.list().map(serializeComment) });
  }

  if (pathname === '/api/comments' && req.method === 'POST') {
    const body = await readJson(req);
    const comment = await store.add(body);
    broadcast('comments', { at: Date.now() });
    return sendJson(res, 201, { comment: serializeComment(comment) });
  }

  if (pathname === '/api/active-model' && req.method === 'POST') {
    const body = await readJson(req);
    const activeModel = await store.setActiveModel(body.model ?? null);
    return sendJson(res, 200, { activeModel });
  }

  if (pathname === '/api/feedback' && req.method === 'GET') {
    const markdown = store.feedback();
    return sendText(res, 200, markdown, 'text/markdown; charset=utf-8');
  }

  if (pathname === '/api/reload' && req.method === 'POST') {
    broadcast('models', { at: Date.now(), manual: true });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    sseClients.add(res);
    const close = () => sseClients.delete(res);
    req.on('close', close);
    res.on('close', close);
    return;
  }

  const commentMatch = /^\/api\/comments\/([A-Za-z0-9_-]+)$/.exec(pathname);
  if (commentMatch && req.method === 'PATCH') {
    const body = await readJson(req);
    const comment = await store.update(commentMatch[1], body);
    broadcast('comments', { at: Date.now() });
    return sendJson(res, 200, { comment: serializeComment(comment) });
  }

  if (commentMatch && req.method === 'DELETE') {
    await store.remove(commentMatch[1]);
    broadcast('comments', { at: Date.now() });
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: 'unknown API endpoint' });
}

async function handleStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendText(res, 405, 'method not allowed');
  }

  let file = null;
  let cache = false;

  if (pathname === '/' || pathname === '/index.html') {
    file = path.join(WEB_DIR, 'index.html');
  } else if (pathname.startsWith('/vendor/three/')) {
    file = safeJoin(THREE_BUILD, pathname.slice('/vendor/three/'.length));
    cache = true;
  } else if (pathname.startsWith('/vendor/addons/')) {
    file = safeJoin(THREE_ADDONS, pathname.slice('/vendor/addons/'.length));
    cache = true;
  } else if (pathname.startsWith('/models/')) {
    file = safeJoin(MODELS_DIR, pathname.slice('/models/'.length));
  } else if (pathname.startsWith('/shots/')) {
    file = safeJoin(SHOTS_DIR, pathname.slice('/shots/'.length));
  } else if (pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  } else {
    file = safeJoin(WEB_DIR, pathname.slice(1));
  }

  if (!file) return sendText(res, 404, 'not found');
  const served = await sendFile(req, res, file, { cache });
  if (!served) return sendText(res, 404, 'not found');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, url);
    } else {
      await handleStatic(req, res, pathname);
    }
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    if (status >= 500) console.error('[3d-assist]', error);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    sendJson(res, status, {
      error: status >= 500 ? 'internal server error' : error.message,
    });
  }
});

let reloadTimer;
function watchModels() {
  try {
    watch(MODELS_DIR, { recursive: true }, () => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => broadcast('models', { at: Date.now() }), 300);
    });
  } catch (error) {
    console.warn('[3d-assist] model watching unavailable:', error.message);
  }
}

async function main() {
  await fs.mkdir(MODELS_DIR, { recursive: true });
  await store.init();
  await agent.init();
  watchModels();

  server.listen(PORT, HOST, () => {
    console.log(`[3d-assist] viewer  http://${HOST}:${PORT}`);
    console.log(`[3d-assist] feedback ${FEEDBACK_FILE}`);
    console.log(
      `[3d-assist] blender  ${BLENDER_HOST}:${BLENDER_PORT} (viewer will show online/offline)`,
    );
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}

main().catch((error) => {
  console.error('[3d-assist] failed to start:', error);
  process.exit(1);
});
