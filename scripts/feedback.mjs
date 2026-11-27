#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.PORT || '3001';
const DEFAULTS = {
  url: process.env.FEEDBACK_URL || `http://127.0.0.1:${PORT}`,
  file: null,
  json: false,
  watch: false,
  interval: 2000,
  next: false,
  wait: null,
  lease: 900,
  owner: process.env.AGENT_OWNER || null,
  complete: null,
  release: null,
  undo: null,
  confirm: false,
  status: 'done',
  summary: null,
  agentState: false,
  help: false,
};

function usage() {
  return `Usage: npm run feedback -- [options]

Print feedback, or claim and complete notes from an agent loop.

Feedback:
  --file <path>       Read a local markdown file instead of the server
  --json              Print /api/state as JSON
  --watch             Re-print whenever the feedback changes
  --interval <ms>     Poll interval for --watch (default ${DEFAULTS.interval})

Agent queue:
  --next              Claim the next unhandled note
  --wait [seconds]    With --next, long-poll for work (default 25)
  --lease <seconds>   Claim lease before it returns to the queue (default ${DEFAULTS.lease})
  --owner <label>     Optional harness name recorded on the claim
  --complete <claim>  Mark a claim done, blocked, or skipped
  --status <status>   done | blocked | skipped (default done)
  --summary <text>    Optional completion note recorded in agent state
  --release <claim>   Return a claimed note to the queue
  --undo <note>       Restore the model snapshot taken before a handled note
  --confirm           Allow undo to revert later notes on the same model
  --agent-state       Print the current agent queue state

Common:
  --url <url>         Server base URL (default ${DEFAULTS.url})
  -h, --help          Show this help

A done completion is rejected unless the model file was re-exported. Notes are
not resolved automatically; the reviewer resolves them after verification.`;
}

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const readValue = () => {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      index += 1;
      return value;
    };
    const readOptionalNumber = (fallback) => {
      const value = argv[index + 1];
      if (value && !value.startsWith('--') && Number.isFinite(Number(value))) {
        index += 1;
        return Number(value);
      }
      return fallback;
    };
    if (arg === '--url') options.url = readValue();
    else if (arg.startsWith('--url=')) options.url = arg.slice('--url='.length);
    else if (arg === '--file') options.file = readValue();
    else if (arg.startsWith('--file=')) options.file = arg.slice('--file='.length);
    else if (arg === '--json') options.json = true;
    else if (arg === '--watch') options.watch = true;
    else if (arg === '--interval') options.interval = Number(readValue());
    else if (arg.startsWith('--interval=')) options.interval = Number(arg.slice('--interval='.length));
    else if (arg === '--next') options.next = true;
    else if (arg === '--wait') options.wait = readOptionalNumber(25);
    else if (arg.startsWith('--wait=')) options.wait = Number(arg.slice('--wait='.length));
    else if (arg === '--lease') options.lease = Number(readValue());
    else if (arg.startsWith('--lease=')) options.lease = Number(arg.slice('--lease='.length));
    else if (arg === '--owner') options.owner = readValue();
    else if (arg.startsWith('--owner=')) options.owner = arg.slice('--owner='.length);
    else if (arg === '--complete') options.complete = readValue();
    else if (arg.startsWith('--complete=')) options.complete = arg.slice('--complete='.length);
    else if (arg === '--release') options.release = readValue();
    else if (arg.startsWith('--release=')) options.release = arg.slice('--release='.length);
    else if (arg === '--undo') options.undo = readValue();
    else if (arg.startsWith('--undo=')) options.undo = arg.slice('--undo='.length);
    else if (arg === '--confirm') options.confirm = true;
    else if (arg === '--status') options.status = readValue();
    else if (arg.startsWith('--status=')) options.status = arg.slice('--status='.length);
    else if (arg === '--summary') options.summary = readValue();
    else if (arg.startsWith('--summary=')) options.summary = arg.slice('--summary='.length);
    else if (arg === '--agent-state') options.agentState = true;
    else if (arg === '-h' || arg === '--help') options.help = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  if (!Number.isFinite(options.interval) || options.interval < 250) {
    throw new Error('--interval must be at least 250ms');
  }
  if (!Number.isFinite(options.lease) || options.lease < 1) {
    throw new Error('--lease must be at least 1 second');
  }
  if (!['done', 'blocked', 'skipped'].includes(options.status)) {
    throw new Error('--status must be done, blocked, or skipped');
  }
  const modes = [
    options.next,
    Boolean(options.complete),
    Boolean(options.release),
    Boolean(options.undo),
    options.agentState,
    options.watch,
  ].filter(Boolean).length;
  if (modes > 1) throw new Error('choose only one of --next, --complete, --release, --agent-state, --watch');
  return options;
}

