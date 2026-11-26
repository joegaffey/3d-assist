import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { formatFeedback } from './feedback.mjs';

const MAX_TEXT = 4000;
const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const KINDS = new Set(['feedback', 'instruction', 'note']);

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function badRequest(message) {
  return new HttpError(400, message);
}

function cleanString(value, max) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
}

function cleanPoint(value) {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const point = value.map(Number);
  if (!point.every(Number.isFinite)) return null;
  return point.map((n) => Math.round(n * 10000) / 10000);
}

function cleanIndex(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 0xffffffff) return null;
  return number;
}

function cleanPick(value) {
  if (!value || typeof value !== 'object') return null;
  const type = value.type === 'face' || value.type === 'vertex' ? value.type : null;
  if (!type) return null;

  const faceIndex = cleanIndex(value.faceIndex);
  const vertexIndex = cleanIndex(value.vertexIndex);
  if (type === 'face' && faceIndex == null) return null;
  if (type === 'vertex' && vertexIndex == null) return null;

  const indices = Array.isArray(value.vertexIndices)
    ? value.vertexIndices.map(cleanIndex)
    : [];
  const vertexIndices =
    indices.length === 3 && indices.every((index) => index != null) ? indices : null;

  const points = Array.isArray(value.triangle) ? value.triangle.map(cleanPoint) : [];
  const triangle = points.length === 3 && points.every(Boolean) ? points : null;

  const barycentricValues = Array.isArray(value.barycentric)
    ? value.barycentric.map(Number)
    : [];
  const barycentric =
    barycentricValues.length === 3 && barycentricValues.every(Number.isFinite)
      ? barycentricValues.map((number) => Math.round(number * 10000) / 10000)
      : null;

  return { type, faceIndex, vertexIndex, vertexIndices, triangle, barycentric };
}

function cleanCamera(value) {
  if (!value || typeof value !== 'object') return null;
  const position = cleanPoint(value.position);
  const target = cleanPoint(value.target);
  if (!position || !target) return null;
  const fov = Number(value.fov);
  return {
    position,
    target,
    fov: Number.isFinite(fov) ? Math.round(fov * 100) / 100 : 45,
  };
}

async function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

export function serializeComment(comment) {
  return {
    ...comment,
    screenshotUrl: comment.screenshot ? `/${comment.screenshot}` : null,
  };
}

export class CommentStore {
  constructor({ dataDir, shotsDir, feedbackFile }) {
    this.dataDir = dataDir;
    this.shotsDir = shotsDir;
    this.feedbackFile = feedbackFile;
    this.commentsFile = path.join(dataDir, 'comments.json');
    this.comments = [];
    this.activeModel = null;
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.mkdir(this.shotsDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.commentsFile, 'utf8');
      const parsed = JSON.parse(raw);
      this.comments = Array.isArray(parsed.comments) ? parsed.comments : [];
      this.activeModel = parsed.activeModel ?? null;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn('[3d-assist] could not read comments:', error.message);
      }
    }
    await this.writeFeedback();
  }

  list() {
    return [...this.comments];
  }

  get(id) {
    return this.comments.find((comment) => comment.id === id) ?? null;
  }

  async add(input = {}) {
    const text = cleanString(input.text, MAX_TEXT);
    if (!text) throw badRequest('text is required');

    const kind = KINDS.has(input.kind) ? input.kind : 'feedback';
    const id = `c_${randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();

    const comment = {
      id,
      createdAt: now,
      updatedAt: now,
      kind,
      text,
      objectName: cleanString(input.objectName, 200),
      point: cleanPoint(input.point),
      pick: cleanPick(input.pick),
      camera: cleanCamera(input.camera),
      model: cleanString(input.model, 300),
      resolved: false,
      screenshot: await this.saveScreenshot(id, input.screenshot),
    };

    this.comments.push(comment);
    await this.persist();
    return comment;
  }

  async update(id, patch = {}) {
    const comment = this.get(id);
    if (!comment) throw new HttpError(404, 'comment not found');

    let changed = false;
    if (typeof patch.resolved === 'boolean' && patch.resolved !== comment.resolved) {
      comment.resolved = patch.resolved;
      changed = true;
    }
    if (patch.text != null) {
      const text = cleanString(patch.text, MAX_TEXT);
      if (!text) throw badRequest('text cannot be empty');
      if (text !== comment.text) {
        comment.text = text;
        changed = true;
      }
    }
    if (patch.kind != null && KINDS.has(patch.kind) && patch.kind !== comment.kind) {
      comment.kind = patch.kind;
      changed = true;
    }

    if (changed) {
      comment.updatedAt = new Date().toISOString();
      await this.persist();
    }
    return comment;
  }

  async remove(id) {
    const index = this.comments.findIndex((comment) => comment.id === id);
    if (index === -1) throw new HttpError(404, 'comment not found');
    const [comment] = this.comments.splice(index, 1);
    if (comment.screenshot) {
      await fs
        .unlink(path.join(this.dataDir, comment.screenshot))
        .catch(() => {});
    }
    await this.persist();
    return comment;
  }

  async setActiveModel(model) {
    const next = cleanString(model, 300);
    if (next === this.activeModel) return this.activeModel;
    this.activeModel = next;
    await this.persist();
    return this.activeModel;
  }

  feedback() {
    return formatFeedback(this.comments, {
      shotsDir: this.shotsDir,
      model: this.activeModel,
    });
  }

  async saveScreenshot(id, dataUrl) {
    if (!dataUrl) return null;
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(
      String(dataUrl),
    );
    if (!match) throw badRequest('screenshot must be a png, jpeg or webp data URL');
    const bytes = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
    if (!bytes.length) throw badRequest('screenshot is empty');
    if (bytes.length > MAX_SCREENSHOT_BYTES) {
      throw new HttpError(413, 'screenshot is too large');
    }
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const relative = `shots/${id}.${ext}`;
    await fs.writeFile(path.join(this.dataDir, relative), bytes);
    return relative;
  }

  async persist() {
    await writeAtomic(
      this.commentsFile,
      `${JSON.stringify(
        { version: 1, activeModel: this.activeModel, comments: this.comments },
        null,
        2,
      )}\n`,
    );
    await this.writeFeedback();
  }

  async writeFeedback() {
    await writeAtomic(this.feedbackFile, this.feedback());
  }
}
