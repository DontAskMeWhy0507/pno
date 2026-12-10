/**
 * scripts/e2e-anki-verify.mjs
 * ===========================
 * Opaque-box Playwright Chromium E2E verification suite for Anki Deck Hub,
 * 5 -> 15 -> Next/Prev Card Browser pagination, Study Flow, 8-deck sync,
 * duplicate-action guards, and Non-Anki study modes across
 * "4000 Essential English Words" (cmx4wg6p60001ft0gel0vvfeo).
 *
 * Usage:
 *   node scripts/e2e-anki-verify.mjs --launch-check
 *   node scripts/e2e-anki-verify.mjs [--tier=1|2|3|4|all] [--headed]
 *
 * Environment:
 *   E2E_BASE_URL                        Default: http://localhost:3000
 *   PLAYWRIGHT_PATH                     Optional explicit path to playwright/index.mjs
 *   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH Optional explicit Chromium binary path
 *   PLAYWRIGHT_BROWSERS_PATH            Optional ms-playwright browsers directory
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

// ─────────────────────────────────────────────────────────────────────────────
// Constants & Target Dataset ("4000 Essential English Words")
// ─────────────────────────────────────────────────────────────────────────────
const BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const DEV_LOGIN_EMAIL = 'tuantrung0705@gmail.com';
const ROOT_DECK_ID = 'cmx4wg6p60001ft0gel0vvfeo';

const DECKS = [
  { id: 'cmx4wg6p60001ft0gel0vvfeo', shortName: '4000 Essential English Words', isRoot: true, directTerms: 1, subtreeTerms: 3873 },
  { id: 'cmx4wg7ga0007ft0gv1nkoo5n', shortName: '1.Book', isRoot: false, directTerms: 601, subtreeTerms: 601 },
  { id: 'cmx4wg8oo00xpft0gofj995g2', shortName: '2.Book', isRoot: false, directTerms: 600, subtreeTerms: 600 },
  { id: 'cmx4wg9qq01v5ft0gzlfbsgn5', shortName: '3.Book', isRoot: false, directTerms: 600, subtreeTerms: 600 },
  { id: 'cmx4wgao502slft0gvv1lpowg', shortName: '4.Book', isRoot: false, directTerms: 600, subtreeTerms: 600 },
  { id: 'cmx4wgbks03q1ft0gyus8ki6e', shortName: '5.Book', isRoot: false, directTerms: 600, subtreeTerms: 600 },
  { id: 'cmx4wgcho04nhft0gww2dlil9', shortName: '6.Book', isRoot: false, directTerms: 600, subtreeTerms: 600 },
  { id: 'cmx4wgde805kfft0gna5b77jf', shortName: 'Extra', isRoot: false, directTerms: 271, subtreeTerms: 271 },
];

const EXTRA_DECK_ID = 'cmx4wgde805kfft0gna5b77jf';
const BOOK1_DECK_ID = 'cmx4wg7ga0007ft0gv1nkoo5n';
const QUIZLET_SET_ID = 'cmwszcmm20006l208085dk7wc';

// ─────────────────────────────────────────────────────────────────────────────
// CLI Argument Parsing
// ─────────────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = {
    launchCheck: false,
    headed: false,
    tiers: new Set(['1', '2', '3', '4']),
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--launch-check') {
      opts.launchCheck = true;
    } else if (arg === '--headed') {
      opts.headed = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length).trim().toLowerCase();
      opts.tiers = parseTierSelection(val);
    } else if (arg === '--tier' && argv[i + 1]) {
      const val = argv[++i].trim().toLowerCase();
      opts.tiers = parseTierSelection(val);
    } else {
      throw new Error(`Unknown CLI option: ${arg}`);
    }
  }

  return opts;
}

function parseTierSelection(val) {
  if (val === 'all') return new Set(['1', '2', '3', '4']);
  const parts = val.split(',').map((s) => s.trim()).filter(Boolean);
  const valid = new Set(['1', '2', '3', '4']);
  if (parts.length === 0 || parts.some((p) => !valid.has(p))) {
    throw new Error(`Invalid --tier value "${val}". Expected 1, 2, 3, 4, comma-separated, or all.`);
  }
  return new Set(parts);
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
    // Ignore npm lookup failure
  }
  return candidates;
}

async function resolvePlaywrightModule() {
  const candidates = [];

  // 1. Explicit PLAYWRIGHT_PATH
  if (process.env.PLAYWRIGHT_PATH) {
    candidates.push({ source: 'PLAYWRIGHT_PATH', filePath: process.env.PLAYWRIGHT_PATH });
  }

  // 2. Local node_modules
  for (const pkg of ['playwright', 'playwright-core']) {
    try {
      const resolved = require.resolve(pkg);
      candidates.push({ source: `local:${pkg}`, filePath: resolved });
    } catch {
      // Not installed locally
    }
  }

  // 3. %LOCALAPPDATA%\npm-cache\_npx\*\node_modules\playwright\index.mjs (or playwright-core)
  const localAppData = process.env.LOCALAPPDATA || '';
  const npxCacheRoots = [
    localAppData ? path.join(localAppData, 'npm-cache', '_npx') : '',
    process.env.HOME ? path.join(process.env.HOME, '.npm', '_npx') : '',
  ].filter(Boolean);

  for (const npxRoot of npxCacheRoots) {
    if (fs.existsSync(npxRoot)) {
      const entries = fs.readdirSync(npxRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
      // Newest modified first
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

  // 4. Global npm root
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

  throw new Error(
    'Unable to resolve playwright or playwright-core. Set PLAYWRIGHT_PATH or install playwright in node_modules / npx cache.',
  );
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
    : [
        ...fullChromiumDirs.map((d) => ({ dir: d.name, rels: fullRelPaths })),
      ];

  for (const item of tryList) {
    for (const rel of item.rels) {
      const fullPath = path.join(browsersDir, item.dir, rel);
      if (fs.existsSync(fullPath)) {
        return fullPath;
      }
    }
  }
  return null;
}

function resolveChromiumExecutable(chromium, headless) {
  // 1. Explicit PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    if (!fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)) {
      throw new Error(
        `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH does not exist: ${process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}`,
      );
    }
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }

  // 2. Playwright default executable if it exists on disk
  try {
    const defaultExe = chromium.executablePath();
    if (defaultExe && fs.existsSync(defaultExe)) {
      if (headless || !defaultExe.includes('headless_shell')) {
        return defaultExe;
      }
    }
  } catch {
    // Fallback to ms-playwright scan
  }

  // 3. Scan PLAYWRIGHT_BROWSERS_PATH / %LOCALAPPDATA%\ms-playwright
  const browserRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : null,
    process.env.HOME ? path.join(process.env.HOME, '.cache', 'ms-playwright') : null,
  ].filter(Boolean);

  for (const root of browserRoots) {
    const found = findChromiumBinariesInDir(root, headless);
    if (found) return found;
  }

  throw new Error(
    `Could not locate Chromium executable in ms-playwright (${browserRoots.join(', ')}). Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.`,
  );
}

async function launchChromiumBrowser(headed = false) {
  const headless = !headed;
  const { pw, resolvedFrom } = await resolvePlaywrightModule();
  const executablePath = resolveChromiumExecutable(pw.chromium, headless);
  const browser = await pw.chromium.launch({
    headless,
    executablePath,
  });
  return { pw, browser, executablePath, resolvedFrom };
}

// ─────────────────────────────────────────────────────────────────────────────
// Reporting & Assertion Harness
// ─────────────────────────────────────────────────────────────────────────────
const results = [];
let currentTier = 'INIT';

function assert(cond, message) {
  if (!cond) {
    throw new Error(message);
  }
}

async function runCheck(tier, name, fn) {
  currentTier = tier;
  const start = Date.now();
  try {
    const detail = await fn();
    const ms = Date.now() - start;
    results.push({ tier, name, status: 'PASS', ms, detail: detail || '' });
    console.log(`  [PASS] [${tier}] ${name} (${ms}ms)${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    const ms = Date.now() - start;
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ tier, name, status: 'FAIL', ms, detail: msg });
    console.error(`  [FAIL] [${tier}] ${name} (${ms}ms) — ${msg}`);
    throw err;
  }
}

function printSummary() {
  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log('\n' + '='.repeat(78));
  console.log('E2E ANKI VERIFICATION SUMMARY');
  console.log('='.repeat(78));
  for (const r of results) {
    const tag = r.status === 'PASS' ? 'PASS' : 'FAIL';
    console.log(`  [${tag}] [${r.tier}] ${r.name} (${r.ms}ms)${r.detail ? ` — ${r.detail}` : ''}`);
  }
  console.log('-'.repeat(78));
  console.log(`  Total: ${results.length} | Passed: ${passed} | Failed: ${failed}`);
  console.log('='.repeat(78));
}

// ─────────────────────────────────────────────────────────────────────────────
// tRPC Request/Response Spy & Error Guards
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

function attachPageMonitor(page, state) {
  const isNonFatalReactDevWarning = (text) =>
    text.startsWith('Warning: forwardRef render functions') ||
    text.startsWith('Warning: Invalid DOM property') ||
    text.startsWith('Warning: Prop `%s` did not match') ||
    text.startsWith('Warning: validateDOMNesting');

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (!isNonFatalReactDevWarning(text)) {
        state.consoleErrors.push(`[${currentTier}] console.error: ${text}`);
      }
    }
  });

  page.on('pageerror', (err) => {
    state.pageErrors.push(`[${currentTier}] pageerror: ${err?.message || String(err)}`);
  });

  page.on('request', (req) => {
    const procs = parseTrpcProcs(req.url());
    if (procs.length === 0) return;
    const inputs = parseTrpcInputs(req);
    if (procs.includes('anki.browseCards')) {
      state.inFlightBrowse = (state.inFlightBrowse || 0) + 1;
    }
    state.trpcRequests.push({
      url: req.url(),
      method: req.method(),
      procs,
      inputs,
      ts: Date.now(),
    });
  });

  page.on('requestfailed', (req) => {
    const procs = parseTrpcProcs(req.url());
    if (procs.includes('anki.browseCards')) {
      state.inFlightBrowse = Math.max(0, (state.inFlightBrowse || 0) - 1);
    }
  });

  page.on('response', async (res) => {
    const url = res.url();
    const procs = parseTrpcProcs(url);
    if (procs.length === 0) return;

    if (procs.includes('anki.browseCards')) {
      state.inFlightBrowse = Math.max(0, (state.inFlightBrowse || 0) - 1);
    }

    if (res.status() >= 500) {
      state.trpcServerErrors.push(`[${currentTier}] HTTP ${res.status()} on ${url}`);
    }

    const interesting = procs.some(
      (p) =>
        p === 'anki.addCard' ||
        p === 'anki.deleteCard' ||
        p === 'anki.submitReview' ||
        p === 'anki.undoReview' ||
        p === 'anki.browseCards',
    );
    if (!interesting) return;

    try {
      const json = await res.json();
      const decoded = extractTrpcResults(procs, json);
      for (const item of decoded) {
        if (item.error) continue;
        if (item.proc === 'anki.addCard' && item.data?.id) {
          state.createdCards.set(item.data.id, {
            termId: item.data.id,
            studySetId: item.data.studySetId || ROOT_DECK_ID,
            word: item.data.word || '',
          });
        } else if (item.proc === 'anki.deleteCard' && item.data?.deletedId) {
          state.createdCards.delete(item.data.deletedId);
        } else if (item.proc === 'anki.submitReview' && item.data?.undoData) {
          const ud = item.data.undoData;
          state.pendingUndos.set(ud.reviewLogId, ud);
        } else if (item.proc === 'anki.undoReview') {
          // Match by input reviewLogId if available
          const reqInputs = parseTrpcInputs(res.request());
          for (const inp of reqInputs) {
            if (inp?.reviewLogId) {
              state.pendingUndos.delete(inp.reviewLogId);
            }
          }
        }
      }
    } catch {
      // Non-JSON or aborted response body
    }
  });
}

function resetSpy(state) {
  state.trpcRequests.length = 0;
}

function countProcCalls(state, procName) {
  return state.trpcRequests.filter((r) => r.procs.includes(procName)).length;
}

function getProcCalls(state, procName) {
  return state.trpcRequests.filter((r) => r.procs.includes(procName));
}

function assertZeroErrors(state, label) {
  const all = [...state.consoleErrors, ...state.pageErrors, ...state.trpcServerErrors];
  if (all.length > 0) {
    throw new Error(`Runtime errors detected (${label}):\n  - ${all.join('\n  - ')}`);
  }
}

async function waitForTrpcResponse(page, procName, timeout = 15000) {
  return page.waitForResponse(
    (res) => parseTrpcProcs(res.url()).includes(procName) && res.status() < 500,
    { timeout },
  );
}

async function runOptionalBrowse(page, state, actionFn, { waitWindowMs = 300, timeoutMs = 15000 } = {}) {
  const before = countProcCalls(state, 'anki.browseCards');
  await actionFn();
  const deadlineWaitReq = Date.now() + waitWindowMs;
  while (Date.now() < deadlineWaitReq) {
    if (countProcCalls(state, 'anki.browseCards') > before || (state.inFlightBrowse || 0) > 0) {
      break;
    }
    await page.waitForTimeout(40);
  }
  const deadlineResp = Date.now() + timeoutMs;
  while ((state.inFlightBrowse || 0) > 0) {
    if (Date.now() > deadlineResp) {
      throw new Error(`Timed out waiting for in-flight anki.browseCards (${state.inFlightBrowse})`);
    }
    await page.waitForTimeout(50);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Opaque-Box UI Helpers (Resilient to M1/M2 Refactors)
// ─────────────────────────────────────────────────────────────────────────────
async function authenticateDevLogin(page) {
  const loginUrl = `${BASE_URL}/api/auth/dev-login?email=${encodeURIComponent(DEV_LOGIN_EMAIL)}&callbackUrl=${encodeURIComponent('/' + ROOT_DECK_ID)}`;
  const res = await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  assert(res && res.status() < 500, `dev-login failed with status ${res?.status()}`);
  await page.waitForURL(new RegExp(`/${ROOT_DECK_ID}`), { timeout: 30000 });
  await page.getByRole('heading', { name: '4000 Essential English Words' }).waitFor({ state: 'visible', timeout: 30000 });
}

async function readDeckHubSummary(page, deck) {
  await page.getByRole('heading', { name: new RegExp(escapeRegex(deck.shortName), 'i') }).first().waitFor({ state: 'visible', timeout: 20000 });
  const totalRegex = new RegExp(`Total cards:\\s*${escapeRegex(deck.subtreeTerms.toLocaleString())}`, 'i');
  await page.getByText(totalRegex).first().waitFor({ state: 'visible', timeout: 15000 });

  // Wait until spinners disappear and numeric headings appear for New, Learning, To Review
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

  return {
    newCount,
    learnCount,
    reviewCount,
    totalDue: newCount + learnCount + reviewCount,
  };
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function expandCardBrowser(page, state) {
  const heading = page.getByRole('heading', { name: /Cards in This Deck/i }).first();
  await heading.waitFor({ state: 'visible', timeout: 15000 });

  // Confirm collapsed before expanding
  const preRows = await page.locator('table tbody tr').count();
  assert(preRows === 0, `Expected Card Browser collapsed (0 rows) before expand, found ${preRows}`);

  const browseWait = waitForTrpcResponse(page, 'anki.browseCards', 20000);

  // Locate toggle inside the Cards in This Deck header container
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

  if (!clicked) {
    await heading.click();
  }

  await browseWait;
  assert(countProcCalls(state, 'anki.browseCards') >= 1, 'Expected anki.browseCards to fire after expanding Card Browser');
  await page.locator('table tbody tr').first().waitFor({ state: 'visible', timeout: 20000 });
}

async function scrollBrowserToAutoLoad(page) {
  await page.evaluate(async () => {
    const rows = document.querySelectorAll('table tbody tr');
    const lastRow = rows[rows.length - 1];
    if (lastRow) {
      lastRow.scrollIntoView({ behavior: 'instant', block: 'end' });
    }
    // Scroll any scrollable parent containers
    let el = lastRow?.parentElement || document.querySelector('table')?.parentElement;
    while (el) {
      if (el.scrollHeight > el.clientHeight + 4) {
        el.scrollTop = el.scrollHeight;
      }
      el = el.parentElement;
    }
    window.scrollTo(0, document.body.scrollHeight);
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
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

async function createDisposableCardViaModal(page, frontText, backText) {
  await page.getByRole('button', { name: 'Add Card' }).click();
  const modal = page.getByRole('dialog').filter({ hasText: /Add Anki Card/i });
  await modal.waitFor({ state: 'visible', timeout: 10000 });

  const textareas = modal.locator('textarea');
  const count = await textareas.count();
  assert(count >= 1, `Expected at least 1 textarea in Add Anki Card modal, found ${count}`);
  await textareas.nth(0).fill(frontText);
  if (count >= 2) {
    await textareas.nth(1).fill(backText);
  }

  const addRes = waitForTrpcResponse(page, 'anki.addCard', 15000);
  await modal.getByRole('button', { name: /^Add Card$/i }).click();
  await addRes;
  await modal.waitFor({ state: 'hidden', timeout: 10000 });
}

async function searchCardBrowser(page, stateOrQuery, maybeQuery) {
  const query = typeof stateOrQuery === 'string' ? stateOrQuery : maybeQuery;
  const input = page.getByPlaceholder(/Search cards/i);
  await input.waitFor({ state: 'visible', timeout: 10000 });
  if (typeof stateOrQuery === 'object' && stateOrQuery) {
    await runOptionalBrowse(
      page,
      stateOrQuery,
      () => input.fill(query),
      { waitWindowMs: 550, timeoutMs: 15000 },
    );
  } else {
    const resPromise = waitForTrpcResponse(page, 'anki.browseCards', 15000);
    await input.fill(query);
    await resPromise;
  }
  await page.waitForTimeout(150);
}

async function deleteDisposableCardInRow(page, rowLocator) {
  await rowLocator.locator('button[aria-label="Delete card"]').click();
  const confirm = page.getByRole('dialog').filter({ hasText: /Delete this card\?/i });
  await confirm.waitFor({ state: 'visible', timeout: 10000 });
  const delWait = waitForTrpcResponse(page, 'anki.deleteCard', 15000);
  await confirm.getByRole('button', { name: 'Delete Card' }).click();
  await delWait;
  await confirm.waitFor({ state: 'hidden', timeout: 10000 });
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
  assert(!hasError, `${contextDesc}: Study view showed Error Loading Review Queue`);

  const showAnswerBtn = page.getByRole('button', { name: /Show Answer/i });
  const hasCard = await showAnswerBtn.isVisible().catch(() => false);
  const hasCongrats = await page.getByRole('heading', { name: /Congratulations!/i }).isVisible().catch(() => false);

  assert(hasCard || hasCongrats, `${contextDesc}: Blank screen — neither Show Answer nor Congratulations! rendered`);

  if (hasCard) {
    const counts = await readStudyCounts(page);
    const total = counts.newCount + counts.learnCount + counts.reviewCount;
    assert(
      total > 0,
      `${contextDesc}: Fake 0/0/0 counts detected while Show Answer is rendered (New:${counts.newCount}, Learn:${counts.learnCount}, Review:${counts.reviewCount})`,
    );
    return { mode: 'card', counts };
  }

  return { mode: 'congrats', counts: { newCount: 0, learnCount: 0, reviewCount: 0 } };
}

// ─────────────────────────────────────────────────────────────────────────────
// Safety Cleanup via Authenticated tRPC Request Context
// ─────────────────────────────────────────────────────────────────────────────
async function runSafetyCleanup(request, state, runTag) {
  console.log('\n[Cleanup] Running DB hygiene safety cleanup...');

  // 1. Replay any un-undone submitReview calls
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

  // 2. Discover any remaining cards matching runTag via anki.browseCards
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

  // 3. Delete all tracked disposable cards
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

  // 4. Verify zero remaining runTag cards
  try {
    const verifyParam = encodeURIComponent(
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
    const verifyRes = await request.get(`${BASE_URL}/api/trpc/anki.browseCards?input=${verifyParam}`);
    if (verifyRes.ok()) {
      const body = await verifyRes.json();
      const remaining = body?.result?.data?.json?.totalCount ?? -1;
      if (remaining !== 0) {
        throw new Error(`DB hygiene verification failed: ${remaining} disposable cards remain for tag ${runTag}`);
      }
      console.log(`  [Cleanup] Verified 0 remaining ${runTag} cards in DB.`);
    }
  } catch (e) {
    console.error('  [Cleanup] Verification check failed:', e);
    throw e;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tier 1: Feature Coverage
// ─────────────────────────────────────────────────────────────────────────────
async function runTier1(page, state, runTag) {
  console.log('\n--- TIER 1: Feature Coverage ---');

  await runCheck('T1', 'Auth & Zero-Error Guard on Root Deck Hub', async () => {
    await authenticateDevLogin(page);
    await page.getByRole('button', { name: 'Study Now' }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByRole('button', { name: 'Add Card' }).waitFor({ state: 'visible', timeout: 15000 });
    assertZeroErrors(state, 'T1 Auth');
    return 'Authenticated via dev-login';
  });

  await runCheck('T1', 'Deck Hub Upper Load (R1): 0 browseCards requests & collapsed browser', async () => {
    resetSpy(state);
    await page.goto(`${BASE_URL}/${ROOT_DECK_ID}`, { waitUntil: 'domcontentloaded' });
    const counts = await readDeckHubSummary(page, DECKS[0]);
    await page.getByRole('heading', { name: /Subdecks\s*\(7\)/i }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByRole('heading', { name: /Cards in This Deck/i }).waitFor({ state: 'visible', timeout: 15000 });

    await page.waitForTimeout(300);
    const browseCalls = countProcCalls(state, 'anki.browseCards');
    assert(browseCalls === 0, `R1 violation: anki.browseCards fired ${browseCalls} time(s) on initial Deck Hub load`);
    const rowCount = await page.locator('table tbody tr').count();
    assert(rowCount === 0, `R1 violation: Card Browser rendered ${rowCount} rows while expected collapsed`);
    assertZeroErrors(state, 'T1 Upper Deck Hub');
    return `New=${counts.newCount}, Learn=${counts.learnCount}, Review=${counts.reviewCount}, browseCards=0`;
  });

  await runCheck('T1', 'On-Click Expand & 5 -> 15 -> Next/Prev Pagination (R1, R2)', async () => {
    resetSpy(state);
    await expandCardBrowser(page, state);
    await waitForRowCount(page, 5);

    // Scroll to load remaining 10 cards (5 -> 15) and verify stops auto-loading
    await scrollBrowserToAutoLoad(page);
    await waitForRowCount(page, 15);
    const callsAt15 = countProcCalls(state, 'anki.browseCards');
    await page.waitForTimeout(900);
    const rowsAfterWait = await page.locator('table tbody tr').count();
    const callsAfterWait = countProcCalls(state, 'anki.browseCards');
    assert(rowsAfterWait === 15, `R2 violation: Expected auto-load to stop at 15 cards, got ${rowsAfterWait}`);
    assert(callsAfterWait === callsAt15, `R2 violation: Extra browseCards fired after reaching 15 (${callsAt15} -> ${callsAfterWait})`);

    // Next -> Page 2 (5 cards -> scroll -> 15 cards)
    const nextBtn = page.getByRole('button', { name: /^Next(\s+page)?$/i }).first();
    await nextBtn.waitFor({ state: 'visible', timeout: 10000 });
    const page2Wait = waitForTrpcResponse(page, 'anki.browseCards', 15000);
    await nextBtn.click();
    await page2Wait;
    await waitForRowCount(page, 5);

    await scrollBrowserToAutoLoad(page);
    await waitForRowCount(page, 15);

    // Verify Cards view #16 index badge on Page 2
    const cardsViewBtn = page.getByRole('button', { name: /^Cards$/i }).first();
    if (await cardsViewBtn.isVisible().catch(() => false)) {
      await cardsViewBtn.click();
      await page.getByText('#16', { exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
      await page.getByRole('button', { name: /^Table$/i }).first().click();
      await waitForRowCount(page, 15);
    }

    // Prev -> Page 1 (may resolve immediately from 10s React Query cache or refetch)
    const prevBtn = page.getByRole('button', { name: /^(Prev|Previous)(\s+page)?$/i }).first();
    await runOptionalBrowse(page, state, () => prevBtn.click());
    await page.getByText(/Page 1 of/i).first().waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForFunction(
      () => {
        const rows = document.querySelectorAll('table tbody tr').length;
        return rows === 5 || rows === 15;
      },
      null,
      { timeout: 15000 },
    );
    assertZeroErrors(state, 'T1 Pagination');
    return 'Page 1 (5->15, stops) -> Page 2 (5->15, #16) -> Prev -> Page 1';
  });

  await runCheck('T1', 'Card Browser Search, State Pills, Subdeck Filter, Sort & Drawer', async () => {
    // Search
    await searchCardBrowser(page, state, 'agree');
    const searchRows = await page.locator('table tbody tr').count();
    assert(searchRows > 0, 'Expected search "agree" to return at least 1 card');
    const firstSearchText = ((await page.locator('table tbody tr').first().textContent()) || '').toLowerCase();
    assert(firstSearchText.includes('agree'), `Expected search "agree" row to contain "agree", got: ${firstSearchText.slice(0, 80)}`);
    await searchCardBrowser(page, state, '');

    // State pills
    const suspendedPill = page.getByRole('button', { name: /^Suspended\s*\(769\)/i }).first();
    await runOptionalBrowse(page, state, () => suspendedPill.click());
    await page.locator('table tbody tr').first().waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('table tbody tr').first().getByText('Suspended', { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });

    for (const pillName of [/^New\s*\(/i, /^Learning\s*\(/i, /^Young\s*\(/i, /^Mature\s*\(/i, /^All\s*\(/i]) {
      const pill = page.getByRole('button', { name: pillName }).first();
      await runOptionalBrowse(page, state, () => pill.click());
    }

    // Subdeck filter (1.Book)
    const subdeckSelect = page.locator('select').filter({ hasText: 'All decks' }).first();
    await runOptionalBrowse(page, state, () => subdeckSelect.selectOption(BOOK1_DECK_ID));
    await page.locator('table tbody tr').first().waitFor({ state: 'visible', timeout: 15000 });
    const subdeckRowText = (await page.locator('table tbody tr').first().textContent()) || '';
    assert(subdeckRowText.includes('1.Book'), `Expected 1.Book subdeck filter row to display 1.Book, got: ${subdeckRowText.slice(0, 80)}`);
    await runOptionalBrowse(page, state, () => subdeckSelect.selectOption('all'));

    // Sort alpha_asc
    const sortSelect = page.locator('select').filter({ hasText: 'Sort: Deck order' }).first();
    await runOptionalBrowse(page, state, () => sortSelect.selectOption('alpha_asc'));
    const sortedFronts = await page.locator('table tbody tr').evaluateAll((rows) =>
      rows.slice(0, 5).map((r) => {
        const cell = r.querySelectorAll('td')[1];
        return (cell?.querySelector('p')?.textContent || cell?.textContent || '').trim();
      }),
    );
    for (let i = 1; i < sortedFronts.length; i++) {
      assert(
        sortedFronts[i - 1].localeCompare(sortedFronts[i], undefined, { sensitivity: 'base' }) <= 0,
        `Expected alpha_asc sort order, got "${sortedFronts[i - 1]}" before "${sortedFronts[i]}"`,
      );
    }
    await runOptionalBrowse(page, state, () => sortSelect.selectOption('order'));

    // Card Detail Drawer open & close
    await page.locator('table tbody tr').first().click();
    const drawer = page.getByRole('dialog').filter({ hasText: 'Card Details' });
    await drawer.waitFor({ state: 'visible', timeout: 10000 });
    await drawer.getByText('Queue / State').waitFor({ state: 'visible', timeout: 5000 });
    await drawer.getByRole('button', { name: 'Close' }).click();
    await drawer.waitFor({ state: 'hidden', timeout: 10000 });

    assertZeroErrors(state, 'T1 Search/Filter/Sort/Drawer');
    return 'Search, 6 state pills, 1.Book subdeck, alpha_asc sort, Card Details drawer verified';
  });

  await runCheck('T1', 'Card Browser Safe Mutations: Add, Optimistic Suspend/Unsuspend, Edit, Bulk & Delete', async () => {
    const front1 = `${runTag}_CARD_1`;
    const back1 = `${runTag}_BACK_1`;
    const front2 = `${runTag}_CARD_2`;
    const back2 = `${runTag}_BACK_2`;

    await createDisposableCardViaModal(page, front1, back1);
    await createDisposableCardViaModal(page, front2, back2);

    await searchCardBrowser(page, state, runTag);
    await waitForRowCount(page, 2, 15000);

    // Single Suspend -> immediate UI update -> Unsuspend
    const row1 = page.locator('table tbody tr', { hasText: front1 }).first();
    const suspMut = waitForTrpcResponse(page, 'anki.setCardSuspended', 15000);
    await row1.locator('button[aria-label="Suspend card"]').click();
    // Expect immediate optimistic UI feedback
    await row1.getByText('Suspended', { exact: true }).first().waitFor({ state: 'visible', timeout: 3000 });
    await suspMut;

    const unsuspMut = waitForTrpcResponse(page, 'anki.setCardSuspended', 15000);
    await row1.locator('button[aria-label="Unsuspend card"]').click();
    await unsuspMut;

    // Edit disposable card 1
    await row1.locator('button[aria-label="Edit card"]').click();
    const editModal = page.getByRole('dialog').filter({ hasText: /Edit Anki Card/i });
    await editModal.waitFor({ state: 'visible', timeout: 10000 });
    const editedFront1 = `${front1}_EDITED`;
    await editModal.locator('textarea').first().fill(editedFront1);
    const updMut = waitForTrpcResponse(page, 'anki.updateCard', 15000);
    await editModal.getByRole('button', { name: 'Save Changes' }).click();
    await updMut;
    await editModal.waitFor({ state: 'hidden', timeout: 10000 });
    await page.locator('table tbody tr', { hasText: editedFront1 }).first().waitFor({ state: 'visible', timeout: 10000 });

    // Bulk select + Bulk Suspend -> Bulk Unsuspend
    const row1Edited = page.locator('table tbody tr', { hasText: editedFront1 }).first();
    const row2 = page.locator('table tbody tr', { hasText: front2 }).first();
    await row1Edited.locator('label.chakra-checkbox').first().click();
    await row2.locator('label.chakra-checkbox').first().click();
    await page.getByText(/2 cards? selected/i).waitFor({ state: 'visible', timeout: 5000 });

    const bulkSuspWait = waitForTrpcResponse(page, 'anki.bulkCardAction', 15000);
    await page.getByRole('button', { name: 'Suspend', exact: true }).click();
    await bulkSuspWait;
    await row1Edited.getByText('Suspended', { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });
    await row2.getByText('Suspended', { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });

    // Re-check if bulk action cleared selection
    if (!(await page.getByText(/2 cards? selected/i).isVisible().catch(() => false))) {
      await row1Edited.locator('label.chakra-checkbox').first().click();
      await row2.locator('label.chakra-checkbox').first().click();
    }
    const bulkUnsuspWait = waitForTrpcResponse(page, 'anki.bulkCardAction', 15000);
    await page.getByRole('button', { name: 'Unsuspend', exact: true }).click();
    await bulkUnsuspWait;

    // Bulk Delete both disposable cards
    if (!(await page.getByText(/2 cards? selected/i).isVisible().catch(() => false))) {
      await row1Edited.locator('label.chakra-checkbox').first().click();
      await row2.locator('label.chakra-checkbox').first().click();
    }
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const bulkDelModal = page.getByRole('dialog').filter({ hasText: /Delete 2 selected/i });
    await bulkDelModal.waitFor({ state: 'visible', timeout: 10000 });
    const bulkDelWait = waitForTrpcResponse(page, 'anki.bulkCardAction', 15000);
    await bulkDelModal.getByRole('button', { name: 'Delete Cards' }).click();
    await bulkDelWait;
    await bulkDelModal.waitFor({ state: 'hidden', timeout: 10000 });

    await waitForRowCount(page, 0, 15000);
    state.createdCards.clear();
    await searchCardBrowser(page, state, '');
    assertZeroErrors(state, 'T1 Mutations & Cleanup');
    return 'Add, optimistic Suspend/Unsuspend, Edit, Bulk Suspend/Unsuspend, Bulk Delete verified';
  });

  await runCheck('T1', 'Deck Options Modal, Stats Modal (Suspended 769), and /home Deck Tree', async () => {
    // Options modal
    await page.getByRole('button', { name: 'Options' }).click();
    const optModal = page.getByRole('dialog').filter({ hasText: 'Deck Options (Anki V3)' });
    await optModal.waitFor({ state: 'visible', timeout: 10000 });
    await optModal.getByText('New cards/day').waitFor({ state: 'visible', timeout: 5000 });
    await optModal.getByRole('button', { name: 'Cancel' }).click();
    await optModal.waitFor({ state: 'hidden', timeout: 10000 });

    // Stats modal
    await page.getByRole('button', { name: 'Stats' }).click();
    const statsModal = page.getByRole('dialog').filter({ hasText: 'Anki Statistics' });
    await statsModal.waitFor({ state: 'visible', timeout: 15000 });
    await statsModal.getByText('Card Counts').waitFor({ state: 'visible', timeout: 20000 });
    const suspendedSection = statsModal.getByText(/Suspended \/ Leech Cards\s*\(769\)/i);
    await suspendedSection.scrollIntoViewIfNeeded();
    await suspendedSection.waitFor({ state: 'visible', timeout: 10000 });
    await statsModal.getByRole('button', { name: 'Close' }).click();
    await statsModal.waitFor({ state: 'hidden', timeout: 10000 });

    // /home Anki Deck Tree
    await page.goto(`${BASE_URL}/home`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: /Anki Decks \(SRS\)/i }).waitFor({ state: 'visible', timeout: 20000 });
    await page.getByRole('button', { name: '4000 Essential English Words' }).first().waitFor({ state: 'visible', timeout: 15000 });
    await page.getByRole('button', { name: '1.Book' }).first().click();
    await page.waitForURL(new RegExp(`/${BOOK1_DECK_ID}`), { timeout: 15000 });
    await page.getByRole('heading', { name: /1\.Book/i }).first().waitFor({ state: 'visible', timeout: 15000 });

    assertZeroErrors(state, 'T1 Options/Stats/Home');
    return 'Options modal, Stats modal (Suspended 769), and /home -> 1.Book tree verified';
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Tier 2: Boundary & Corner Cases
// ─────────────────────────────────────────────────────────────────────────────
async function runTier2(page, state, runTag) {
  console.log('\n--- TIER 2: Boundary & Corner Cases ---');

  await page.goto(`${BASE_URL}/${ROOT_DECK_ID}`, { waitUntil: 'domcontentloaded' });
  await readDeckHubSummary(page, DECKS[0]);
  await expandCardBrowser(page, state);
  await waitForRowCount(page, 5);

  await runCheck('T2', 'Search yielding 0 results renders clean empty state', async () => {
    await searchCardBrowser(page, state, 'E2E_NONEXISTENT_XYZ_999999');
    await waitForRowCount(page, 0, 10000);
    assertZeroErrors(state, 'T2 0-result search');
    await searchCardBrowser(page, state, '');
    return '0 rows rendered with zero errors';
  });

  await runCheck('T2', 'Search yielding <5 results renders <5 rows with no extra auto-load', async () => {
    const uniqueFront = `${runTag}_BVA_SINGLE`;
    await createDisposableCardViaModal(page, uniqueFront, `${runTag}_BVA_BACK`);
    try {
      await searchCardBrowser(page, state, uniqueFront);
      await waitForRowCount(page, 1, 15000);
      resetSpy(state);
      await scrollBrowserToAutoLoad(page);
      await page.waitForTimeout(700);
      const rows = await page.locator('table tbody tr').count();
      assert(rows === 1, `Expected 1 row, got ${rows}`);
      assert(countProcCalls(state, 'anki.browseCards') === 0, 'Unexpected browseCards call on <5 search result scroll');
      await deleteDisposableCardInRow(page, page.locator('table tbody tr', { hasText: uniqueFront }).first());
      await searchCardBrowser(page, state, '');
    } finally {
      // Cleanup handled by finally if needed
    }
    assertZeroErrors(state, 'T2 <5-result search');
    return '1 row rendered (<5), no extra browseCards on scroll, cleaned up';
  });

  await runCheck('T2', 'Page 1 Prev button is disabled', async () => {
    const prevBtn = page.getByRole('button', { name: /^(Prev|Previous)(\s+page)?$/i }).first();
    await prevBtn.waitFor({ state: 'visible', timeout: 10000 });
    const disabled = await prevBtn.isDisabled();
    assert(disabled, 'Expected Prev button on Page 1 to be disabled');
    assertZeroErrors(state, 'T2 Page 1 Prev disabled');
    return 'Prev disabled on Page 1';
  });

  await runCheck('T2', 'Switching state/subdeck filter from Page 2 resets cleanly to Page 1 (5 -> 15)', async () => {
    const nextBtn = page.getByRole('button', { name: /^Next(\s+page)?$/i }).first();
    await runOptionalBrowse(page, state, () => nextBtn.click());
    await waitForRowCount(page, 5);

    const subdeckSelect = page.locator('select').filter({ hasText: 'All decks' }).first();
    await runOptionalBrowse(page, state, () => subdeckSelect.selectOption(BOOK1_DECK_ID));
    await waitForRowCount(page, 5);

    const prevDisabledAfterReset = await page
      .getByRole('button', { name: /^(Prev|Previous)(\s+page)?$/i })
      .first()
      .isDisabled();
    assert(prevDisabledAfterReset, 'Expected Prev button disabled after filter reset to Page 1');

    await scrollBrowserToAutoLoad(page);
    await waitForRowCount(page, 15);

    await runOptionalBrowse(page, state, () => subdeckSelect.selectOption('all'));
    assertZeroErrors(state, 'T2 Filter Reset to Page 1');
    return 'Page 2 -> 1.Book filter -> reset to Page 1 (5 -> 15)';
  });

  await runCheck('T2', 'Duplicate-Action Guard: Rapid double-click on Suspend fires only 1 mutation', async () => {
    const lockFront = `${runTag}_LOCK`;
    await createDisposableCardViaModal(page, lockFront, `${runTag}_LOCK_BACK`);
    await searchCardBrowser(page, state, lockFront);
    await waitForRowCount(page, 1, 15000);

    const row = page.locator('table tbody tr', { hasText: lockFront }).first();
    const suspBtn = row.locator('button[aria-label="Suspend card"]');
    resetSpy(state);
    const mutWait = waitForTrpcResponse(page, 'anki.setCardSuspended', 15000);
    await suspBtn.dblclick();
    await mutWait;
    await page.waitForTimeout(500);
    const suspCount = countProcCalls(state, 'anki.setCardSuspended');
    assert(suspCount === 1, `Duplicate-action violation: dblclick Suspend fired ${suspCount} mutations (expected 1)`);

    // Restore & delete disposable card
    const unsuspWait = waitForTrpcResponse(page, 'anki.setCardSuspended', 15000);
    await row.locator('button[aria-label="Unsuspend card"]').click();
    await unsuspWait;
    await deleteDisposableCardInRow(page, row);
    await searchCardBrowser(page, state, '');
    assertZeroErrors(state, 'T2 Suspend double-click guard');
    return '1 setCardSuspended mutation on dblclick';
  });

  await runCheck('T2', 'Duplicate-Action Guards in Study: Space hold & rapid double-click Rating/Undo', async () => {
    // Pick first deck with due cards
    let studyDeck = null;
    for (const d of DECKS) {
      await page.goto(`${BASE_URL}/${d.id}`, { waitUntil: 'domcontentloaded' });
      const summary = await readDeckHubSummary(page, d);
      if (summary.totalDue > 0) {
        studyDeck = d;
        break;
      }
    }
    assert(studyDeck, 'Expected at least 1 deck in 4000 Essential English Words to have due cards');

    await page.getByRole('button', { name: 'Study Now' }).click();
    await page.waitForURL(new RegExp(`/${studyDeck.id}/anki`), { timeout: 15000 });
    const ready = await waitForStudyReady(page, 'T2 Study Guard');
    assert(ready.mode === 'card', `Expected active card in ${studyDeck.shortName}`);

    // 1. Space hold + repeat events must flip ONLY (0 submitReview)
    resetSpy(state);
    await page.keyboard.down('Space');
    await page.evaluate(() => {
      for (let i = 0; i < 4; i++) {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true, bubbles: true }),
        );
      }
    });
    await page.waitForTimeout(300);
    await page.keyboard.up('Space');
    await page.waitForTimeout(300);

    await page.getByRole('button', { name: /Good/i }).waitFor({ state: 'visible', timeout: 10000 });
    assert(
      countProcCalls(state, 'anki.submitReview') === 0,
      `Space hold guard violation: submitReview fired ${countProcCalls(state, 'anki.submitReview')} times on Space hold`,
    );

    // 2. Rapid double-click on Good rating button fires only 1 submitReview
    resetSpy(state);
    const submitWait = waitForTrpcResponse(page, 'anki.submitReview', 15000);
    const goodBtn = page.getByRole('button', { name: /Good/i });
    await goodBtn.evaluate((el) => {
      el.click();
      el.click();
    });
    await submitWait;
    await page.waitForTimeout(500);
    const submitCalls = countProcCalls(state, 'anki.submitReview');
    assert(submitCalls === 1, `Rating double-click violation: fired ${submitCalls} submitReview calls (expected 1)`);

    // 3. Rapid double-click on Undo last review fires only 1 undoReview
    const undoBtn = page.getByRole('button', { name: 'Undo last review' });
    await undoBtn.waitFor({ state: 'visible', timeout: 10000 });
    resetSpy(state);
    const undoWait = waitForTrpcResponse(page, 'anki.undoReview', 15000);
    await undoBtn.evaluate((el) => {
      el.click();
      el.click();
    });
    await undoWait;
    await page.waitForTimeout(500);
    const undoCalls = countProcCalls(state, 'anki.undoReview');
    assert(undoCalls === 1, `Undo double-click violation: fired ${undoCalls} undoReview calls (expected 1)`);

    assertZeroErrors(state, 'T2 Study duplicate guards');
    return `Verified Space hold (0 reviews), Good x2 (1 submitReview), Undo x2 (1 undoReview) on ${studyDeck.shortName}`;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Tier 3: Cross-Feature Combinations
// ─────────────────────────────────────────────────────────────────────────────
async function runTier3(page, state, runTag) {
  console.log('\n--- TIER 3: Cross-Feature Combinations ---');

  await runCheck('T3', 'Subdeck (1.Book) + State (Suspended) + Sort (alpha_asc) + 5->15->Next', async () => {
    await page.goto(`${BASE_URL}/${ROOT_DECK_ID}`, { waitUntil: 'domcontentloaded' });
    await readDeckHubSummary(page, DECKS[0]);
    await expandCardBrowser(page, state);
    await waitForRowCount(page, 5);

    const subdeckSelect = page.locator('select').filter({ hasText: 'All decks' }).first();
    await runOptionalBrowse(page, state, () => subdeckSelect.selectOption(BOOK1_DECK_ID));

    const suspPill = page.getByRole('button', { name: /^Suspended\s*\(/i }).first();
    await runOptionalBrowse(page, state, () => suspPill.click());

    const sortSelect = page.locator('select').filter({ hasText: 'Sort: Deck order' }).first();
    await runOptionalBrowse(page, state, () => sortSelect.selectOption('alpha_asc'));

    const initialCount = await page.locator('table tbody tr').count();
    assert(initialCount > 0 && initialCount <= 5, `Expected 1..5 initial rows, got ${initialCount}`);

    if (initialCount === 5) {
      await scrollBrowserToAutoLoad(page);
      await page.waitForTimeout(600);
      const afterScrollCount = await page.locator('table tbody tr').count();
      assert(afterScrollCount >= 5 && afterScrollCount <= 15, `Expected 5..15 rows after scroll, got ${afterScrollCount}`);

      const nextBtn = page.getByRole('button', { name: /^Next(\s+page)?$/i }).first();
      if (afterScrollCount === 15 && (await nextBtn.isEnabled().catch(() => false))) {
        await runOptionalBrowse(page, state, () => nextBtn.click());
        const p2Count = await page.locator('table tbody tr').count();
        assert(p2Count > 0 && p2Count <= 5, `Expected 1..5 rows on Page 2 initial load, got ${p2Count}`);
      }
    }

    assertZeroErrors(state, 'T3 Browser combo');
    return '1.Book + Suspended + alpha_asc + 5->15->Next combo verified';
  });

  await runCheck('T3', 'Add & Edit disposable card in Browser -> Deck Hub Total cards syncs cleanly', async () => {
    await page.goto(`${BASE_URL}/${ROOT_DECK_ID}`, { waitUntil: 'domcontentloaded' });
    await readDeckHubSummary(page, DECKS[0]);
    await expandCardBrowser(page, state);

    const syncFront = `${runTag}_SYNC_1`;
    await createDisposableCardViaModal(page, syncFront, `${runTag}_SYNC_BACK`);
    await page.getByText(/Total cards:\s*3,874/i).first().waitFor({ state: 'visible', timeout: 15000 });

    await searchCardBrowser(page, state, syncFront);
    const row = page.locator('table tbody tr', { hasText: syncFront }).first();
    await row.locator('button[aria-label="Edit card"]').click();
    const modal = page.getByRole('dialog').filter({ hasText: /Edit Anki Card/i });
    await modal.waitFor({ state: 'visible', timeout: 10000 });
    await modal.locator('textarea').first().fill(`${syncFront}_V2`);
    const updWait = waitForTrpcResponse(page, 'anki.updateCard', 15000);
    await modal.getByRole('button', { name: 'Save Changes' }).click();
    await updWait;
    await modal.waitFor({ state: 'hidden', timeout: 10000 });

    await deleteDisposableCardInRow(page, page.locator('table tbody tr', { hasText: `${syncFront}_V2` }).first());
    await page.getByText(/Total cards:\s*3,873/i).first().waitFor({ state: 'visible', timeout: 15000 });
    assertZeroErrors(state, 'T3 Hub sync');
    return 'Total cards 3,873 -> 3,874 -> 3,873 synced cleanly';
  });

  await runCheck('T3', 'Study -> Flip -> Grade -> Undo -> Back -> Immediate Re-enter (R3)', async () => {
    let studyDeck = null;
    let initialSummary = null;
    for (const d of DECKS) {
      await page.goto(`${BASE_URL}/${d.id}`, { waitUntil: 'domcontentloaded' });
      const s = await readDeckHubSummary(page, d);
      if (s.totalDue > 0) {
        studyDeck = d;
        initialSummary = s;
        break;
      }
    }
    assert(studyDeck && initialSummary, 'Expected at least 1 deck with due cards for T3 Study flow');

    // Enter Study
    await page.getByRole('button', { name: 'Study Now' }).click();
    await page.waitForURL(new RegExp(`/${studyDeck.id}/anki`), { timeout: 15000 });
    const ready1 = await waitForStudyReady(page, 'T3 First Enter');
    assert(ready1.mode === 'card', 'Expected active card on Study entry');

    // Flip -> Grade -> Await submitReview
    await page.getByRole('button', { name: /Show Answer/i }).click();
    const submitWait = waitForTrpcResponse(page, 'anki.submitReview', 15000);
    await page.getByRole('button', { name: /Good/i }).click();
    await submitWait;

    // Undo -> Await undoReview
    const undoBtn = page.getByRole('button', { name: 'Undo last review' });
    await undoBtn.waitFor({ state: 'visible', timeout: 10000 });
    const undoWait = waitForTrpcResponse(page, 'anki.undoReview', 15000);
    await undoBtn.click();
    await undoWait;

    // Back -> Immediate Re-enter
    await page.getByRole('button', { name: /Back to Deck|Deck/i }).first().click();
    await page.waitForURL(new RegExp(`/${studyDeck.id}$`), { timeout: 15000 });
    const studyNowBtn = page.getByRole('button', { name: 'Study Now' });
    await studyNowBtn.waitFor({ state: 'visible', timeout: 15000 });
    await studyNowBtn.click();
    await page.waitForURL(new RegExp(`/${studyDeck.id}/anki`), { timeout: 15000 });

    const ready2 = await waitForStudyReady(page, 'T3 Immediate Re-enter');
    assert(ready2.mode === 'card', 'Expected card surface on immediate re-enter after Undo');
    assert(
      ready2.counts.newCount === initialSummary.newCount &&
        ready2.counts.learnCount === initialSummary.learnCount &&
        ready2.counts.reviewCount === initialSummary.reviewCount,
      `Counts mismatch after Undo + Re-enter: expected (${initialSummary.newCount}/${initialSummary.learnCount}/${initialSummary.reviewCount}), got (${ready2.counts.newCount}/${ready2.counts.learnCount}/${ready2.counts.reviewCount})`,
    );

    assertZeroErrors(state, 'T3 Study/Undo/Back/Re-enter');
    return `Verified on ${studyDeck.shortName}: counts (${initialSummary.newCount}/${initialSummary.learnCount}/${initialSummary.reviewCount}) preserved`;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Tier 4: Real-World Full-Deck Application Scenarios (8 Decks + Non-Anki Smoke)
// ─────────────────────────────────────────────────────────────────────────────
async function runTier4(page, state) {
  console.log('\n--- TIER 4: Full 8-Deck Study Navigation & Non-Anki Smoke ---');

  for (const deck of DECKS) {
    await runCheck('T4', `Deck "${deck.shortName}" (${deck.id}) Hub -> Study -> Flip -> Back -> Re-enter`, async () => {
      await page.goto(`${BASE_URL}/${deck.id}`, { waitUntil: 'domcontentloaded' });
      const summary = await readDeckHubSummary(page, deck);

      // 1st Study entry
      await page.getByRole('button', { name: 'Study Now' }).click();
      await page.waitForURL(new RegExp(`/${deck.id}/anki`), { timeout: 15000 });
      const first = await waitForStudyReady(page, `T4 ${deck.shortName} #1`);
      if (summary.totalDue > 0) {
        assert(first.mode === 'card', `${deck.shortName}: Hub reported ${summary.totalDue} due cards, but Study showed Congratulations`);
      }

      if (first.mode === 'card') {
        await page.getByRole('button', { name: /Show Answer/i }).click();
        await page.getByRole('button', { name: /Good/i }).waitFor({ state: 'visible', timeout: 10000 });
      }

      // Back -> Immediate Re-enter
      await page.getByRole('button', { name: /Back to Deck|Deck/i }).first().click();
      await page.waitForURL(new RegExp(`/${deck.id}$`), { timeout: 15000 });
      const studyBtn = page.getByRole('button', { name: 'Study Now' });
      await studyBtn.waitFor({ state: 'visible', timeout: 15000 });
      await studyBtn.click();
      await page.waitForURL(new RegExp(`/${deck.id}/anki`), { timeout: 15000 });

      const second = await waitForStudyReady(page, `T4 ${deck.shortName} #2`);
      assert(second.mode === first.mode, `${deck.shortName}: State drifted between 1st (${first.mode}) and 2nd (${second.mode}) entry`);

      assertZeroErrors(state, `T4 ${deck.shortName}`);
      return `mode=${first.mode}, counts=(${first.counts.newCount}/${first.counts.learnCount}/${first.counts.reviewCount})`;
    });
  }

  await runCheck('T4', 'Non-Anki Test Mode Smoke (Quizlet Imported Set): 3 questions, < 1500ms grading (no 2-4s freeze)', async () => {
    await page.goto(`${BASE_URL}/${QUIZLET_SET_ID}/test?count=3&types=3&answerMode=Word&starred=false`, {
      waitUntil: 'domcontentloaded',
    });
    for (let i = 0; i < 3; i++) {
      const card = page.locator(`#test-card-${i}`);
      await card.waitFor({ state: 'visible', timeout: 20000 });
      await card.getByRole('button').first().click();
    }

    const submitBtn = page.getByRole('button', { name: 'Check answers' });
    await submitBtn.waitFor({ state: 'visible', timeout: 10000 });

    const t0 = Date.now();
    await submitBtn.click();
    const confirmModal = page.getByRole('heading', { name: /Some questions are unanswered/i });
    if (await confirmModal.isVisible().catch(() => false)) {
      await page.getByRole('button', { name: 'Submit anyway' }).click();
    }

    await page.getByRole('heading', { name: /Your results/i }).waitFor({ state: 'visible', timeout: 15000 });
    const elapsed = Date.now() - t0;
    assert(elapsed < 1500, `Test grading latency regression: took ${elapsed}ms (expected < 1500ms)`);
    assertZeroErrors(state, 'T4 Test smoke');
    return `3 questions graded in ${elapsed}ms (< 1500ms)`;
  });

  await runCheck('T4', 'Non-Anki Learn Mode Smoke (Quizlet Imported Set): renders Round cleanly without mutation', async () => {
    await page.goto(`${BASE_URL}/${QUIZLET_SET_ID}/learn`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: /Round \d+|Review/i }).first().waitFor({ state: 'visible', timeout: 20000 });
    await page.locator(`a[href="/${QUIZLET_SET_ID}"]`).first().click();
    await page.waitForURL(new RegExp(`/${QUIZLET_SET_ID}`), { timeout: 15000 });
    assertZeroErrors(state, 'T4 Learn smoke');
    return 'Learn rendered Round heading & navigated back cleanly';
  });

  await runCheck('T4', 'Non-Anki Flashcards Mode Smoke (Quizlet Imported Set): Space flip & ArrowRight advance', async () => {
    await page.goto(`${BASE_URL}/${QUIZLET_SET_ID}/flashcards`, { waitUntil: 'domcontentloaded' });
    await page.getByText(/1\s*\/\s*96/).first().waitFor({ state: 'visible', timeout: 20000 });
    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    await page.keyboard.press('ArrowRight');
    await page.getByText(/2\s*\/\s*96/).first().waitFor({ state: 'visible', timeout: 10000 });
    assertZeroErrors(state, 'T4 Flashcards smoke');
    return 'Flashcards 1/96 -> Space flip -> ArrowRight -> 2/96';
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Entrypoint
// ─────────────────────────────────────────────────────────────────────────────
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      'Usage: node scripts/e2e-anki-verify.mjs [--launch-check] [--tier=1|2|3|4|all] [--headed]',
    );
    process.exit(0);
  }

  if (opts.launchCheck) {
    const { browser, executablePath, resolvedFrom } = await launchChromiumBrowser(opts.headed);
    try {
      const page = await browser.newPage();
      await page.goto('data:text/html,ok', { waitUntil: 'domcontentloaded' });
      const text = await page.evaluate(() => document.body.textContent?.trim());
      if (text !== 'ok') {
        throw new Error(`Launch check expected page text "ok", got "${text}"`);
      }
      console.log(`Playwright resolved from: ${resolvedFrom}`);
      console.log(`Chromium executable:      ${executablePath}`);
      console.log(`Chromium version:         ${browser.version()}`);
      console.log('Launch check:             PASS');
    } finally {
      await browser.close();
    }
    process.exit(0);
  }

  const runTag = `E2E_DISPOSABLE_${Date.now()}`;
  console.log('='.repeat(78));
  console.log(`E2E Anki Verification Suite | Base URL: ${BASE_URL} | Tiers: ${[...opts.tiers].join(',')}`);
  console.log(`Disposable Tag: ${runTag}`);
  console.log('='.repeat(78));

  const { browser, executablePath, resolvedFrom } = await launchChromiumBrowser(opts.headed);
  console.log(`Playwright: ${resolvedFrom}`);
  console.log(`Chromium:   ${browser.version()} (${executablePath})`);

  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(60000);

  const state = {
    consoleErrors: [],
    pageErrors: [],
    trpcServerErrors: [],
    trpcRequests: [],
    createdCards: new Map(),
    pendingUndos: new Map(),
  };
  attachPageMonitor(page, state);

  let runError = null;
  try {
    // Authenticate upfront if Tier 1 is skipped
    if (!opts.tiers.has('1')) {
      await authenticateDevLogin(page);
    }

    if (opts.tiers.has('1')) await runTier1(page, state, runTag);
    if (opts.tiers.has('2')) await runTier2(page, state, runTag);
    if (opts.tiers.has('3')) await runTier3(page, state, runTag);
    if (opts.tiers.has('4')) await runTier4(page, state);

    assertZeroErrors(state, 'Final Guard');
  } catch (err) {
    runError = err;
  } finally {
    let cleanupError = null;
    try {
      await runSafetyCleanup(context.request, state, runTag);
    } catch (cErr) {
      cleanupError = cErr;
    }
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    printSummary();
    if (runError || cleanupError) {
      if (runError) console.error('\nRun Error:', runError);
      if (cleanupError) console.error('\nCleanup Error:', cleanupError);
      process.exit(1);
    }
  }

  console.log('\nALL SELECTED E2E TIERS PASSED WITH ZERO ERRORS AND CLEAN DB.\n');
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal E2E runner error:', err);
  process.exit(1);
});