function endpoint(options, pathname) {
  return new URL(pathname, options.url.endsWith('/') ? options.url : `${options.url}/`);
}

async function fetchJson(options, pathname, { method = 'GET', body = null, timeout = 10000 } = {}) {
  const init = {
    method,
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeout),
  };
  if (body != null) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(endpoint(options, pathname), init);
  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    throw new Error(payload?.error || `${pathname} returned ${response.status}`);
  }
  return payload;
}

async function readServer(options, pathname) {
  const response = await fetch(endpoint(options, pathname), {
    headers: { accept: 'application/json, text/markdown' },
    signal: AbortSignal.timeout(3500),
  });
  if (!response.ok) throw new Error(`${pathname} returned ${response.status}`);
  return response.text();
}

async function readLocal(file) {
  return readFile(file || path.join(ROOT, 'FEEDBACK.md'), 'utf8');
}

async function readMarkdown(options) {
  if (options.file) return readLocal(options.file);
  try {
    return await readServer(options, '/api/feedback');
  } catch (error) {
    const local = await readLocal(null).catch(() => null);
    if (local != null) {
      const file = path.join(ROOT, 'FEEDBACK.md');
      process.stderr.write(
        `[3d-assist] ${options.url} unavailable (${error.message}); reading ${file}\n`,
      );
      return local;
    }
    throw error;
  }
}

async function readJson(options) {
  if (options.file) {
    const raw = await readLocal(options.file);
    return JSON.stringify({ source: options.file, feedback: raw.trim() }, null, 2);
  }
  try {
    const payload = await fetchJson(options, '/api/state');
    return `${JSON.stringify(payload, null, 2)}\n`;
  } catch (error) {
    const file = path.join(ROOT, '.data', 'comments.json');
    const raw = await readFile(file, 'utf8').catch(() => null);
    if (raw == null) throw error;
    process.stderr.write(
      `[3d-assist] ${options.url} unavailable (${error.message}); reading ${file}\n`,
    );
    return `${JSON.stringify({ source: file, ...JSON.parse(raw) }, null, 2)}\n`;
  }
}

function load(options) {
  return options.json ? readJson(options) : readMarkdown(options);
}

async function printJson(promise) {
  const payload = await promise;
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[3d-assist] ${error.message}\n\n${usage()}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  try {
    if (options.next) {
      const params = new URLSearchParams({
        wait: String(options.wait ?? 0),
        lease: String(options.lease),
      });
      if (options.owner) params.set('owner', options.owner);
      await printJson(
        fetchJson(options, `/api/agent/next?${params.toString()}`, {
          timeout: ((options.wait ?? 0) + 20) * 1000,
        }),
      );
      return;
    }

    if (options.complete) {
      await printJson(
        fetchJson(options, `/api/agent/claims/${encodeURIComponent(options.complete)}/complete`, {
          method: 'POST',
          body: { status: options.status, summary: options.summary },
        }),
      );
      return;
    }

    if (options.release) {
      await printJson(
        fetchJson(options, `/api/agent/claims/${encodeURIComponent(options.release)}/release`, {
          method: 'POST',
          body: {},
        }),
      );
      return;
    }

    if (options.undo) {
      await printJson(
        fetchJson(options, `/api/agent/comments/${encodeURIComponent(options.undo)}/undo`, {
          method: 'POST',
          body: { confirm: options.confirm === true },
        }),
      );
      return;
    }

    if (options.agentState) {
      await printJson(fetchJson(options, '/api/agent/state'));
      return;
    }

    if (!options.watch) {
      process.stdout.write(await load(options));
      return;
    }

    let last = null;
    let first = true;
    const tick = async () => {
      try {
        const text = await load(options);
        if (text === last) return;
        last = text;
        if (!first) {
          if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
          else process.stdout.write(`\n--- updated ${new Date().toLocaleTimeString()} ---\n\n`);
        }
        process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
        first = false;
      } catch (error) {
        process.stderr.write(`[3d-assist] ${error.message}\n`);
      }
    };

    await tick();
    const timer = setInterval(tick, options.interval);
    const stop = () => {
      clearInterval(timer);
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (error) {
    process.stderr.write(`[3d-assist] ${error.message}\n`);
    process.exitCode = 1;
  }
}

main();
