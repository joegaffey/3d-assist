import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { HttpError } from './store.mjs';

const STATUSES = new Set(['done', 'blocked', 'skipped']);
const DEFAULT_LEASE_MS = 15 * 60 * 1000;
const MAX_LEASE_MS = 24 * 60 * 60 * 1000;

function revisionOf(comment) {
  return String(comment.updatedAt ?? comment.createdAt ?? '');
}

function cleanText(value, max = 2000) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
}

async function writeAtomic(file, data) {
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, data);
  await fs.rename(temp, file);
}

export class AgentCoordinator {
  constructor({ dataDir, stateFile }) {
    this.dataDir = dataDir;
    this.stateFile = stateFile ?? path.join(dataDir, 'agent-state.json');
    this.claims = {};
    this.handled = {};
    this.lock = Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.stateFile, 'utf8');
      const parsed = JSON.parse(raw);
      this.claims =
        parsed && typeof parsed.claims === 'object' && parsed.claims ? parsed.claims : {};
      this.handled =
        parsed && typeof parsed.handled === 'object' && parsed.handled ? parsed.handled : {};
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn('[3d-assist] could not read agent state:', error.message);
      }
    }
    if (this.pruneExpired()) await this.persist();
  }

  withLock(fn) {
    const run = this.lock.then(fn, fn);
    this.lock = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  pruneExpired(now = Date.now()) {
    let changed = false;
    for (const [claimId, claim] of Object.entries(this.claims)) {
      const expiresAt = Date.parse(claim.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= now) {
        delete this.claims[claimId];
        changed = true;
      }
    }
    return changed;
  }

  isHandled(comment) {
    const handled = this.handled[comment.id];
    return Boolean(handled && handled.revision === revisionOf(comment));
  }

  summary(comments) {
    this.pruneExpired();
    const byId = new Map(comments.map((comment) => [comment.id, comment]));
    const status = {};

    for (const claim of Object.values(this.claims)) {
      if (!byId.has(claim.commentId)) continue;
      status[claim.commentId] = {
        status: 'working',
        claimId: claim.claimId,
        owner: claim.owner,
        model: claim.model,
        modelVersion: claim.modelVersion,
        claimedAt: claim.claimedAt,
        expiresAt: claim.expiresAt,
        undoable: false,
      };
    }

    for (const [commentId, handled] of Object.entries(this.handled)) {
      const comment = byId.get(commentId);
      if (!comment || handled.revision !== revisionOf(comment)) continue;
      status[commentId] = {
        status: handled.status,
        owner: handled.owner,
        model: handled.model,
        modelVersion: handled.modelVersion,
        summary: handled.summary,
        completedAt: handled.completedAt,
        undoable: Boolean(handled.snapshot),
      };
    }

    const claimed = new Set(Object.values(this.claims).map((claim) => claim.commentId));
    const pending = comments.filter(
      (comment) => !comment.resolved && !claimed.has(comment.id) && !status[comment.id],
    ).length;

    return {
      pending,
      working: Object.keys(this.claims).length,
      handled: Object.keys(this.handled).length,
      claims: Object.values(this.claims),
      status,
    };
  }

  async persist() {
    await writeAtomic(
      this.stateFile,
      `${JSON.stringify(
        { version: 1, claims: this.claims, handled: this.handled },
        null,
        2,
      )}\n`,
    );
  }

  async claimNext({
    getComments,
    getModelVersion,
    getActiveModel = () => null,
    snapshotModel = async () => null,
    waitMs = 0,
    leaseMs = DEFAULT_LEASE_MS,
    owner = null,
  }) {
    const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
    const lease = Math.min(Math.max(Number(leaseMs) || DEFAULT_LEASE_MS, 1000), MAX_LEASE_MS);

    while (true) {
      const result = await this.withLock(async () => {
        this.pruneExpired();
        const comments = getComments();
        const claimed = new Set(
          Object.values(this.claims).map((claim) => claim.commentId),
        );
        const eligible = comments
          .filter(
            (comment) =>
              !comment.resolved && !claimed.has(comment.id) && !this.isHandled(comment),
          )
          .sort((a, b) =>
            String(a.createdAt).localeCompare(String(b.createdAt)),
          );
        if (!eligible.length) return null;

        const comment = eligible[0];
        const model = comment.model || getActiveModel() || null;
        const modelVersion = model ? await getModelVersion(model) : null;

        const fresh = getComments().find((item) => item.id === comment.id);
        if (
          !fresh ||
          fresh.resolved ||
          revisionOf(fresh) !== revisionOf(comment)
        ) {
          return null;
        }

        const now = Date.now();
        const claimId = `clm_${randomBytes(5).toString('hex')}`;
        const snapshot = model ? await snapshotModel(claimId, model) : null;
        const claim = {
          claimId,
          commentId: comment.id,
          revision: revisionOf(comment),
          model,
          modelVersion,
          snapshot,
          owner: cleanText(owner, 120),
          claimedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + lease).toISOString(),
        };
        this.claims[claim.claimId] = claim;
        await this.persist();
        return { claim, comment };
      });

      if (result) return result;
      if (Date.now() >= deadline) return null;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))),
      );
    }
  }

  async complete(
    claimId,
    { status = 'done', summary = null } = {},
    { comments, getModelVersion },
  ) {
    if (!STATUSES.has(status)) throw new HttpError(400, 'invalid completion status');

    return this.withLock(async () => {
      this.pruneExpired();
      const claim = this.claims[claimId];
      if (!claim) throw new HttpError(409, 'claim not found or expired');

      const comment = comments.find((item) => item.id === claim.commentId);
      if (!comment) {
        delete this.claims[claimId];
        await this.persist();
        throw new HttpError(404, 'note no longer exists');
      }
      if (revisionOf(comment) !== claim.revision) {
        delete this.claims[claimId];
        await this.persist();
        throw new HttpError(409, 'note changed since it was claimed');
      }

      let modelVersion = null;
      if (claim.model) {
        modelVersion = await getModelVersion(claim.model);
      }

      if (status === 'done') {
        if (!claim.model) throw new HttpError(409, 'note has no model to verify');
        if (!modelVersion) throw new HttpError(409, 'model file is missing');
        if (modelVersion === claim.modelVersion) {
          throw new HttpError(409, 'model was not re-exported');
        }
      }

      const handled = {
        commentId: claim.commentId,
        revision: claim.revision,
        status,
        model: claim.model,
        modelVersion,
        claimedVersion: claim.modelVersion,
        snapshot: claim.snapshot ?? null,
        owner: claim.owner,
        summary: cleanText(summary, 2000),
        completedAt: new Date().toISOString(),
      };
      this.handled[claim.commentId] = handled;
      delete this.claims[claimId];
      await this.persist();
      return { claim, handled, comment };
    });
  }

  async release(claimId) {
    return this.withLock(async () => {
      const claim = this.claims[claimId];
      if (!claim) throw new HttpError(404, 'claim not found');
      delete this.claims[claimId];
      await this.persist();
      return claim;
    });
  }

  async undo(commentId, { confirm = false, restoreSnapshot, deleteSnapshot } = {}) {
    return this.withLock(async () => {
      this.pruneExpired();
      const handled = this.handled[commentId];
      if (!handled) throw new HttpError(404, 'note has no handled revision');
      if (!handled.snapshot) throw new HttpError(409, 'no undo snapshot for this note');
      if (typeof restoreSnapshot !== 'function') {
        throw new HttpError(500, 'undo restore is not configured');
      }

      const completedAt = Date.parse(handled.completedAt) || 0;
      const affected = Object.entries(this.handled)
        .filter(([, item]) => {
          if (item.model !== handled.model) return false;
          return (Date.parse(item.completedAt) || 0) >= completedAt;
        })
        .sort((a, b) => String(a[1].completedAt).localeCompare(String(b[1].completedAt)));
      const later = affected.filter(([id]) => id !== commentId);
      if (later.length && !confirm) {
        throw new HttpError(
          409,
          `undo will also revert ${later.length} later note${later.length === 1 ? '' : 's'}: ${later
            .map(([id]) => id)
            .join(', ')}`,
        );
      }

      await restoreSnapshot(handled.snapshot, handled.model);
      for (const [id, item] of affected) {
        if (item.snapshot && typeof deleteSnapshot === 'function') {
          await deleteSnapshot(item.snapshot).catch(() => {});
        }
        delete this.handled[id];
      }
      await this.persist();
      return {
        commentId,
        model: handled.model,
        snapshot: handled.snapshot,
        reverted: affected.map(([id]) => id),
      };
    });
  }
}
