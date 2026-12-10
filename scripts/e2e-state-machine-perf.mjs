/**
 * scripts/e2e-state-machine-perf.mjs
 * ==================================
 * Comprehensive Playwright State-Machine Crawling & Latency Profiling Suite
 * for Anki Deck Hub, Subdecks, Study/Undo, Modal/Popup chains, Card Browser
 * (5 -> 15 -> Next/Prev, filters, sort, reverse-order chains), and Quizlet flows.
 *
 * Usage:
 *   node scripts/e2e-state-machine-perf.mjs [--headed] [--no-autostart]
 *
 * Environment:
 *   E2E_BASE_URL                        Default: http://localhost:3000
 *   PLAYWRIGHT_PATH                     Optional explicit path to playwright/index.mjs
 *   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH Optional explicit Chromium binary path
 *   PLAYWRIGHT_BROWSERS_PATH            Optional ms-playwright browsers directory
 *
 * Thresholds (strict, never relaxed):
 *   - UI / cache interaction: <= 300ms (BOTTLENECK if > 300ms)
 *   - Page / API load:        <= 1000ms (BOTTLENECK if > 1000ms)
 *   - Zero console.error, zero pageerror, zero HTTP/tRPC >= 400
 *   - Exact DB hygiene: 3,873 cards in "4000 Essential English Words" after cleanup
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

// ─────────────────────────────────────────────────────────────────────────────
// Constants & Target Dataset
// ─────────────────────────────────────────────────────────────────────────────
const BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const DEV_LOGIN_EMAIL = 'tuantrung0705@gmail.com';

const ROOT_DECK_ID = 'cmx4wg6p60001ft0gel0vvfeo';
const BOOK1_DECK_ID = 'cmx4wg7ga0007ft0gv1nkoo5n';
const BOOK6_DECK_ID = 'cmx4wgcho04nhft0gww2dlil9';
const EXTRA_DECK_ID = 'cmx4wgde805kfft0gna5b77jf';
const QUIZLET_SET_ID = 'cmwszcmm20006l208085dk7wc';

const EXPECTED_ROOT_TOTAL_CARDS = 3873;
const EXPECTED_ROOT_SUSPENDED = 769;

const UI_THRESHOLD_MS = 300;
const API_THRESHOLD_MS = 1000;

const DECK_META = {
  [ROOT_DECK_ID]: { id: ROOT_DECK_ID, shortName: '4000 Essential English Words', subtreeTerms: 3873 },
  [BOOK1_DECK_ID]: { id: BOOK1_DECK_ID, shortName: '1.Book', subtreeTerms: 601 },
  [BOOK6_DECK_ID]: { id: BOOK6_DECK_ID, shortName: '6.Book', subtreeTerms: 600 },
  [EXTRA_DECK_ID]: { id: EXTRA_DECK_ID, shortName: 'Extra', subtreeTerms: 271 },
};

// ─────────────────────────────────────────────────────────────────────────────
// CLI Argument Parsing
// ─────────────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = {
    headed: false,
    noAutostart: false,
    help: false,
  };
  for (const arg of argv) {
    if (arg === '--headed') opts.headed = true;
    else if (arg === '--no-autostart') opts.noAutostart = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`Unknown CLI option: ${arg}`);
  }
  return opts;
}

// ─────────────────────────────────────────────────────────────────────────────
// Dynamic Playwright & Chromium Resolver
// ─────────────────────────────────────────────────────────────────────────────
function getGlobalNpmRoot() {
  const candidates = [];
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules'));
  }
  try {
    const out = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
    if (out) candidates.push(out);
  } catch {
    // ignore
  }
  return candidates;
}

async function resolvePlaywrightModule() {
  const candidates = [];

  if (process.env.PLAYWRIGHT_PATH) {
    candidates.push({ source: 'PLAYWRIGHT_PATH', filePath: process.env.PLAYWRIGHT_PATH });
  }

  for (const pkg of ['playwright', 'playwright-core']) {
    try {
      const resolved = require.resolve(pkg);
      candidates.push({ source: `local:${pkg}`, filePath: resolved });
    } catch {
      // not local
    }
  }

  const localAppData = process.env.LOCALAPPDATA || '';
  const npxCacheRoots = [
    localAppData ? path.join(localAppData, 'npm-cache', '_npx') : '',
    process.env.HOME ? path.join(process.env.HOME, '.npm', '_npx') : '',
  ].filter(Boolean);

  for (const npxRoot of npxCacheRoots) {
    if (fs.existsSync(npxRoot)) {
      const entries = fs.readdirSync(npxRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
      entries.sort((a, b) => {
        const aTime = fs.statSync(path.join(npxRoot, a.name)).mtimeMs;
        const bTime = fs.statSync(path.join(npxRoot, b.name)).mtimeMs;
        return bTime - aTime;
      });
      for (const entry of entries) {
        for (const pkg of ['playwright', 'playwright-core']) {
          const idx = path.join(npxRoot, entry.name, 'node_modules', pkg, 'index.mjs');
          const cjs = path.join(npxRoot, entry.name, 'node_modules', pkg, 'index.js');
          if (fs.existsSync(idx)) candidates.push({ source: `npx-cache:${pkg}`, filePath: idx });
          else if (fs.existsSync(cjs)) candidates.push({ source: `npx-cache:${pkg}`, filePath: cjs });
        }
      }
    }
  }

  for (const globalRoot of getGlobalNpmRoot()) {
    for (const pkg of ['playwright', 'playwright-core']) {
      const idx = path.join(globalRoot, pkg, 'index.mjs');
      const cjs = path.join(globalRoot, pkg, 'index.js');
      if (fs.existsSync(idx)) candidates.push({ source: `global:${pkg}`, filePath: idx });
      else if (fs.existsSync(cjs)) candidates.push({ source: `global:${pkg}`, filePath: cjs });
    }
  }

  for (const c of candidates) {
    if (c.filePath && fs.existsSync(c.filePath)) {
      const mod = await import(pathToFileURL(c.filePath).href);
      const pw = mod.default?.chromium ? mod.default : mod;
      if (pw?.chromium) {
        return { pw, resolvedFrom: `${c.source} (${c.filePath})` };
      }
    }
  }

  throw new Error('Unable to resolve playwright or playwright-core.');
}

function parseRevisionNumber(dirName) {
  const m = dirName.match(/-(\d+)$/);
  return m ? Number(m[1]) : -1;
}

function findChromiumBinariesInDir(browsersDir, headless) {
  if (!browsersDir || !fs.existsSync(browsersDir)) return null;
  const dirs = fs.readdirSync(browsersDir, { withFileTypes: true }).filter((d) => d.isDirectory());

  const headlessShellDirs = dirs
    .filter((d) => /^chromium_headless_shell-\d+/.test(d.name))
    .sort((a, b) => parseRevisionNumber(b.name) - parseRevisionNumber(a.name));

  const fullChromiumDirs = dirs
    .filter((d) => /^chromium-\d+/.test(d.name))
    .sort((a, b) => parseRevisionNumber(b.name) - parseRevisionNumber(a.name));

  const shellRelPaths =
    process.platform === 'win32'
      ? [path.join('chrome-headless-shell-win64', 'chrome-headless-shell.exe')]
      : process.platform === 'darwin'
        ? [
            path.join('chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
            path.join('chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
          ]
        : [path.join('chrome-headless-shell-linux', 'chrome-headless-shell')];

  const fullRelPaths =
    process.platform === 'win32'
      ? [path.join('chrome-win64', 'chrome.exe'), path.join('chrome-win', 'chrome.exe')]
      : process.platform === 'darwin'
        ? [
            path.join('chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
            path.join('chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
          ]
        : [path.join('chrome-linux', 'chrome')];

  const tryList = headless
    ? [
        ...headlessShellDirs.map((d) => ({ dir: d.name, rels: shellRelPaths })),
        ...fullChromiumDirs.map((d) => ({ dir: d.name, rels: fullRelPaths })),
      ]
    : [...fullChromiumDirs.map((d) => ({ dir: d.name, rels: fullRelPaths }))];

  for (const item of tryList) {
    for (const rel of item.rels) {
      const fullPath = path.join(browsersDir, item.dir, rel);
      if (fs.existsSync(fullPath)) return fullPath;
    }
  }
  return null;
}

function resolveChromiumExecutable(chromium, headless) {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    if (!fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)) {
      throw new Error(`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH does not exist: ${process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}`);
    }
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }

  try {
    const defaultExe = chromium.executablePath();
    if (defaultExe && fs.existsSync(defaultExe)) {
      if (headless || !defaultExe.includes('headless_shell')) {
        return defaultExe;
      }
    }
  } catch {
    // fallback
  }

  const browserRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : null,
    process.env.HOME ? path.join(process.env.HOME, '.cache', 'ms-playwright') : null,
  ].filter(Boolean);

  for (const root of browserRoots) {
    const found = findChromiumBinariesInDir(root, headless);
    if (found) return found;
  }

  throw new Error(`Could not locate Chromium executable in ms-playwright (${browserRoots.join(', ')}).`);
}

async function launchChromiumBrowser(headed = false) {
  const headless = !headed;
  const { pw, resolvedFrom } = await resolvePlaywrightModule();
  const executablePath = resolveChromiumExecutable(pw.chromium, headless);
  const browser = await pw.chromium.launch({ headless, executablePath });
  return { pw, browser, executablePath, resolvedFrom };
}

// ─────────────────────────────────────────────────────────────────────────────
// Production Server Auto-Start / Teardown
// ─────────────────────────────────────────────────────────────────────────────
async function isServerReachable(url) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: ctrl.signal });
    clearTimeout(timer);
    return res.status < 500;
  } catch {
    return false;
  }
}

async function ensureProductionServer(noAutostart) {
  if (await isServerReachable(`${BASE_URL}/api/auth/providers`)) {
    console.log(`[Server] Reusing already-running server at ${BASE_URL}`);
    return null;
  }
  if (noAutostart) {
    throw new Error(`Server at ${BASE_URL} is not reachable and --no-autostart was specified.`);
  }

  const buildIdPath = path.join(REPO_ROOT, 'apps', 'next', '.next', 'BUILD_ID');
  if (!fs.existsSync(buildIdPath)) {
    throw new Error(
      `Production build not found at ${buildIdPath}. Run "bun --cwd apps/next build" first.`,
    );
  }

  console.log('[Server] Starting local production server (bun --cwd apps/next start)...');
  const child = spawn('bun', ['--cwd', 'apps/next', 'start'], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderrBuf = '';
  child.stderr?.on('data', (chunk) => {
    stderrBuf += chunk.toString();
  });

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Production server exited prematurely with code ${child.exitCode}.\n${stderrBuf}`);
    }
    if (await isServerReachable(`${BASE_URL}/api/auth/providers`)) {
      // Warm Next.js /api/trpc bundle & Prisma connection pool once after fresh server boot
      try {
        await fetch(`${BASE_URL}/api/trpc/sync.versions`, { method: 'GET' });
      } catch {
        // ignore warmup error
      }
      console.log(`[Server] Production server ready & warmed at ${BASE_URL} (PID ${child.pid})`);
      return child;
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  stopProductionServer(child);
  throw new Error(`Timed out waiting for production server at ${BASE_URL}.\n${stderrBuf}`);
}

function stopProductionServer(child) {
  if (!child || child.exitCode !== null) return;
  console.log(`[Server] Stopping auto-started production server (PID ${child.pid})...`);
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5000,
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// tRPC & Network Timing Monitor + Zero-Tolerance Error Capture
// ─────────────────────────────────────────────────────────────────────────────
function parseTrpcProcs(urlStr) {
  try {
    const u = new URL(urlStr);
    if (!u.pathname.includes('/api/trpc/')) return [];
    return u.pathname
      .replace(/^.*\/api\/trpc\//, '')
      .split(',')
      .map((s) => decodeURIComponent(s.trim()))
      .filter(Boolean);
  } catch {
    return [];
  }
}

function parseTrpcInputs(req) {
  try {
    const u = new URL(req.url());
    const raw = req.method() === 'GET' ? u.searchParams.get('input') : req.postData();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (u.searchParams.get('batch') === '1' || (parsed && typeof parsed === 'object' && '0' in parsed && !('json' in parsed))) {
      return Object.keys(parsed)
        .sort((a, b) => Number(a) - Number(b))
        .map((k) => parsed[k]?.json ?? parsed[k]);
    }
    return [parsed?.json ?? parsed];
  } catch {
    return [];
  }
}

function extractTrpcResults(procs, body) {
  const out = [];
  if (Array.isArray(body)) {
    for (let i = 0; i < procs.length; i++) {
      out.push({
        proc: procs[i],
        data: body[i]?.result?.data?.json ?? body[i]?.result?.data ?? null,
        error: body[i]?.error ?? null,
      });
    }
  } else if (body && typeof body === 'object' && procs.length > 0) {
    out.push({
      proc: procs[0],
      data: body?.result?.data?.json ?? body?.result?.data ?? null,
      error: body?.error ?? null,
    });
  }
  return out;
}

function createMonitorState() {
  return {
    currentStep: 'INIT',
    consoleErrors: [],
    pageErrors: [],
    httpErrors: [],
    trpcErrors: [],
    trpcRequests: [],
    stepApiTimings: [],
    reqStartMap: new WeakMap(),
    inFlightBrowse: 0,
    createdCards: new Map(),
    pendingUndos: new Map(),
  };
}

function attachPageMonitor(page, state) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      state.consoleErrors.push(`[${state.currentStep}] console.error: ${msg.text()}`);
    }
  });

  page.on('pageerror', (err) => {
    state.pageErrors.push(`[${state.currentStep}] pageerror: ${err?.message || String(err)}`);
  });

  page.on('request', (req) => {
    const url = req.url();
    const startMs = performance.now();
    state.reqStartMap.set(req, startMs);

    const procs = parseTrpcProcs(url);
    if (procs.length === 0) return;
    const inputs = parseTrpcInputs(req);
    if (procs.includes('anki.browseCards')) {
      state.inFlightBrowse += 1;
    }
    state.trpcRequests.push({
      url,
      method: req.method(),
      procs,
      inputs,
      startMs,
    });
  });

  page.on('requestfailed', (req) => {
    const procs = parseTrpcProcs(req.url());
    if (procs.includes('anki.browseCards')) {
      state.inFlightBrowse = Math.max(0, state.inFlightBrowse - 1);
    }
  });

  page.on('response', async (res) => {
    const req = res.request();
    const url = res.url();
    const status = res.status();
    const startMs = state.reqStartMap.get(req);
    const durationMs = startMs !== undefined ? Math.round(performance.now() - startMs) : 0;

    // Zero-tolerance HTTP >= 400 (ignore external non-localhost URLs if any, focus on app origin)
    if (status >= 400 && url.startsWith(BASE_URL)) {
      state.httpErrors.push(`[${state.currentStep}] HTTP ${status} ${req.method()} ${url.replace(BASE_URL, '')} (${durationMs}ms)`);
    }

    const procs = parseTrpcProcs(url);
    if (procs.length === 0) return;

    if (procs.includes('anki.browseCards')) {
      state.inFlightBrowse = Math.max(0, state.inFlightBrowse - 1);
    }

    state.stepApiTimings.push({
      procs: procs.join(','),
      status,
      durationMs,
      method: req.method(),
    });

    try {
      const json = await res.json();
      const decoded = extractTrpcResults(procs, json);
      for (const item of decoded) {
        if (item.error) {
          state.trpcErrors.push(
            `[${state.currentStep}] tRPC error on ${item.proc}: ${JSON.stringify(item.error).slice(0, 200)}`,
          );
          continue;
        }
        if (item.proc === 'anki.addCard' && item.data?.id) {
          state.createdCards.set(item.data.id, {
            termId: item.data.id,
            studySetId: item.data.studySetId || ROOT_DECK_ID,
            word: item.data.word || '',
          });
        } else if (item.proc === 'anki.deleteCard' && item.data?.deletedId) {
          state.createdCards.delete(item.data.deletedId);
        } else if (item.proc === 'anki.submitReview' && item.data?.undoData) {
          state.pendingUndos.set(item.data.undoData.reviewLogId, item.data.undoData);
        } else if (item.proc === 'anki.undoReview') {
          const reqInputs = parseTrpcInputs(req);
          for (const inp of reqInputs) {
            if (inp?.reviewLogId) state.pendingUndos.delete(inp.reviewLogId);
          }
        }
      }
    } catch {
      // ignore non-JSON or aborted response body
    }
  });
}

function resetSpy(state) {
  state.trpcRequests.length = 0;
}

function countProcCalls(state, procName) {
  return state.trpcRequests.filter((r) => r.procs.includes(procName)).length;
}

async function waitForTrpcResponse(page, procName, timeout = 15000) {
  return page.waitForResponse(
    (res) => parseTrpcProcs(res.url()).includes(procName) && res.status() < 500,
    { timeout },
  );
}

async function runOptionalBrowse(page, state, actionFn, { waitWindowMs = 350, timeoutMs = 15000 } = {}) {
  const before = countProcCalls(state, 'anki.browseCards');
  await actionFn();
  const deadlineWaitReq = Date.now() + waitWindowMs;
  while (Date.now() < deadlineWaitReq) {
    if (countProcCalls(state, 'anki.browseCards') > before || state.inFlightBrowse > 0) {
      break;
    }
    await page.waitForTimeout(25);
  }
  const deadlineResp = Date.now() + timeoutMs;
  while (state.inFlightBrowse > 0) {
    if (Date.now() > deadlineResp) {
      throw new Error(`Timed out waiting for in-flight anki.browseCards (${state.inFlightBrowse})`);
    }
    await page.waitForTimeout(25);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Step Runner & Latency Profiler
// ─────────────────────────────────────────────────────────────────────────────
const stepResults = [];

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function assertDomInvariants(page, label) {
  const check = await page.evaluate(() => {
    const nextRoot = document.getElementById('__next');
    const bodyText = (document.body?.innerText || '').trim();
    const hasNextError = /Application error: a client-side exception|500\s*-\s*Internal Server Error|This page could not be found/i.test(
      bodyText,
    );
    const visibleSpinners = Array.from(document.querySelectorAll('.chakra-spinner')).filter((el) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    }).length;
    return {
      hasNextRoot: Boolean(nextRoot),
      textLen: bodyText.length,
      hasNextError,
      visibleSpinners,
    };
  });

  assert(check.hasNextRoot && check.textLen > 10, `${label}: Blank screen or empty #__next root (textLen=${check.textLen})`);
  assert(!check.hasNextError, `${label}: Next.js error boundary rendered`);
  if (check.visibleSpinners > 0) {
    // Allow brief grace if a background spinner is finishing, then assert no stuck spinner
    await page
      .waitForFunction(
        () =>
          Array.from(document.querySelectorAll('.chakra-spinner')).filter((el) => {
            const s = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
          }).length === 0,
        null,
        { timeout: 3000 },
      )
      .catch(() => {
        throw new Error(`${label}: Infinite/stuck loading spinner detected (${check.visibleSpinners} visible)`);
      });
  }
}

/**
 * Measure a state-machine step.
 * @param {string} name
 * @param {'ui' | 'page_api'} category
 * @param {object} page
 * @param {object} state
 * @param {() => Promise<string | void>} fn
 */
