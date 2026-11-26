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
  help: false,
};

function usage() {
  return `Usage: npm run feedback -- [options]

Print the reviewer feedback that the 3d-assist server keeps in FEEDBACK.md.

Options:
  --url <url>       Server base URL (default ${DEFAULTS.url})
  --file <path>     Read a local markdown file instead of the server
  --json            Print /api/state as JSON (open and resolved notes)
  --watch           Re-print whenever the feedback changes
  --interval <ms>   Poll interval for --watch (default ${DEFAULTS.interval})
  -h, --help        Show this help

The markdown output is the agent-facing contract: open notes, world-space pins,
camera state and absolute screenshot paths.`;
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
    if (arg === '--url') options.url = readValue();
    else if (arg.startsWith('--url=')) options.url = arg.slice('--url='.length);
    else if (arg === '--file') options.file = readValue();
    else if (arg.startsWith('--file=')) options.file = arg.slice('--file='.length);
    else if (arg === '--json') options.json = true;
    else if (arg === '--watch') options.watch = true;
    else if (arg === '--interval') options.interval = Number(readValue());
    else if (arg.startsWith('--interval=')) options.interval = Number(arg.slice('--interval='.length));
    else if (arg === '-h' || arg === '--help') options.help = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  if (!Number.isFinite(options.interval) || options.interval < 250) {
    throw new Error('--interval must be at least 250ms');
  }
  return options;
}

function endpoint(options, pathname) {
  return new URL(pathname, options.url.endsWith('/') ? options.url : `${options.url}/`);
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
    const raw = await readServer(options, '/api/state');
    return `${JSON.stringify(JSON.parse(raw), null, 2)}\n`;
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

  if (!options.watch) {
    try {
      process.stdout.write(await load(options));
    } catch (error) {
      process.stderr.write(`[3d-assist] could not read feedback: ${error.message}\n`);
      process.exitCode = 1;
    }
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
}

main();