async function measureStep(name, category, page, state, fn) {
  state.currentStep = name;
  state.stepApiTimings = [];
  const errSnapshot = {
    console: state.consoleErrors.length,
    page: state.pageErrors.length,
    http: state.httpErrors.length,
    trpc: state.trpcErrors.length,
  };

  const t0 = performance.now();
  try {
    const detail = (await fn()) || '';
    const uiMs = Math.round(performance.now() - t0);

    await assertDomInvariants(page, name);

    const newErrors = [
      ...state.consoleErrors.slice(errSnapshot.console),
      ...state.pageErrors.slice(errSnapshot.page),
      ...state.httpErrors.slice(errSnapshot.http),
      ...state.trpcErrors.slice(errSnapshot.trpc),
    ];
    if (newErrors.length > 0) {
      throw new Error(`Runtime errors in step: ${newErrors.join(' | ')}`);
    }

    const timings = state.stepApiTimings;
    const apiMaxMs = timings.length > 0 ? Math.max(...timings.map((t) => t.durationMs)) : 0;
    const slowApis = timings.filter((t) => t.durationMs > API_THRESHOLD_MS);
    const apiSummary =
      timings.length > 0
        ? timings.map((t) => `${t.procs}:${t.durationMs}ms`).join(', ')
        : 'none/cache';

    const thresholdMs = category === 'ui' ? UI_THRESHOLD_MS : API_THRESHOLD_MS;
    const isBottleneck =
      (category === 'ui' && (uiMs > UI_THRESHOLD_MS || apiMaxMs > API_THRESHOLD_MS)) ||
      (category === 'page_api' && (uiMs > API_THRESHOLD_MS || apiMaxMs > API_THRESHOLD_MS));

    const status = isBottleneck ? 'BOTTLENECK' : 'PASS';
    const record = {
      name,
      category,
      thresholdMs,
      uiMs,
      apiMaxMs,
      apiSummary,
      slowApis,
      status,
      detail,
    };
    stepResults.push(record);

    const icon = status === 'PASS' ? 'PASS' : 'BOTTLENECK';
    console.log(
      `  [${icon}] ${name} | UI=${uiMs}ms | API_MAX=${apiMaxMs}ms (limit ${thresholdMs}ms) | ${detail}${apiSummary !== 'none/cache' ? ` | APIs=[${apiSummary}]` : ''}`,
    );
    return record;
  } catch (err) {
    const uiMs = Math.round(performance.now() - t0);
    const timings = state.stepApiTimings;
    const apiMaxMs = timings.length > 0 ? Math.max(...timings.map((t) => t.durationMs)) : 0;
    const msg = err instanceof Error ? err.message : String(err);
    const record = {
      name,
      category,
      thresholdMs: category === 'ui' ? UI_THRESHOLD_MS : API_THRESHOLD_MS,
      uiMs,
      apiMaxMs,
      apiSummary: timings.map((t) => `${t.procs}:${t.durationMs}ms`).join(', '),
      slowApis: [],
      status: 'FAIL',
      detail: msg,
    };
    stepResults.push(record);
    console.error(`  [FAIL] ${name} | UI=${uiMs}ms | API_MAX=${apiMaxMs}ms — ${msg}`);
    return record;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Domain UI Helpers
// ─────────────────────────────────────────────────────────────────────────────
async function readDeckHubSummary(page, deck) {
  await page
    .getByRole('heading', { name: new RegExp(escapeRegex(deck.shortName), 'i') })
    .first()
    .waitFor({ state: 'visible', timeout: 20000 });

  const totalRegex = new RegExp(`Total cards:\\s*${escapeRegex(deck.subtreeTerms.toLocaleString())}`, 'i');
  await page.getByText(totalRegex).first().waitFor({ state: 'visible', timeout: 15000 });

  await page.waitForFunction(
    () => {
      const labels = ['New', 'Learning', 'To Review'];
      return labels.every((lbl) => {
        const candidates = Array.from(document.querySelectorAll('p, span, div')).filter(
          (n) => n.childNodes.length === 1 && n.textContent?.trim() === lbl,
        );
        return candidates.some((el) => {
          const card = el.closest('div');
          const h = card?.querySelector('h1,h2,h3,h4,h5,h6');
          return h && /^\d[\d,]*$/.test(h.textContent?.trim() || '');
        });
      });
    },
    null,
    { timeout: 15000 },
  );

  const readCardCount = async (labelText) => {
    const countText = await page.evaluate((lbl) => {
      const candidates = Array.from(document.querySelectorAll('p, span, div')).filter(
        (n) => n.childNodes.length === 1 && n.textContent?.trim() === lbl,
      );
      for (const el of candidates) {
        const card = el.closest('div');
        const h = card?.querySelector('h1,h2,h3,h4,h5,h6');
        if (h) return h.textContent?.trim() ?? '';
      }
      return '';
    }, labelText);
    const parsed = Number(countText.replace(/,/g, ''));
    assert(Number.isInteger(parsed) && parsed >= 0, `Expected numeric count for "${labelText}", got "${countText}"`);
    return parsed;
  };

  const newCount = await readCardCount('New');
  const learnCount = await readCardCount('Learning');
  const reviewCount = await readCardCount('To Review');

  return { newCount, learnCount, reviewCount, totalDue: newCount + learnCount + reviewCount };
}

async function readStudyCounts(page) {
  const readBadge = async (prefix) => {
    const loc = page.getByText(new RegExp(`^${prefix}:\\s*\\d+`, 'i')).first();
    const txt = (await loc.textContent()) || '';
    const m = txt.match(/(\d+)/);
    return m ? Number(m[1]) : -1;
  };
  return {
    newCount: await readBadge('New'),
    learnCount: await readBadge('Learn'),
    reviewCount: await readBadge('Review'),
  };
}

async function waitForStudyReady(page, contextDesc) {
  await page.waitForFunction(
    () => {
      const bodyText = document.body?.innerText || '';
      const hasShowAnswer = Array.from(document.querySelectorAll('button')).some((b) =>
        /Show Answer/i.test(b.textContent || ''),
      );
      const hasCongrats = /Congratulations!/i.test(bodyText);
      const hasError = /Error Loading Review Queue/i.test(bodyText);
      return hasShowAnswer || hasCongrats || hasError;
    },
    null,
    { timeout: 20000 },
  );

  const hasError = await page.getByRole('heading', { name: /Error Loading Review Queue/i }).isVisible().catch(() => false);
  assert(!hasError, `${contextDesc}: Error Loading Review Queue`);

  const hasCard = await page.getByRole('button', { name: /Show Answer/i }).isVisible().catch(() => false);
  const hasCongrats = await page.getByRole('heading', { name: /Congratulations!/i }).isVisible().catch(() => false);
  assert(hasCard || hasCongrats, `${contextDesc}: Neither Show Answer nor Congratulations! rendered`);

  if (hasCard) {
    const counts = await readStudyCounts(page);
    const total = counts.newCount + counts.learnCount + counts.reviewCount;
    assert(
      total > 0,
      `${contextDesc}: Bogus 0/0/0 counts while Show Answer is visible (${counts.newCount}/${counts.learnCount}/${counts.reviewCount})`,
    );
    return { mode: 'card', counts };
  }
  return { mode: 'congrats', counts: { newCount: 0, learnCount: 0, reviewCount: 0 } };
}

async function expandCardBrowser(page, state) {
  const heading = page.getByRole('heading', { name: /Cards in This Deck/i }).first();
  await heading.waitFor({ state: 'visible', timeout: 15000 });

  const preRows = await page.locator('table tbody tr').count();
  if (preRows > 0) return;

  await runOptionalBrowse(page, state, async () => {
    const clicked = await heading.evaluate((hEl) => {
      const headerBar = hEl.closest('div')?.parentElement || hEl.parentElement;
      if (!headerBar) return false;
      const expandedBtn = headerBar.querySelector('[aria-expanded="false"]');
      if (expandedBtn instanceof HTMLElement) {
        expandedBtn.click();
        return true;
      }
      const buttons = Array.from(headerBar.querySelectorAll('button'));
      const toggleBtn = buttons.find((b) =>
        /show|expand|open|view|cards|browse/i.test((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')),
      );
      if (toggleBtn instanceof HTMLElement) {
        toggleBtn.click();
        return true;
      }
      if (hEl instanceof HTMLElement) {
        hEl.click();
        return true;
      }
      return false;
    });
    if (!clicked) await heading.click();
  });

  await page.locator('table tbody tr').first().waitFor({ state: 'visible', timeout: 20000 });
}

async function scrollBrowserToAutoLoad(page) {
  await page.evaluate(() => {
    const rows = document.querySelectorAll('table tbody tr');
    const lastRow = rows[rows.length - 1];
    if (lastRow) lastRow.scrollIntoView({ behavior: 'instant', block: 'end' });
    let el = lastRow?.parentElement || document.querySelector('table')?.parentElement;
    while (el) {
      if (el.scrollHeight > el.clientHeight + 4) el.scrollTop = el.scrollHeight;
      el = el.parentElement;
    }
    window.scrollTo(0, document.body.scrollHeight);
  });
}

async function waitForRowCount(page, expectedCount, timeout = 15000) {
  await page.waitForFunction(
    (n) => document.querySelectorAll('table tbody tr').length === n,
    expectedCount,
    { timeout },
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Safety Cleanup & Exact DB Hygiene Check
// ─────────────────────────────────────────────────────────────────────────────
async function runSafetyCleanup(request, state, runTag) {
  console.log('\n[Cleanup] Running DB hygiene safety cleanup...');

  for (const [reviewLogId, undoData] of state.pendingUndos.entries()) {
    try {
      const res = await request.post(`${BASE_URL}/api/trpc/anki.undoReview`, {
        data: { json: undoData },
      });
      if (res.ok()) {
        state.pendingUndos.delete(reviewLogId);
        console.log(`  [Cleanup] Reverted pending reviewLog ${reviewLogId}`);
      } else {
        console.error(`  [Cleanup] Failed to undo reviewLog ${reviewLogId}: HTTP ${res.status()}`);
      }
    } catch (e) {
      console.error(`  [Cleanup] Exception undoing reviewLog ${reviewLogId}:`, e);
    }
  }

  try {
    const inputParam = encodeURIComponent(
      JSON.stringify({
        json: {
          studySetId: ROOT_DECK_ID,
          search: runTag,
          subdeckId: 'all',
          state: 'all',
          sortBy: 'order',
          page: 1,
          pageSize: 50,
        },
      }),
    );
    const browseRes = await request.get(`${BASE_URL}/api/trpc/anki.browseCards?input=${inputParam}`);
    if (browseRes.ok()) {
      const body = await browseRes.json();
      const items = body?.result?.data?.json?.items || [];
      for (const item of items) {
        state.createdCards.set(item.id, {
          termId: item.id,
          studySetId: item.studySetId || ROOT_DECK_ID,
          word: item.frontPreview || '',
        });
      }
    }
  } catch (e) {
    console.error('  [Cleanup] Error querying leftover disposable cards:', e);
  }

  for (const [termId, info] of state.createdCards.entries()) {
    try {
      const delRes = await request.post(`${BASE_URL}/api/trpc/anki.deleteCard`, {
        data: { json: { studySetId: info.studySetId, termId } },
      });
      if (delRes.ok()) {
        state.createdCards.delete(termId);
        console.log(`  [Cleanup] Deleted disposable card ${termId}`);
      } else {
        console.error(`  [Cleanup] Failed to delete disposable card ${termId}: HTTP ${delRes.status()}`);
      }
    } catch (e) {
      console.error(`  [Cleanup] Exception deleting card ${termId}:`, e);
    }
  }

  // Verify exact 3,873 cards in root deck & 0 runTag cards
  const verifyTagParam = encodeURIComponent(
    JSON.stringify({
      json: {
        studySetId: ROOT_DECK_ID,
        search: runTag,
        subdeckId: 'all',
        state: 'all',
        sortBy: 'order',
        page: 1,
        pageSize: 50,
      },
    }),
  );
  const verifyTagRes = await request.get(`${BASE_URL}/api/trpc/anki.browseCards?input=${verifyTagParam}`);
  assert(verifyTagRes.ok(), `Cleanup verifyTag failed with HTTP ${verifyTagRes.status()}`);
  const tagBody = await verifyTagRes.json();
  const remainingTag = tagBody?.result?.data?.json?.totalCount ?? -1;
  assert(remainingTag === 0, `DB hygiene failed: ${remainingTag} disposable cards remain for ${runTag}`);

  const verifyTotalParam = encodeURIComponent(
    JSON.stringify({
      json: {
        studySetId: ROOT_DECK_ID,
        search: '',
        subdeckId: 'all',
        state: 'all',
        sortBy: 'order',
        page: 1,
        pageSize: 15,
        offset: 0,
        limit: 5,
      },
    }),
  );
  const verifyTotalRes = await request.get(`${BASE_URL}/api/trpc/anki.browseCards?input=${verifyTotalParam}`);
  assert(verifyTotalRes.ok(), `Cleanup verifyTotal failed with HTTP ${verifyTotalRes.status()}`);
  const totalBody = await verifyTotalRes.json();
  const totalSubtree = totalBody?.result?.data?.json?.totalSubtreeCards ?? -1;
  assert(
    totalSubtree === EXPECTED_ROOT_TOTAL_CARDS,
    `DB hygiene failed: expected ${EXPECTED_ROOT_TOTAL_CARDS} cards in 4000 Essential English Words, got ${totalSubtree}`,
  );
  console.log(`  [Cleanup] Verified 0 ${runTag} cards & exact ${totalSubtree} cards in 4000 Essential English Words.`);
}

function loadEnvDatabaseUrl() {
  if (process.env.DATABASE_URL) return;
  for (const rel of [path.join('apps', 'next', '.env'), '.env']) {
    const p = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(p)) continue;
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+)\s*$/);
      if (m) {
        process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, '');
        return;
      }
    }
  }
}

async function createEphemeralSessionCookie(context, email) {
  loadEnvDatabaseUrl();
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  try {
    const user =
      (await prisma.user.findUnique({ where: { email } })) ||
      (await prisma.user.findFirst());
    if (!user) throw new Error(`No user found in local DB for ${email}`);
    const sessionToken = crypto.randomUUID();
    const expires = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await prisma.session.create({
      data: { sessionToken, userId: user.id, expires },
    });
    const baseOrigin = new URL(BASE_URL);
    await context.addCookies([
      {
        name: 'next-auth.session-token',
        value: sessionToken,
        domain: baseOrigin.hostname,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
    return sessionToken;
  } finally {
    await prisma.$disconnect();
  }
}

async function deleteEphemeralSession(sessionToken) {
  if (!sessionToken) return;
  loadEnvDatabaseUrl();
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  try {
    await prisma.session.deleteMany({ where: { sessionToken } });
    console.log('  [Cleanup] Deleted ephemeral test session token.');
  } catch (e) {
    console.error('  [Cleanup] Failed to delete ephemeral session:', e);
  } finally {
    await prisma.$disconnect();
  }
}

async function isDevLoginEnabled() {
  try {
    const res = await fetch(`${BASE_URL}/api/auth/dev-login?email=${encodeURIComponent(DEV_LOGIN_EMAIL)}`, {
      method: 'HEAD',
      redirect: 'manual',
    });
    return res.status !== 404;
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase A: Navigation & Study State-Machine Loops
// ─────────────────────────────────────────────────────────────────────────────
async function runPhaseA(page, context, state) {
  console.log('\n=== PHASE A: Navigation, Subdecks, Study/Undo & Rapid Back/Forward Loops ===');

  const devLoginAvailable = await isDevLoginEnabled();
  if (!devLoginAvailable) {
    state.ephemeralSessionToken = await createEphemeralSessionCookie(context, DEV_LOGIN_EMAIL);
    // Warm server Prisma connection pool once with lightweight authenticated ping (does not touch /home or recent.get)
    await context.request.get(`${BASE_URL}/api/trpc/sync.versions`).catch(() => {});
  }

  await measureStep('A1. Auth -> /home', 'page_api', page, state, async () => {
    if (devLoginAvailable) {
      const loginUrl = `${BASE_URL}/api/auth/dev-login?email=${encodeURIComponent(DEV_LOGIN_EMAIL)}&callbackUrl=${encodeURIComponent('/home')}`;
      const res = await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      assert(res && res.status() < 400, `dev-login HTTP ${res?.status()}`);
    } else {
      const res = await page.goto(`${BASE_URL}/home`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      assert(res && res.status() < 400, `/home HTTP ${res?.status()}`);
    }
    await page.waitForURL(/\/home/, { timeout: 30000 });
    await page.getByRole('heading', { name: /Anki Decks \(SRS\)/i }).waitFor({ state: 'visible', timeout: 20000 });
    await page.getByRole('button', { name: '4000 Essential English Words' }).first().waitFor({ state: 'visible', timeout: 15000 });
    return devLoginAvailable ? '/home loaded (dev-login)' : '/home loaded (prod ephemeral session)';
  });

  await measureStep('A2. /home -> Open Root Anki Deck (4000 Essential English Words)', 'page_api', page, state, async () => {
    await page.getByRole('button', { name: '4000 Essential English Words' }).first().click();
    await page.waitForURL(new RegExp(`/${ROOT_DECK_ID}$`), { timeout: 15000 });
    const summary = await readDeckHubSummary(page, DECK_META[ROOT_DECK_ID]);
    return `New=${summary.newCount}, Learn=${summary.learnCount}, Rev=${summary.reviewCount}`;
  });

  await measureStep('A3. Root Deck -> Open Subdeck 1.Book', 'page_api', page, state, async () => {
    await page.getByText('1.Book', { exact: true }).first().click();
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}$`), { timeout: 15000 });
    const summary = await readDeckHubSummary(page, DECK_META[BOOK1_DECK_ID]);
    return `1.Book New=${summary.newCount}, Learn=${summary.learnCount}, Rev=${summary.reviewCount}`;
  });

  let book1InitialCounts = null;
  await measureStep('A4. 1.Book -> Study (/anki) initial load', 'page_api', page, state, async () => {
    await page.getByRole('button', { name: 'Study Now' }).click();
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}/anki`), { timeout: 15000 });
    const ready = await waitForStudyReady(page, 'A4 1.Book Study');
    assert(ready.mode === 'card', 'Expected active card in 1.Book Study');
    book1InitialCounts = ready.counts;
    return `mode=${ready.mode} (${ready.counts.newCount}/${ready.counts.learnCount}/${ready.counts.reviewCount})`;
  });

  await measureStep('A5. 1.Book Study -> Show Answer', 'ui', page, state, async () => {
    await page.getByRole('button', { name: /Show Answer/i }).click();
    await page.getByRole('button', { name: /Good/i }).waitFor({ state: 'visible', timeout: 10000 });
    return 'Answer & rating bar rendered';
  });

  await measureStep('A6. 1.Book Study -> Rate (Good) + duplicate-click guard', 'page_api', page, state, async () => {
    resetSpy(state);
    const submitWait = waitForTrpcResponse(page, 'anki.submitReview', 15000);
    const goodBtn = page.getByRole('button', { name: /Good/i });
    await goodBtn.evaluate((el) => {
      el.click();
      el.click();
    });
    await submitWait;
    await page.getByRole('button', { name: 'Undo last review' }).waitFor({ state: 'visible', timeout: 10000 });
    const calls = countProcCalls(state, 'anki.submitReview');
    assert(calls === 1, `Duplicate submitReview mutation on rapid double-click: fired ${calls}`);
    return '1 submitReview mutation';
  });

  await measureStep('A7. 1.Book Study -> Undo last review + duplicate-click guard', 'page_api', page, state, async () => {
    resetSpy(state);
    const undoBtn = page.getByRole('button', { name: 'Undo last review' });
    const undoWait = waitForTrpcResponse(page, 'anki.undoReview', 15000);
    await undoBtn.evaluate((el) => {
      el.click();
      el.click();
    });
    await undoWait;
    await page.getByRole('button', { name: /Show Answer/i }).waitFor({ state: 'visible', timeout: 10000 });
    const calls = countProcCalls(state, 'anki.undoReview');
    assert(calls === 1, `Duplicate undoReview mutation on rapid double-click: fired ${calls}`);
    return '1 undoReview mutation, card restored';
  });

  await measureStep('A8. 1.Book Study -> Back to Deck Hub', 'page_api', page, state, async () => {
    await page.getByRole('button', { name: /Back to Deck|Deck/i }).first().click();
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}$`), { timeout: 15000 });
    await readDeckHubSummary(page, DECK_META[BOOK1_DECK_ID]);
    return 'Returned to 1.Book hub';
  });

  await measureStep('A9. 1.Book Hub -> Immediate Re-enter Study (/anki)', 'page_api', page, state, async () => {
    await page.getByRole('button', { name: 'Study Now' }).click();
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}/anki`), { timeout: 15000 });
    const ready = await waitForStudyReady(page, 'A9 Immediate Re-enter');
    assert(ready.mode === 'card', 'Expected card on immediate re-enter');
    if (book1InitialCounts) {
      assert(
        ready.counts.newCount === book1InitialCounts.newCount &&
          ready.counts.learnCount === book1InitialCounts.learnCount &&
          ready.counts.reviewCount === book1InitialCounts.reviewCount,
        `Counts drifted after Undo+Re-enter: expected ${JSON.stringify(book1InitialCounts)}, got ${JSON.stringify(ready.counts)}`,
      );
    }
    return `Counts preserved (${ready.counts.newCount}/${ready.counts.learnCount}/${ready.counts.reviewCount})`;
  });

  await measureStep('A10a. Rapid Browser Back (1.Book Study -> 1.Book Hub)', 'page_api', page, state, async () => {
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}$`), { timeout: 15000 });
    await page.getByRole('button', { name: 'Study Now' }).waitFor({ state: 'visible', timeout: 10000 });
    return 'Back #1 settled';
  });

  await measureStep('A10b. Rapid Browser Forward (1.Book Hub -> 1.Book Study)', 'page_api', page, state, async () => {
    await page.goForward({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}/anki`), { timeout: 15000 });
    await waitForStudyReady(page, 'A10b Forward #1');
    return 'Forward #1 settled';
  });

  await measureStep('A10c. Rapid Browser Back #2 -> Forward #2 (extra cycle)', 'page_api', page, state, async () => {
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}$`), { timeout: 15000 });
    await page.getByRole('button', { name: 'Study Now' }).waitFor({ state: 'visible', timeout: 10000 });
    await page.goForward({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}/anki`), { timeout: 15000 });
    await waitForStudyReady(page, 'A10c Forward #2');
    return 'Back/Forward #2 settled';
  });

  // 6.Book flow
  await page.goto(`${BASE_URL}/${ROOT_DECK_ID}`, { waitUntil: 'domcontentloaded' });
  await readDeckHubSummary(page, DECK_META[ROOT_DECK_ID]);

  await measureStep('A11a. Root -> Open Subdeck 6.Book', 'page_api', page, state, async () => {
    await page.getByText('6.Book', { exact: true }).first().click();
    await page.waitForURL(new RegExp(`/${BOOK6_DECK_ID}$`), { timeout: 15000 });
    const s = await readDeckHubSummary(page, DECK_META[BOOK6_DECK_ID]);
    return `6.Book New=${s.newCount}, Learn=${s.learnCount}, Rev=${s.reviewCount}`;
  });

  await measureStep('A11b. 6.Book -> Study (/anki) -> Show Answer -> Back', 'page_api', page, state, async () => {
    await page.getByRole('button', { name: 'Study Now' }).click();
    await page.waitForURL(new RegExp(`/${BOOK6_DECK_ID}/anki`), { timeout: 15000 });
    const ready = await waitForStudyReady(page, 'A11b 6.Book Study');
    if (ready.mode === 'card') {
      await page.getByRole('button', { name: /Show Answer/i }).click();
      await page.getByRole('button', { name: /Good/i }).waitFor({ state: 'visible', timeout: 10000 });
    }
    await page.getByRole('button', { name: /Back to Deck|Deck/i }).first().click();
    await page.waitForURL(new RegExp(`/${BOOK6_DECK_ID}$`), { timeout: 15000 });
    await readDeckHubSummary(page, DECK_META[BOOK6_DECK_ID]);
    return `6.Book mode=${ready.mode}`;
  });

  // Extra flow
  await page.goto(`${BASE_URL}/${ROOT_DECK_ID}`, { waitUntil: 'domcontentloaded' });
  await readDeckHubSummary(page, DECK_META[ROOT_DECK_ID]);

  await measureStep('A12a. Root -> Open Subdeck Extra', 'page_api', page, state, async () => {
    await page.getByText('Extra', { exact: true }).first().click();
    await page.waitForURL(new RegExp(`/${EXTRA_DECK_ID}$`), { timeout: 15000 });
    const s = await readDeckHubSummary(page, DECK_META[EXTRA_DECK_ID]);
    return `Extra New=${s.newCount}, Learn=${s.learnCount}, Rev=${s.reviewCount}`;
  });

  await measureStep('A12b. Extra -> Study (/anki) -> Show Answer -> Back', 'page_api', page, state, async () => {
    await page.getByRole('button', { name: 'Study Now' }).click();
    await page.waitForURL(new RegExp(`/${EXTRA_DECK_ID}/anki`), { timeout: 15000 });
    const ready = await waitForStudyReady(page, 'A12b Extra Study');
    if (ready.mode === 'card') {
      await page.getByRole('button', { name: /Show Answer/i }).click();
      await page.getByRole('button', { name: /Good/i }).waitFor({ state: 'visible', timeout: 10000 });
    }
    await page.getByRole('button', { name: /Back to Deck|Deck/i }).first().click();
    await page.waitForURL(new RegExp(`/${EXTRA_DECK_ID}$`), { timeout: 15000 });
    await readDeckHubSummary(page, DECK_META[EXTRA_DECK_ID]);
    return `Extra mode=${ready.mode}`;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase B: Modal / Popup Chains & Card Browser Disposable CRUD + Drawer
// ─────────────────────────────────────────────────────────────────────────────
async function runPhaseB(page, state, runTag) {
  console.log('\n=== PHASE B: Modal/Popup Chains, Drawer & Disposable Card Lifecycle ===');

  await page.goto(`${BASE_URL}/${ROOT_DECK_ID}`, { waitUntil: 'domcontentloaded' });
  await readDeckHubSummary(page, DECK_META[ROOT_DECK_ID]);

  await measureStep('B1. Deck Options Modal: Open', 'ui', page, state, async () => {
    await page.getByRole('button', { name: 'Options' }).click();
    const modal = page.getByRole('dialog').filter({ hasText: 'Deck Options (Anki V3)' });
    await modal.waitFor({ state: 'visible', timeout: 10000 });
    await modal.getByText('New cards/day').waitFor({ state: 'visible', timeout: 5000 });
    return 'Options modal visible';
  });

  await measureStep('B2. Deck Options Modal: Save Options -> Immediately click Stats', 'page_api', page, state, async () => {
    const modal = page.getByRole('dialog').filter({ hasText: 'Deck Options (Anki V3)' });
    const saveWait = waitForTrpcResponse(page, 'anki.updateDeckOptions', 15000);
    await modal.getByRole('button', { name: 'Save Options' }).click();
    await saveWait;
    await modal.waitFor({ state: 'hidden', timeout: 10000 });

    // Immediately click Stats
    await page.getByRole('button', { name: 'Stats' }).click();
    const statsModal = page.getByRole('dialog').filter({ hasText: 'Anki Statistics' });
    await statsModal.waitFor({ state: 'visible', timeout: 10000 });
    return 'Saved options & opened Stats modal immediately';
  });

  await measureStep('B3. Stats Modal: Data Load (Card Counts + Suspended 769)', 'page_api', page, state, async () => {
    const statsModal = page.getByRole('dialog').filter({ hasText: 'Anki Statistics' });
    await statsModal.getByText('Card Counts').waitFor({ state: 'visible', timeout: 20000 });
    const suspendedHeading = statsModal.getByText(new RegExp(`Suspended / Leech Cards\\s*\\(${EXPECTED_ROOT_SUSPENDED}\\)`, 'i'));
    await suspendedHeading.scrollIntoViewIfNeeded();
    await suspendedHeading.waitFor({ state: 'visible', timeout: 10000 });
    return `Suspended (${EXPECTED_ROOT_SUSPENDED}) rendered`;
  });

  const statsModalForB4 = page.getByRole('dialog').filter({ hasText: 'Anki Statistics' });
  const showMoreBtnForB4 = statsModalForB4.getByRole('button', { name: /Show 20 more/i });
  await showMoreBtnForB4.scrollIntoViewIfNeeded();
  const beforeSuspendedCount = await statsModalForB4.getByRole('button', { name: 'Unsuspend' }).count();

  await measureStep('B4. Stats Modal: Paginate Suspended (Show 20 more)', 'ui', page, state, async () => {
    await showMoreBtnForB4.click();
    await page.waitForFunction(
      (expected) => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
        const statsDlg = dialogs.find((d) => /Anki Statistics/i.test(d.textContent || ''));
        if (!statsDlg) return false;
        const btns = Array.from(statsDlg.querySelectorAll('button')).filter(
          (b) => b.textContent?.trim() === 'Unsuspend',
        );
        return btns.length >= expected;
      },
      beforeSuspendedCount + 20,
      { timeout: 5000 },
    );
    return `Suspended list ${beforeSuspendedCount} -> ${beforeSuspendedCount + 20}`;
  });

  await measureStep('B5. Stats Modal: Close -> Immediately expand Card Browser', 'page_api', page, state, async () => {
    const statsModal = page.getByRole('dialog').filter({ hasText: 'Anki Statistics' });
    await statsModal.getByRole('button', { name: 'Close' }).click();
    await statsModal.waitFor({ state: 'hidden', timeout: 10000 });

    await expandCardBrowser(page, state);
    await waitForRowCount(page, 5);
    return 'Stats closed & Card Browser expanded (5 rows)';
  });

  await measureStep('B6. Deck Options Modal: Open -> Cancel -> Immediately click Study Now -> Back', 'page_api', page, state, async () => {
    await page.getByRole('button', { name: 'Options' }).click();
    const optModal = page.getByRole('dialog').filter({ hasText: 'Deck Options (Anki V3)' });
    await optModal.waitFor({ state: 'visible', timeout: 10000 });
    await optModal.getByRole('button', { name: 'Cancel' }).click();
    await optModal.waitFor({ state: 'hidden', timeout: 10000 });

    await page.getByRole('button', { name: 'Study Now' }).click();
    await page.waitForURL(new RegExp(`/${ROOT_DECK_ID}/anki`), { timeout: 15000 });
    await waitForStudyReady(page, 'B6 Study after Options Cancel');

    await page.getByRole('button', { name: /Back to Deck|Deck/i }).first().click();
    await page.waitForURL(new RegExp(`/${ROOT_DECK_ID}$`), { timeout: 15000 });
    await readDeckHubSummary(page, DECK_META[ROOT_DECK_ID]);
    return 'Options Cancel -> Study -> Back';
  });

  // Re-expand browser on Root for B7-B12
  await expandCardBrowser(page, state);
  await waitForRowCount(page, 5);

  const dispFront = `${runTag}_MATRIX_FRONT`;
  const dispBack = `${runTag}_MATRIX_BACK`;
  const editedFront = `${dispFront}_EDITED`;

  await measureStep('B7. Add Card Modal: Open & Add disposable card', 'page_api', page, state, async () => {
    await page.getByRole('button', { name: 'Add Card' }).click();
    const modal = page.getByRole('dialog').filter({ hasText: /Add Anki Card/i });
    await modal.waitFor({ state: 'visible', timeout: 10000 });
    const textareas = modal.locator('textarea');
    await textareas.nth(0).fill(dispFront);
    if ((await textareas.count()) >= 2) await textareas.nth(1).fill(dispBack);

    const addWait = waitForTrpcResponse(page, 'anki.addCard', 15000);
    await modal.getByRole('button', { name: /^Add Card$/i }).click();
    await addWait;
    await modal.waitFor({ state: 'hidden', timeout: 10000 });
    await page.getByText(/Total cards:\s*3,874/i).first().waitFor({ state: 'visible', timeout: 15000 });
    return 'Added card, Total cards=3,874';
  });

  await measureStep('B8. Immediately Search disposable card in Card Browser', 'page_api', page, state, async () => {
    const input = page.getByPlaceholder(/Search cards/i);
    await runOptionalBrowse(page, state, () => input.fill(dispFront), { waitWindowMs: 550 });
    await waitForRowCount(page, 1, 15000);
    return 'Found 1 matching disposable card';
  });

  await measureStep('B9a. Optimistic Suspend (dblclick guard)', 'page_api', page, state, async () => {
    const row = page.locator('table tbody tr', { hasText: dispFront }).first();
    resetSpy(state);
    const suspWait = waitForTrpcResponse(page, 'anki.setCardSuspended', 15000);
    await row.locator('button[aria-label="Suspend card"]').dblclick();
    await row.getByText('Suspended', { exact: true }).first().waitFor({ state: 'visible', timeout: 3000 });
    await suspWait;
    const suspCalls = countProcCalls(state, 'anki.setCardSuspended');
    assert(suspCalls === 1, `Duplicate setCardSuspended on dblclick: fired ${suspCalls}`);
    return '1 suspend mutation (dblclick guarded)';
  });

  await measureStep('B9b. Unsuspend disposable card', 'page_api', page, state, async () => {
    const row = page.locator('table tbody tr', { hasText: dispFront }).first();
    const unsuspWait = waitForTrpcResponse(page, 'anki.setCardSuspended', 15000);
    await row.locator('button[aria-label="Unsuspend card"]').click();
    await unsuspWait;
    return '1 unsuspend mutation';
  });

  await measureStep('B10a. Card Detail Drawer: Open', 'ui', page, state, async () => {
    const row = page.locator('table tbody tr', { hasText: dispFront }).first();
    await row.click();
    const drawer = page.getByRole('dialog').filter({ hasText: 'Card Details' });
    await drawer.waitFor({ state: 'visible', timeout: 10000 });
    await drawer.getByRole('button', { name: 'Edit' }).waitFor({ state: 'visible', timeout: 5000 });
    return 'Card Details drawer opened';
  });

  await measureStep('B10b. Card Detail Drawer: Edit -> Save -> Close', 'page_api', page, state, async () => {
    const s0 = performance.now();
    const drawer = page.getByRole('dialog').filter({ hasText: 'Card Details' });
    await drawer.getByRole('button', { name: 'Edit' }).click();

    const editModal = page.getByRole('dialog').filter({ hasText: /Edit Anki Card/i });
    await editModal.waitFor({ state: 'visible', timeout: 10000 });
    const tOpen = Math.round(performance.now() - s0);
    await editModal.locator('textarea').first().fill(editedFront);
    const tFill = Math.round(performance.now() - s0);
    const updWait = waitForTrpcResponse(page, 'anki.updateCard', 15000);
    await editModal.getByRole('button', { name: 'Save Changes' }).click();
    await updWait;
    const tApi = Math.round(performance.now() - s0);
    await editModal.waitFor({ state: 'hidden', timeout: 10000 });
    const tClose = Math.round(performance.now() - s0);

    if (await drawer.isVisible().catch(() => false)) {
      await drawer.getByRole('button', { name: 'Close' }).click();
      await drawer.waitFor({ state: 'hidden', timeout: 10000 });
    }
    await page.locator('table tbody tr', { hasText: editedFront }).first().waitFor({ state: 'visible', timeout: 10000 });
    const tRow = Math.round(performance.now() - s0);
    return `open=${tOpen}ms fill=${tFill}ms api=${tApi}ms close=${tClose}ms row=${tRow}ms`;
  });

  await measureStep('B11. Card Browser: Switch Table -> Cards -> Table view', 'ui', page, state, async () => {
    await page.getByRole('button', { name: /^Cards$/i }).first().click();
    await page.getByText(editedFront).first().waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: /^Table$/i }).first().click();
    await page.locator('table tbody tr', { hasText: editedFront }).first().waitFor({ state: 'visible', timeout: 5000 });
    return 'Table <-> Cards view toggle';
  });

  await measureStep('B12. Delete disposable card & verify Total cards=3,873', 'page_api', page, state, async () => {
    const row = page.locator('table tbody tr', { hasText: editedFront }).first();
    await row.locator('button[aria-label="Delete card"]').click();
    const confirm = page.getByRole('dialog').filter({ hasText: /Delete this card\?/i });
    await confirm.waitFor({ state: 'visible', timeout: 10000 });
    const delWait = waitForTrpcResponse(page, 'anki.deleteCard', 15000);
    await confirm.getByRole('button', { name: 'Delete Card' }).click();
    await delWait;
    await confirm.waitFor({ state: 'hidden', timeout: 10000 });
    await waitForRowCount(page, 0, 15000);
    await page.getByText(/Total cards:\s*3,873/i).first().waitFor({ state: 'visible', timeout: 15000 });
    return 'Deleted disposable card, Total cards=3,873';
  });

  // Reset search box after B12
  await page.getByPlaceholder(/Search cards/i).fill('');
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase C: Card Browser 5->15->Next/Prev, Filters, Sort & Reverse-Order Chain
// ─────────────────────────────────────────────────────────────────────────────
async function runPhaseC(page, state) {
  console.log('\n=== PHASE C: Card Browser Pagination, Filters, Sort & Reverse-Order Chain ===');

  await page.goto(`${BASE_URL}/${ROOT_DECK_ID}`, { waitUntil: 'domcontentloaded' });
  await readDeckHubSummary(page, DECK_META[ROOT_DECK_ID]);

  await measureStep('C1. Card Browser: Expand (5 cards initial)', 'page_api', page, state, async () => {
    await expandCardBrowser(page, state);
    await waitForRowCount(page, 5);
    return '5 rows loaded';
  });

  await measureStep('C2. Card Browser: Scroll auto-load (5 -> 15 cards)', 'page_api', page, state, async () => {
    await scrollBrowserToAutoLoad(page);
    await waitForRowCount(page, 15);
    return '15 rows loaded';
  });

  await measureStep('C3. Card Browser: Next -> Page 2 (5 -> 15 cards)', 'page_api', page, state, async () => {
    const nextBtn = page.getByRole('button', { name: /^Next(\s+page)?$/i }).first();
    await runOptionalBrowse(page, state, () => nextBtn.click());
    await waitForRowCount(page, 5);
    await scrollBrowserToAutoLoad(page);
    await waitForRowCount(page, 15);
    return 'Page 2 (5 -> 15) loaded';
  });

  await measureStep('C4. Card Browser: Prev -> Page 1 (cache/refetch)', 'ui', page, state, async () => {
    const prevBtn = page.getByRole('button', { name: /^(Prev|Previous)(\s+page)?$/i }).first();
    await prevBtn.click();
    await page.getByText(/Page 1 of/i).first().waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForFunction(
      () => {
        const n = document.querySelectorAll('table tbody tr').length;
        return n === 5 || n === 15;
      },
      null,
      { timeout: 10000 },
    );
    return 'Returned to Page 1';
  });

  await measureStep('C5a. Card Browser: Search "agree"', 'page_api', page, state, async () => {
    const input = page.getByPlaceholder(/Search cards/i);
    await runOptionalBrowse(page, state, () => input.fill('agree'), { waitWindowMs: 550 });
    const count = await page.locator('table tbody tr').count();
    assert(count > 0, 'Expected search "agree" to return >= 1 row');
    return `Search "agree" returned ${count} rows`;
  });

  await measureStep('C5b. Card Browser: Clear search', 'page_api', page, state, async () => {
    const input = page.getByPlaceholder(/Search cards/i);
    await runOptionalBrowse(page, state, () => input.fill(''), { waitWindowMs: 550 });
    await page.locator('table tbody tr').first().waitFor({ state: 'visible', timeout: 10000 });
    return 'Search cleared';
  });

  const pillSteps = [
    ['C6a. State Pill: Suspended', /^Suspended\s*\(/i],
    ['C6b. State Pill: New', /^New\s*\(/i],
    ['C6c. State Pill: Learning', /^Learning\s*\(/i],
    ['C6d. State Pill: Young', /^Young\s*\(/i],
    ['C6e. State Pill: Mature', /^Mature\s*\(/i],
    ['C6f. State Pill: All', /^All\s*\(/i],
  ];
  for (const [label, rx] of pillSteps) {
    await measureStep(label, 'page_api', page, state, async () => {
      const pill = page.getByRole('button', { name: rx }).first();
      await runOptionalBrowse(page, state, () => pill.click(), { waitWindowMs: 120 });
      return `${label} settled`;
    });
  }

  await measureStep('C7. Card Browser: Subdeck Filter (1.Book -> All decks)', 'page_api', page, state, async () => {
    const subdeckSelect = page.locator('select').filter({ hasText: 'All decks' }).first();
    await runOptionalBrowse(page, state, () => subdeckSelect.selectOption(BOOK1_DECK_ID), { waitWindowMs: 120 });
    await page.locator('table tbody tr').first().waitFor({ state: 'visible', timeout: 10000 });
    await runOptionalBrowse(page, state, () => subdeckSelect.selectOption('all'), { waitWindowMs: 120 });
    return '1.Book -> All decks';
  });

  await measureStep('C8a. Card Browser: Sort alpha_asc', 'page_api', page, state, async () => {
    const sortSelect = page.locator('select').filter({ hasText: 'Sort: Deck order' }).first();
    await runOptionalBrowse(page, state, () => sortSelect.selectOption('alpha_asc'), { waitWindowMs: 120 });
    return 'Sorted alpha_asc';
  });

  await measureStep('C8b. Card Browser: Sort Deck order', 'page_api', page, state, async () => {
    const sortSelect = page.locator('select').filter({ hasText: 'Sort: Deck order' }).first();
    await runOptionalBrowse(page, state, () => sortSelect.selectOption('order'), { waitWindowMs: 120 });
    return 'Restored Deck order';
  });

  await measureStep('C9a1. Chain Forward: Root -> 1.Book', 'page_api', page, state, async () => {
    await page.getByText('1.Book', { exact: true }).first().click();
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}$`), { timeout: 15000 });
    await readDeckHubSummary(page, DECK_META[BOOK1_DECK_ID]);
    return 'A->B settled';
  });

  await measureStep('C9a2. Chain Forward: 1.Book -> Study', 'page_api', page, state, async () => {
    await page.getByRole('button', { name: 'Study Now' }).click();
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}/anki`), { timeout: 15000 });
    await waitForStudyReady(page, 'C9a2 Forward C');
    return 'B->C settled';
  });

  await measureStep('C9b. Chain Reverse: Browser Back -> 1.Book -> Browser Back -> Root', 'page_api', page, state, async () => {
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}$`), { timeout: 15000 });
    await readDeckHubSummary(page, DECK_META[BOOK1_DECK_ID]);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`/${ROOT_DECK_ID}$`), { timeout: 15000 });
    await readDeckHubSummary(page, DECK_META[ROOT_DECK_ID]);
    return 'C->Back(B)->Back(A) settled';
  });

  await measureStep('C9c. Chain Re-Forward: Browser Fwd -> 1.Book -> Browser Fwd -> Study', 'page_api', page, state, async () => {
    await page.goForward({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}$`), { timeout: 15000 });
    await readDeckHubSummary(page, DECK_META[BOOK1_DECK_ID]);
    await page.goForward({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}/anki`), { timeout: 15000 });
    await waitForStudyReady(page, 'C9c Fwd C');
    return 'A->Fwd(B)->Fwd(C) settled';
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase D: Quizlet Study Set Flows (cmwszcmm20006l208085dk7wc)
// ─────────────────────────────────────────────────────────────────────────────
async function runPhaseD(page, state) {
  console.log('\n=== PHASE D: Quizlet Flows (Hub -> Test -> Learn -> Flashcards) ===');

  await measureStep('D1. Quizlet Set Hub load (96 terms)', 'page_api', page, state, async () => {
    await page.goto(`${BASE_URL}/${QUIZLET_SET_ID}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: /Quizlet Imported Set/i }).first().waitFor({ state: 'visible', timeout: 20000 });
    return 'Quizlet Set Hub loaded';
  });

  await measureStep('D2. Quizlet Hub -> Test (3 questions)', 'page_api', page, state, async () => {
    await page.goto(`${BASE_URL}/${QUIZLET_SET_ID}/test?count=3&types=3&answerMode=Word&starred=false`, {
      waitUntil: 'domcontentloaded',
    });
    for (let i = 0; i < 3; i++) {
      await page.locator(`#test-card-${i}`).waitFor({ state: 'visible', timeout: 15000 });
    }
    return '3 test questions rendered';
  });

  for (let i = 0; i < 3; i++) {
    await page.locator(`#test-card-${i}`).getByRole('button').first().click();
  }
  await measureStep('D3. Quizlet Test: Check answers (3-question grading)', 'ui', page, state, async () => {
    await page.getByRole('button', { name: 'Check answers' }).click();
    const confirmHeading = page.getByRole('heading', { name: /Some questions are unanswered/i });
    if (await confirmHeading.isVisible().catch(() => false)) {
      await page.getByRole('button', { name: 'Submit anyway' }).click();
    }
    await page.getByRole('heading', { name: /Your results/i }).waitFor({ state: 'visible', timeout: 15000 });
    return '3 questions graded';
  });

  await measureStep('D4. Quizlet Test -> Back to Set Hub', 'page_api', page, state, async () => {
    const backLink = page.locator(`a[href="/${QUIZLET_SET_ID}"]`).first();
    if (await backLink.isVisible().catch(() => false)) {
      await backLink.click();
    } else {
      await page.goto(`${BASE_URL}/${QUIZLET_SET_ID}`, { waitUntil: 'domcontentloaded' });
    }
    await page.waitForURL(new RegExp(`/${QUIZLET_SET_ID}$`), { timeout: 15000 });
    await page.getByRole('heading', { name: /Quizlet Imported Set/i }).first().waitFor({ state: 'visible', timeout: 15000 });
    return 'Back on Quizlet Hub';
  });

  await measureStep('D5. Quizlet Hub -> Learn', 'page_api', page, state, async () => {
    const learnLink = page.locator(`a[href="/${QUIZLET_SET_ID}/learn"]`).first();
    if (await learnLink.isVisible().catch(() => false)) {
      await learnLink.click();
    } else {
      await page.goto(`${BASE_URL}/${QUIZLET_SET_ID}/learn`, { waitUntil: 'domcontentloaded' });
    }
    await page.waitForURL(new RegExp(`/${QUIZLET_SET_ID}/learn`), { timeout: 15000 });
    await page.getByRole('heading', { name: /Round \d+|Review/i }).first().waitFor({ state: 'visible', timeout: 20000 });
    return 'Learn mode loaded';
  });

  await measureStep('D6. Quizlet Learn -> Back to Set Hub', 'page_api', page, state, async () => {
    await page.locator(`a[href="/${QUIZLET_SET_ID}"]`).first().click();
    await page.waitForURL(new RegExp(`/${QUIZLET_SET_ID}$`), { timeout: 15000 });
    await page.getByRole('heading', { name: /Quizlet Imported Set/i }).first().waitFor({ state: 'visible', timeout: 15000 });
    return 'Back on Quizlet Hub';
  });

  await measureStep('D7. Quizlet Hub -> Flashcards', 'page_api', page, state, async () => {
    const fcLink = page.locator(`a[href="/${QUIZLET_SET_ID}/flashcards"]`).first();
    if (await fcLink.isVisible().catch(() => false)) {
      await fcLink.click();
    } else {
      await page.goto(`${BASE_URL}/${QUIZLET_SET_ID}/flashcards`, { waitUntil: 'domcontentloaded' });
    }
    await page.waitForURL(new RegExp(`/${QUIZLET_SET_ID}/flashcards`), { timeout: 15000 });
    await page.getByText(/1\s*\/\s*96/).first().waitFor({ state: 'visible', timeout: 20000 });
    return 'Flashcards 1/96 loaded';
  });

  await measureStep('D8. Quizlet Flashcards -> Flip (Space) + Next (ArrowRight)', 'ui', page, state, async () => {
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await page.getByText(/2\s*\/\s*96/).first().waitFor({ state: 'visible', timeout: 10000 });
    return '1/96 -> flip -> 2/96';
  });

  await measureStep('D9. Quizlet Flashcards -> Back to Set Hub', 'page_api', page, state, async () => {
    const backLink = page.locator(`a[href="/${QUIZLET_SET_ID}"]`).first();
    if (await backLink.isVisible().catch(() => false)) {
      await backLink.click();
    } else {
      await page.goBack({ waitUntil: 'domcontentloaded' });
    }
    await page.waitForURL(new RegExp(`/${QUIZLET_SET_ID}$`), { timeout: 15000 });
    await page.getByRole('heading', { name: /Quizlet Imported Set/i }).first().waitFor({ state: 'visible', timeout: 15000 });
    return 'Back on Quizlet Hub';
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Reporting
// ─────────────────────────────────────────────────────────────────────────────
function printReport(state) {
  const passed = stepResults.filter((r) => r.status === 'PASS').length;
  const bottlenecks = stepResults.filter((r) => r.status === 'BOTTLENECK');
  const failed = stepResults.filter((r) => r.status === 'FAIL');

  console.log('\n' + '='.repeat(100));
  console.log('STATE-MACHINE CRAWLING & LATENCY PROFILING REPORT');
  console.log('='.repeat(100));
  console.log('| Tên chuỗi thao tác | UI/DOM (ms) | API Max (ms) | Ngưỡng (ms) | Trạng thái |');
  console.log('| --- | ---: | ---: | ---: | --- |');
  for (const r of stepResults) {
    console.log(`| ${r.name} | ${r.uiMs}ms | ${r.apiMaxMs}ms | <=${r.thresholdMs}ms | ${r.status} |`);
  }
  console.log('-'.repeat(100));
  console.log(
    `Total: ${stepResults.length} | PASS: ${passed} | BOTTLENECK: ${bottlenecks.length} | FAIL: ${failed.length}`,
  );
  console.log(
    `Errors: console.error=${state.consoleErrors.length}, pageerror=${state.pageErrors.length}, HTTP>=400=${state.httpErrors.length}, tRPC=${state.trpcErrors.length}`,
  );

  if (bottlenecks.length > 0) {
    console.log('\nBOTTLENECKS DETECTED:');
    for (const b of bottlenecks) {
      console.log(`  - ${b.name}: UI=${b.uiMs}ms, API_MAX=${b.apiMaxMs}ms (limit ${b.thresholdMs}ms) | APIs: ${b.apiSummary}`);
    }
  }

  if (failed.length > 0) {
    console.log('\nFAILURES DETECTED:');
    for (const f of failed) {
      console.log(`  - ${f.name}: ${f.detail}`);
    }
  }

  const allErrs = [
    ...state.consoleErrors,
    ...state.pageErrors,
    ...state.httpErrors,
    ...state.trpcErrors,
  ];
  if (allErrs.length > 0) {
    console.log('\nCAPTURED RUNTIME / HTTP ERRORS:');
    for (const e of allErrs) {
      console.log(`  - ${e}`);
    }
  }
  console.log('='.repeat(100));

  return { passed, bottlenecks, failed, allErrs };
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/e2e-state-machine-perf.mjs [--headed] [--no-autostart]');
    process.exit(0);
  }

  const runTag = `E2E_PERF_${Date.now()}`;
  console.log('='.repeat(100));
  console.log(`E2E State-Machine & Latency Profiling Suite | Base URL: ${BASE_URL}`);
  console.log(`Thresholds: UI/cache <= ${UI_THRESHOLD_MS}ms | Page/API <= ${API_THRESHOLD_MS}ms | Tag: ${runTag}`);
  console.log('='.repeat(100));

  let serverProc = null;
  let browser = null;
  let context = null;
  const state = createMonitorState();
  let runError = null;
  let cleanupError = null;

  try {
    serverProc = await ensureProductionServer(opts.noAutostart);

    const launched = await launchChromiumBrowser(opts.headed);
    browser = launched.browser;
    console.log(`Playwright: ${launched.resolvedFrom}`);
    console.log(`Chromium:   ${browser.version()} (${launched.executablePath})`);

    context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(60000);
    attachPageMonitor(page, state);

    await runPhaseA(page, context, state);
    await runPhaseB(page, state, runTag);
    await runPhaseC(page, state);
    await runPhaseD(page, state);
  } catch (err) {
    runError = err;
  } finally {
    if (context) {
      try {
        await runSafetyCleanup(context.request, state, runTag);
      } catch (cErr) {
        cleanupError = cErr;
      }
      await context.close().catch(() => {});
    }
    if (state.ephemeralSessionToken) {
      await deleteEphemeralSession(state.ephemeralSessionToken);
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
    stopProductionServer(serverProc);
  }

  const summary = printReport(state);

  if (runError) console.error('\nUnhandled Run Error:', runError);
  if (cleanupError) console.error('\nCleanup Error:', cleanupError);

  const hasProblems =
    Boolean(runError) ||
    Boolean(cleanupError) ||
    summary.failed.length > 0 ||
    summary.bottlenecks.length > 0 ||
    summary.allErrs.length > 0;

  if (hasProblems) {
    process.exit(1);
  }
  console.log('\n100% PASS — ZERO ERRORS, ZERO BOTTLENECKS, CLEAN DB (3,873 CARDS).\n');
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal runner error:', err);
  process.exit(1);
});
