#!/usr/bin/env node
/**
 * RackOps Milestone 4 (M4) — Black-Box Headless Chromium E2E Acceptance Suite
 *
 * Usage:
 *   node scripts/e2e_network_topology.mjs
 *
 * Safety & Isolation:
 *   - Never touches ~/.rackops or ~/.rackops-test.
 *   - Launches ./rackops in a fresh isolated os.tmpdir() RACKOPS_DATA_DIR on an ephemeral localhost port.
 *   - Launches headless /usr/bin/chromium via CDP using Node 26 built-in WebSocket & fetch.
 *   - Cleans up child processes and temporary directories in finally / signal handlers.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const BINARY_PATH = path.join(REPO_ROOT, 'rackops');
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || '/usr/bin/chromium';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function logStep(msg) {
  console.log(`[E2E] ${msg}`);
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHttpReady(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}: ${lastErr?.message || 'unknown error'}`);
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onErr = (ev) => {
        cleanup();
        reject(new Error(`WebSocket connect failed (${this.wsUrl}): ${ev?.message || 'error'}`));
      };
      const cleanup = () => {
        this.ws.removeEventListener('open', onOpen);
        this.ws.removeEventListener('error', onErr);
      };
      this.ws.addEventListener('open', onOpen);
      this.ws.addEventListener('error', onErr);
    });

    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method} error: ${msg.error.message} (${msg.error.code})`));
          } else {
            entry.resolve(msg.result || {});
          }
        }
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const fn of handlers) {
            try {
              fn(msg.params || {});
            } catch (err) {
              console.error(`[CDP listener error ${msg.method}]`, err);
            }
          }
        }
      }
    });

    this.ws.addEventListener('close', () => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(`CDP connection closed while awaiting ${entry.method}`));
      }
      this.pending.clear();
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP WebSocket not open for ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(() => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Runtime.evaluate exception';
      throw new Error(`Browser evaluate failed: ${desc}`);
    }
    return res.result ? res.result.value : undefined;
  }

  async evalValue(fnOrExpr) {
    const code = typeof fnOrExpr === 'function' ? `(${fnOrExpr.toString()})()` : fnOrExpr;
    const res = await this.send('Runtime.evaluate', {
      expression: code,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Runtime.evaluate exception';
      throw new Error(`Browser evalValue failed: ${desc}`);
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function waitFor(fn, description, timeoutMs = 10000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      lastVal = await fn();
      if (lastVal) return lastVal;
      lastErr = null;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for ${description} after ${timeoutMs}ms` +
      (lastErr ? ` (last error: ${lastErr.message})` : ` (last value: ${JSON.stringify(lastVal)})`),
  );
}

async function clickAt(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
  });
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    clickCount: 1,
  });
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    clickCount: 1,
  });
}

async function getElementCenter(cdp, selector) {
  return cdp.evalValue(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
  })()`);
}

async function clickSelector(cdp, selector, desc = selector) {
  const pos = await waitFor(() => getElementCenter(cdp, selector), `visible element ${desc}`);
  await clickAt(cdp, pos.x, pos.y);
}

async function typeIntoInput(cdp, selector, text) {
  const pos = await waitFor(() => getElementCenter(cdp, selector), `input ${selector}`);
  await clickAt(cdp, pos.x, pos.y);
  await cdp.evalValue(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.focus();
    if (typeof el.select === 'function') el.select();
    return true;
  })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  if (text.length > 0) {
    await cdp.send('Input.insertText', { text });
  }
  const actual = await cdp.evalValue(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    return el ? el.value : null;
  })()`);
  assert.equal(actual, text, `Input ${selector} value mismatch`);
}

async function clearInput(cdp, selector) {
  await cdp.evalValue(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return;
    el.focus();
    const wrapper = el.closest('[data-slot="input-wrapper"]') || el.parentElement?.parentElement;
    const clearBtn = wrapper?.querySelector('[data-slot="clear-button"], button[aria-label*="clear" i]');
    if (clearBtn) {
      clearBtn.click();
      return;
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(
    () =>
      cdp.evalValue(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        return el && el.value === '';
      })()`),
    `clear input ${selector}`,
  );
}

async function selectHeroOption(cdp, testId, matcher) {
  const triggerPos = await waitFor(
    () =>
      cdp.evalValue(`(() => {
        const el = document.querySelector('[data-testid="${testId}"]');
        if (!el) return null;
        const trigger = el.tagName === 'BUTTON'
          ? el
          : (el.closest('[data-slot="base"]')?.querySelector('button[data-slot="trigger"]') || el.querySelector('button') || el);
        trigger.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const r = trigger.getBoundingClientRect();
        if (!r || r.width <= 0 || r.height <= 0) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`),
    `select trigger ${testId}`,
  );
  await clickAt(cdp, triggerPos.x, triggerPos.y);

  const optionPos = await waitFor(
    () =>
      cdp.evalValue(`(() => {
        const options = Array.from(document.querySelectorAll('[role="listbox"] [role="option"]'));
        if (options.length === 0) return null;
        const matcher = ${JSON.stringify(matcher)};
        let target = null;
        if (matcher.byKey !== undefined) {
          target = options.find((o) => o.getAttribute('data-key') === matcher.byKey);
        }
        if (!target && matcher.includes) {
          target = options.find((o) => (o.textContent || '').includes(matcher.includes));
        }
        if (!target && matcher.firstNonAll) {
          target = options.find((o) => {
            const k = o.getAttribute('data-key') || '';
            const t = (o.textContent || '').trim();
            return k !== 'all' && !t.startsWith('全部');
          });
        }
        if (!target) return null;
        target.scrollIntoView({ block: 'nearest' });
        const r = target.getBoundingClientRect();
        if (!r || r.width <= 0 || r.height <= 0) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (target.textContent || '').trim(), key: target.getAttribute('data-key') || '' };
      })()`),
    `select option for ${testId} (${JSON.stringify(matcher)})`,
  );
  await clickAt(cdp, optionPos.x, optionPos.y);
  await waitFor(
    () => cdp.evalValue(`document.querySelectorAll('[role="listbox"] [role="option"]').length === 0`),
    `listbox close for ${testId}`,
    3000,
  ).catch(() => {});
  return optionPos;
}

async function assertZeroOverlapAndZeroTruncation(cdp, modeLabel) {
  const report = await cdp.evalValue(`(() => {
    const svg = document.querySelector('[data-testid="topo-svg"]');
    if (!svg) return { error: 'Missing topo-svg' };
    const nodes = Array.from(svg.querySelectorAll('[data-node-key]'));
    const links = Array.from(svg.querySelectorAll('[data-link-id]'));

    const cardBoxes = [];
    const textIssues = [];

    for (const g of nodes) {
      const key = g.getAttribute('data-node-key') || '';
      const cardRect = g.querySelector('rect[rx="10"]');
      if (!cardRect) {
        textIssues.push({ key, issue: 'Missing card rect[rx="10"]' });
        continue;
      }
      const x = parseFloat(cardRect.getAttribute('x') || '0');
      const y = parseFloat(cardRect.getAttribute('y') || '0');
      const width = parseFloat(cardRect.getAttribute('width') || '0');
      const height = parseFloat(cardRect.getAttribute('height') || '0');
      cardBoxes.push({ key, x, y, width, height });

      const texts = Array.from(g.querySelectorAll('text'));
      if (texts.length === 0) {
        textIssues.push({ key, issue: 'No text elements inside node' });
      }
      for (const t of texts) {
        const content = (t.textContent || '').trim();
        if (!content) {
          textIssues.push({ key, issue: 'Empty <text> element' });
          continue;
        }
        if (content.includes('...') || content.includes('…')) {
          textIssues.push({ key, issue: 'Truncated text with ellipsis: ' + content });
        }
        const bbox = t.getBBox();
        if (!Number.isFinite(bbox.width) || !Number.isFinite(bbox.x)) {
          textIssues.push({ key, issue: 'Non-finite text bbox for: ' + content });
          continue;
        }
        if (bbox.width > width) {
          textIssues.push({ key, issue: 'Text wider than card (' + bbox.width.toFixed(1) + ' > ' + width + '): ' + content });
        }
        if (bbox.x < x - 1 || bbox.x + bbox.width > x + width + 1.5) {
          textIssues.push({
            key,
            issue: 'Text overflows card horizontal bounds [' + x + ', ' + (x + width) + ']: bbox=[' + bbox.x.toFixed(1) + ', ' + (bbox.x + bbox.width).toFixed(1) + '] text=' + content,
          });
        }
      }
    }

    const overlaps = [];
    for (let i = 0; i < cardBoxes.length; i++) {
      for (let j = i + 1; j < cardBoxes.length; j++) {
        const a = cardBoxes[i];
        const b = cardBoxes[j];
        const ix = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const iy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        if (ix > 0.5 && iy > 0.5) {
          overlaps.push({ a: a.key, b: b.key, ix, iy });
        }
      }
    }

    const zones = Array.from(svg.querySelectorAll('#topo-zones [data-zone-id]'));
    const zoneBoxes = [];
    for (const zg of zones) {
      const zid = zg.getAttribute('data-zone-id') || '';
      const zb = zg.getBBox();
      zoneBoxes.push({ id: zid, x: zb.x, y: zb.y, width: zb.width, height: zb.height });
    }
    const zoneOverlaps = [];
    for (let i = 0; i < zoneBoxes.length; i++) {
      for (let j = i + 1; j < zoneBoxes.length; j++) {
        const a = zoneBoxes[i];
        const b = zoneBoxes[j];
        const ix = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const iy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        if (ix > 0.5 && iy > 0.5) {
          zoneOverlaps.push({ a: a.id, b: b.id, ix, iy });
        }
      }
    }

    const nanPaths = [];
    for (const p of Array.from(svg.querySelectorAll('path'))) {
      const d = p.getAttribute('d') || '';
      if (!d || d.includes('NaN') || d.includes('Infinity')) {
        nanPaths.push(d);
      }
    }

    return {
      nodeCount: nodes.length,
      linkCount: links.length,
      zoneCount: zones.length,
      overlaps,
      zoneOverlaps,
      textIssues,
      nanPaths,
    };
  })()`);

  assert.ok(!report.error, `${modeLabel}: ${report.error}`);
  assert.ok(report.nodeCount > 0, `${modeLabel}: expected > 0 nodes, got ${report.nodeCount}`);
  assert.ok(report.linkCount > 0, `${modeLabel}: expected > 0 links, got ${report.linkCount}`);
  assert.ok(report.zoneCount > 0, `${modeLabel}: expected > 0 zones, got ${report.zoneCount}`);
  assert.deepEqual(report.overlaps, [], `${modeLabel}: detected node overlaps`);
  assert.deepEqual(report.zoneOverlaps, [], `${modeLabel}: detected zone container overlaps`);
  assert.deepEqual(report.textIssues, [], `${modeLabel}: detected text truncation/overflow issues`);
  assert.deepEqual(report.nanPaths, [], `${modeLabel}: detected invalid SVG path d attribute`);
  return report;
}

async function main() {
  assert.ok(fs.existsSync(BINARY_PATH), `Binary not found at ${BINARY_PATH}. Run "make build" first.`);
  assert.ok(fs.existsSync(CHROMIUM_PATH), `Chromium not found at ${CHROMIUM_PATH}.`);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rackops-e2e-data-'));
  const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rackops-e2e-dl-'));
  const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rackops-e2e-chrome-'));

  let rackopsProc = null;
  let chromeProc = null;
  let browserCdp = null;
  let pageCdp = null;

  const cleanup = async () => {
    try { pageCdp?.close(); } catch {}
    try { browserCdp?.close(); } catch {}
    for (const proc of [chromeProc, rackopsProc]) {
      if (proc && !proc.killed) {
        try { proc.kill('SIGTERM'); } catch {}
      }
    }
    await sleep(300);
    for (const proc of [chromeProc, rackopsProc]) {
      if (proc && proc.exitCode === null) {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }
    for (const dir of [dataDir, downloadDir, chromeProfileDir]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  };

  const onSignal = async (sig) => {
    console.error(`\n[E2E] Received ${sig}, cleaning up...`);
    await cleanup();
    process.exit(1);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    logStep(`Starting isolated ./rackops on ${baseUrl} (RACKOPS_DATA_DIR=${dataDir})`);

    rackopsProc = spawn(BINARY_PATH, [], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        RACKOPS_PORT: String(port),
        RACKOPS_DATA_DIR: dataDir,
        RACKOPS_COLLECT: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let rackopsLogs = '';
    rackopsProc.stdout.on('data', (d) => { rackopsLogs += d.toString(); });
    rackopsProc.stderr.on('data', (d) => { rackopsLogs += d.toString(); });
    rackopsProc.on('exit', (code) => {
      if (code !== null && code !== 0) {
        console.error(`[rackops exited unexpectedly with ${code}]\n${rackopsLogs}`);
      }
    });

    await waitForHttpReady(`${baseUrl}/`, 15000);
    logStep('RackOps server is ready');

    // Start headless Chromium with ephemeral debugging port
    logStep(`Launching headless Chromium (${CHROMIUM_PATH})`);
    chromeProc = spawn(
      CHROMIUM_PATH,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-extensions',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-debugging-port=0',
        `--user-data-dir=${chromeProfileDir}`,
        '--window-size=1280,800',
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let chromeStderr = '';
    const browserWsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for Chromium DevTools WS URL. stderr:\n${chromeStderr}`));
      }, 15000);

      const check = (chunk) => {
        chromeStderr += chunk.toString();
        const m = chromeStderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      chromeProc.stderr.on('data', check);
      chromeProc.stdout.on('data', check);
      chromeProc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chromium exited prematurely with code ${code}. stderr:\n${chromeStderr}`));
      });
    });

    const debugPort = Number(new URL(browserWsUrl).port);
    logStep(`Chromium DevTools listening on port ${debugPort}`);

    browserCdp = new CDPClient(browserWsUrl);
    await browserCdp.connect();
    await browserCdp.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: downloadDir,
      eventsEnabled: true,
    });

    const completedDownloads = [];
    browserCdp.on('Browser.downloadProgress', (ev) => {
      if (ev.state === 'completed') {
        completedDownloads.push(ev);
      }
    });

    const targets = await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      return page || null;
    }, 'Chromium page target');

    pageCdp = new CDPClient(targets.webSocketDebuggerUrl);
    await pageCdp.connect();

    await pageCdp.send('Page.enable');
    await pageCdp.send('Runtime.enable');
    await pageCdp.send('Log.enable');
    await pageCdp.send('DOM.enable');
    await pageCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // Inject pageerror & unhandledrejection trap on every document load
    await pageCdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__e2eErrors = [];
        window.addEventListener('error', (e) => {
          window.__e2eErrors.push('pageerror: ' + (e.message || String(e.error || e)));
        });
        window.addEventListener('unhandledrejection', (e) => {
          window.__e2eErrors.push('unhandledrejection: ' + (e.reason?.message || String(e.reason)));
        });
      `,
    });

    const runtimeErrors = [];
    pageCdp.on('Runtime.exceptionThrown', (params) => {
      const msg =
        params.exceptionDetails?.exception?.description ||
        params.exceptionDetails?.text ||
        JSON.stringify(params.exceptionDetails);
      runtimeErrors.push(`Runtime.exceptionThrown: ${msg}`);
    });
    pageCdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        runtimeErrors.push(`console.error: ${text}`);
      }
    });
    pageCdp.on('Log.entryAdded', (params) => {
      const entry = params.entry;
      if (entry && entry.level === 'error') {
        runtimeErrors.push(`Log.entryAdded[${entry.source}]: ${entry.text}`);
      }
    });

    // 1. Navigate & Login as admin / admin123
    logStep('Navigating to RackOps and logging in as admin / admin123');
    await pageCdp.send('Page.navigate', { url: `${baseUrl}/` });
    await waitFor(
      () => pageCdp.evalValue(`Boolean(document.querySelector('input[placeholder="admin"]'))`),
      'login form',
    );
    await typeIntoInput(pageCdp, 'input[placeholder="admin"]', 'admin');
    await typeIntoInput(pageCdp, 'input[type="password"]', 'admin123');
    await clickSelector(pageCdp, 'button[type="submit"]', 'login submit');

    await waitFor(
      () => pageCdp.evalValue(`Boolean(document.querySelector('[data-testid="nav-tab-nettopo"]'))`),
      'main navbar after login',
    );

    // 2. Verify 1280px top navbar shows all 8 tabs without horizontal clipping/overlap
    logStep('Verifying 1280px top navbar layout (all 8 tabs visible, no clipping/overlap)');
    const navCheck = await pageCdp.evalValue(`(() => {
      const ids = [
        'nav-tab-topology',
        'nav-tab-nettopo',
        'nav-tab-cabling',
        'nav-tab-devices',
        'nav-tab-alerts',
        'nav-tab-audit',
        'nav-tab-users',
        'nav-tab-tags',
      ];
      const rects = [];
      const missing = [];
      for (const id of ids) {
        const el = document.querySelector('[data-testid="' + id + '"]');
        if (!el) {
          missing.push(id);
          continue;
        }
        const r = el.getBoundingClientRect();
        rects.push({ id, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
      }
      const navContent = document.querySelector('[data-testid="nav-tab-nettopo"]')?.closest('ul');
      const navOverflow = navContent ? (navContent.scrollWidth > navContent.clientWidth + 1) : false;
      const docOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;

      const overlaps = [];
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i], b = rects[j];
          const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ix > 0.5 && iy > 0.5) overlaps.push([a.id, b.id]);
        }
      }
      const clipped = rects.filter((r) => r.width <= 0 || r.height <= 0 || r.left < 0 || r.right > window.innerWidth + 0.5 || r.height > 44);
      const tops = rects.map((r) => r.top);
      const multiLine = tops.length > 0 && (Math.max(...tops) - Math.min(...tops) > 6);
      return {
        innerWidth: window.innerWidth,
        missing,
        navOverflow,
        docOverflow,
        overlaps,
        clipped,
        multiLine,
        count: rects.length,
      };
    })()`);
    assert.equal(navCheck.innerWidth, 1280, 'Viewport width should be 1280');
    assert.deepEqual(navCheck.missing, [], 'All 8 navbar tabs must be rendered for admin');
    assert.equal(navCheck.navOverflow, false, 'NavbarContent must not horizontally overflow');
    assert.equal(navCheck.docOverflow, false, 'Document must not horizontally overflow at 1280px');
    assert.deepEqual(navCheck.overlaps, [], 'Navbar tabs must not overlap');
    assert.deepEqual(navCheck.clipped, [], 'Navbar tabs must not be clipped off-screen');
    assert.equal(navCheck.multiLine, false, 'Navbar tabs must stay on a single line');

    // 3. Navigate to Network Topology page
    logStep('Opening 网络拓扑 tab');
    await clickSelector(pageCdp, '[data-testid="nav-tab-nettopo"]');
    await waitFor(
      () =>
        pageCdp.evalValue(`(() => {
          const page = document.querySelector('[data-testid="network-topology-page"]');
          const nodes = document.querySelectorAll('[data-testid="topo-svg"] [data-node-key]').length;
          const links = document.querySelectorAll('[data-testid="topo-svg"] [data-link-id]').length;
          return Boolean(page && nodes > 0 && links > 0);
        })()`),
      'NetworkTopologyPage initial graph render',
    );
    await sleep(250);

    // 4. Verify zero overlap & zero text truncation in default tier mode
    logStep('Checking zero node overlap and zero text truncation in tier mode');
    const baseline = await assertZeroOverlapAndZeroTruncation(pageCdp, 'tier-mode');
    logStep(`Baseline tier graph rendered: ${baseline.nodeCount} nodes, ${baseline.linkCount} links`);

    // 5. Test Theme Switching (dark <-> light)
    logStep('Testing theme switching (dark -> light -> dark)');
    const readThemeVisuals = () =>
      pageCdp.evalValue(`(() => {
        const theme = document.documentElement.getAttribute('data-theme');
        const svg = document.querySelector('[data-testid="topo-svg"]');
        const bgRect = svg?.querySelector('rect[width="100%"]');
        const gradStops = Array.from(svg?.querySelectorAll('#topo-canvas-card-grad stop') || []).map((s) => s.getAttribute('stop-color'));
        const firstText = svg?.querySelector('[data-node-key] text');
        const bodyStyle = getComputedStyle(document.body);
        return {
          theme,
          canvasFill: bgRect?.getAttribute('fill') || '',
          gradStops,
          nodeTextFill: firstText?.style?.fill || firstText?.getAttribute('fill') || '',
          bodyBg: bodyStyle.backgroundColor,
          bodyColor: bodyStyle.color,
        };
      })()`);

    const darkVisuals = await readThemeVisuals();
    assert.equal(darkVisuals.theme, 'dark', 'Initial theme should be dark');
    assert.equal(darkVisuals.canvasFill.toLowerCase(), '#060911', 'Dark canvas fill mismatch');

    await clickSelector(pageCdp, 'button[title*="主题"]', 'theme toggle button');
    await waitFor(
      () => pageCdp.evalValue(`document.documentElement.getAttribute('data-theme') === 'light'`),
      'light theme active',
    );
    const lightVisuals = await readThemeVisuals();
    assert.equal(lightVisuals.canvasFill.toLowerCase(), '#eef3fa', 'Light canvas fill mismatch');
    assert.notDeepEqual(lightVisuals.gradStops, darkVisuals.gradStops, 'Card gradient stops must update on theme switch');
    assert.notEqual(lightVisuals.nodeTextFill, darkVisuals.nodeTextFill, 'Node text color must update on theme switch');
    assert.notEqual(lightVisuals.bodyBg, darkVisuals.bodyBg, 'Page body background must update on theme switch');
    assert.notEqual(lightVisuals.bodyColor, darkVisuals.bodyColor, 'Page body text color must update on theme switch');

    // Switch back to dark
    await clickSelector(pageCdp, 'button[title*="主题"]', 'theme toggle button back to dark');
    await waitFor(
      () => pageCdp.evalValue(`document.documentElement.getAttribute('data-theme') === 'dark'`),
      'dark theme restored',
    );
    const restoredDark = await readThemeVisuals();
    assert.equal(restoredDark.canvasFill.toLowerCase(), '#060911', 'Dark canvas fill should restore');

    // 6. Test Zoom / Pan / Fit-to-View
    logStep('Testing zoom buttons, wheel zoom, drag pan, and Fit-to-View');
    const getViewportState = () =>
      pageCdp.evalValue(`(() => {
        const pct = document.querySelector('[data-testid="topo-zoom-percent"]')?.textContent?.trim() || '';
        const vp = document.querySelector('[data-testid="topo-viewport"]')?.getAttribute('transform') || '';
        const m = vp.match(/translate\\(([-\\d.]+),\\s*([-\\d.]+)\\)\\s*scale\\(([-\\d.]+)\\)/);
        return {
          pctText: pct,
          pctNum: parseInt(pct, 10),
          transform: vp,
          tx: m ? parseFloat(m[1]) : NaN,
          ty: m ? parseFloat(m[2]) : NaN,
          scale: m ? parseFloat(m[3]) : NaN,
        };
      })()`);

    const vpInit = await getViewportState();
    assert.ok(Number.isFinite(vpInit.scale) && vpInit.scale > 0, 'Initial scale must be finite > 0');

    await clickSelector(pageCdp, '[data-testid="topo-zoom-in"]');
    await clickSelector(pageCdp, '[data-testid="topo-zoom-in"]');
    const vpZoomedIn = await getViewportState();
    assert.ok(vpZoomedIn.scale > vpInit.scale, `Zoom-in should increase scale (${vpZoomedIn.scale} > ${vpInit.scale})`);
    assert.ok(vpZoomedIn.pctNum > vpInit.pctNum, 'Zoom percentage text should increase');

    await clickSelector(pageCdp, '[data-testid="topo-zoom-out"]');
    const vpZoomedOut = await getViewportState();
    assert.ok(vpZoomedOut.scale < vpZoomedIn.scale, 'Zoom-out should decrease scale');

    // Mouse wheel zoom at SVG center
    const svgBox = await getElementCenter(pageCdp, '[data-testid="topo-svg"]');
    await pageCdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: svgBox.x,
      y: svgBox.y,
      deltaX: 0,
      deltaY: -180,
    });
    await sleep(100);
    const vpWheel = await getViewportState();
    assert.ok(vpWheel.scale > vpZoomedOut.scale, 'Mouse wheel up should zoom in');

    // Drag pan on background SVG (near top-left empty area inside SVG rect)
    const panStart = { x: svgBox.rect.left + 24, y: svgBox.rect.top + 24 };
    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panStart.x, y: panStart.y, button: 'none' });
    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: panStart.x, y: panStart.y, button: 'left', clickCount: 1 });
    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panStart.x + 90, y: panStart.y + 65, button: 'left' });
    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: panStart.x + 90, y: panStart.y + 65, button: 'left', clickCount: 1 });
    await sleep(100);
    const vpPanned = await getViewportState();
    assert.ok(Math.abs(vpPanned.tx - vpWheel.tx) > 40, 'Pan drag must update translate X');
    assert.ok(Math.abs(vpPanned.ty - vpWheel.ty) > 30, 'Pan drag must update translate Y');

    // Fit-to-View restore
    await clickSelector(pageCdp, '[data-testid="topo-fit-view"]');
    await sleep(100);
    const vpFitted = await getViewportState();
    assert.ok(Math.abs(vpFitted.scale - vpInit.scale) < 0.02, 'Fit-to-View should restore fitted scale');
    assert.ok(Math.abs(vpFitted.tx - vpInit.tx) < 2, 'Fit-to-View should restore fitted translate X');

    // 7. Test Node & Link Inspector
    logStep('Testing node and link inspector');
    const firstNodeInfo = await pageCdp.evalValue(`(() => {
      const g = document.querySelector('[data-testid="topo-svg"] [data-node-key]');
      if (!g) return null;
      const rect = g.querySelector('rect[rx="10"]')?.getBoundingClientRect() || g.getBoundingClientRect();
      const texts = Array.from(g.querySelectorAll('text')).map((t) => t.textContent?.trim() || '');
      return {
        key: g.getAttribute('data-node-key'),
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        firstText: texts[0] || '',
      };
    })()`);
    assert.ok(firstNodeInfo, 'Expected a visible node to click');
    await clickAt(pageCdp, firstNodeInfo.x, firstNodeInfo.y);
    await waitFor(
      () => pageCdp.evalValue(`Boolean(document.querySelector('[data-testid="topo-inspector"] [data-testid="inspector-node-name"]'))`),
      'node inspector open',
    );
    const inspectorNodeName = await pageCdp.evalValue(
      `document.querySelector('[data-testid="inspector-node-name"]')?.textContent?.trim() || ''`,
    );
    assert.ok(inspectorNodeName.length > 0, 'Inspector node name must be non-empty');
    assert.ok(
      inspectorNodeName.includes(firstNodeInfo.firstText) || firstNodeInfo.firstText.includes(inspectorNodeName.slice(0, 6)),
      `Inspector node name "${inspectorNodeName}" should match clicked node "${firstNodeInfo.firstText}"`,
    );
    await clickSelector(pageCdp, '[data-testid="inspector-close"]');
    await waitFor(
      () => pageCdp.evalValue(`!document.querySelector('[data-testid="topo-inspector"]')`),
      'node inspector closed',
    );

    // Click a link at its exact SVG path midpoint
    const linkClickPt = await pageCdp.evalValue(`(() => {
      const links = Array.from(document.querySelectorAll('[data-testid="topo-svg"] [data-link-id]'));
      for (const g of links) {
        const path = g.querySelector('path');
        if (!path || typeof path.getTotalLength !== 'function') continue;
        const len = path.getTotalLength();
        if (!Number.isFinite(len) || len <= 0) continue;
        const pt = path.getPointAtLength(len * 0.5);
        const ctm = path.getScreenCTM();
        if (!ctm) continue;
        const screenPt = new DOMPoint(pt.x, pt.y).matrixTransform(ctm);
        if (screenPt.x > 0 && screenPt.x < window.innerWidth && screenPt.y > 0 && screenPt.y < window.innerHeight) {
          return { id: g.getAttribute('data-link-id'), x: screenPt.x, y: screenPt.y };
        }
      }
      return null;
    })()`);
    assert.ok(linkClickPt, 'Expected a clickable link midpoint in viewport');
    await clickAt(pageCdp, linkClickPt.x, linkClickPt.y);
    await waitFor(
      () => pageCdp.evalValue(`Boolean(document.querySelector('[data-testid="topo-inspector"]'))`),
      'link inspector open',
    );
    const linkInspectorInfo = await pageCdp.evalValue(`(() => {
      const el = document.querySelector('[data-testid="topo-inspector"]');
      const txt = el ? el.textContent : '';
      return {
        hasLinkId: txt.includes('链路 #' + ${JSON.stringify(linkClickPt.id)}),
        hasEndpointA: txt.includes('本端 (A)'),
        hasEndpointB: txt.includes('对端 (B)'),
        hasPlane: txt.includes('网络平面'),
        hasStatus: txt.includes('链路状态'),
      };
    })()`);
    assert.ok(linkInspectorInfo.hasLinkId && linkInspectorInfo.hasEndpointA && linkInspectorInfo.hasEndpointB, 'Link inspector must show link id and endpoints A/B');
    assert.ok(linkInspectorInfo.hasPlane && linkInspectorInfo.hasStatus, 'Link inspector must show network plane and status');
    await clickSelector(pageCdp, '[data-testid="inspector-close"]');
    await waitFor(
      () => pageCdp.evalValue(`!document.querySelector('[data-testid="topo-inspector"]')`),
      'link inspector closed',
    );

    // 8. Test Multi-Dimension Filters & Layout Modes
    logStep('Testing multi-dimension filters (device type, row/rack, subnet, plane) & reset');
    const getCounts = () =>
      pageCdp.evalValue(`({
        nodes: document.querySelectorAll('[data-testid="topo-svg"] [data-node-key]').length,
        links: document.querySelectorAll('[data-testid="topo-svg"] [data-link-id]').length,
        statsText: document.querySelector('[data-testid="topo-stats-chip"]')?.textContent?.trim() || '',
      })`);

    // Filter by device_type = switch
    await selectHeroOption(pageCdp, 'topo-filter-device-type', { byKey: 'switch' });
    await waitFor(async () => (await getCounts()).nodes < baseline.nodeCount, 'switch filter narrows nodes');
    const switchCounts = await getCounts();
    assert.ok(switchCounts.nodes > 0 && switchCounts.nodes < baseline.nodeCount, 'Switch filter should show subset of nodes');
    await clickSelector(pageCdp, '[data-testid="topo-reset-filters"]');
    await waitFor(async () => (await getCounts()).nodes === baseline.nodeCount, 'reset restores baseline node count');

    // Filter by row then rack
    await selectHeroOption(pageCdp, 'topo-filter-row', { firstNonAll: true });
    await waitFor(async () => (await getCounts()).nodes < baseline.nodeCount, 'row filter narrows nodes');
    const rowCounts = await getCounts();
    await selectHeroOption(pageCdp, 'topo-filter-rack', { firstNonAll: true });
    await waitFor(async () => (await getCounts()).nodes <= rowCounts.nodes, 'rack filter narrows nodes');
    await clickSelector(pageCdp, '[data-testid="topo-reset-filters"]');
    await waitFor(async () => (await getCounts()).nodes === baseline.nodeCount, 'reset restores after row/rack');

    // Filter by subnet
    await selectHeroOption(pageCdp, 'topo-filter-subnet', { firstNonAll: true });
    await waitFor(async () => (await getCounts()).nodes < baseline.nodeCount, 'subnet filter narrows nodes');
    await clickSelector(pageCdp, '[data-testid="topo-reset-filters"]');
    await waitFor(async () => (await getCounts()).nodes === baseline.nodeCount, 'reset restores after subnet');

    // Filter by network plane = storage
    await selectHeroOption(pageCdp, 'topo-filter-plane', { byKey: 'storage' });
    await waitFor(async () => (await getCounts()).links < baseline.linkCount, 'plane filter narrows links');
    const planeCounts = await getCounts();
    assert.ok(planeCounts.links > 0 && planeCounts.links < baseline.linkCount, 'Storage plane filter should show storage links');
    await clickSelector(pageCdp, '[data-testid="topo-reset-filters"]');
    await waitFor(async () => (await getCounts()).links === baseline.linkCount, 'reset restores after plane filter');

    // Search highlight & dropdown jump
    logStep('Testing search highlight & dropdown jump');
    await typeIntoInput(pageCdp, '[data-testid="topo-search-input"]', 'K8s-Master-01');
    await waitFor(
      () => pageCdp.evalValue(`Boolean(document.querySelector('[data-testid="topo-search-dropdown"] [data-testid^="topo-search-hit-"]'))`),
      'search dropdown hit',
    );
    const searchHighlightState = await pageCdp.evalValue(`(() => {
      const nodes = Array.from(document.querySelectorAll('[data-testid="topo-svg"] [data-node-key]'));
      const full = nodes.filter((n) => (n.getAttribute('opacity') || '1') === '1');
      const dimmed = nodes.filter((n) => parseFloat(n.getAttribute('opacity') || '1') < 0.5);
      return { fullCount: full.length, dimmedCount: dimmed.length };
    })()`);
    assert.ok(searchHighlightState.fullCount >= 1, 'Search must highlight at least 1 matching node');
    assert.ok(searchHighlightState.dimmedCount > 0, 'Search must dim non-matching nodes');

    const searchHitPos = await waitFor(
      () =>
        pageCdp.evalValue(`(() => {
          const hits = Array.from(document.querySelectorAll('[data-testid="topo-search-dropdown"] [data-testid^="topo-search-hit-"]'));
          const target = hits.find((el) => (el.textContent || '').includes('K8s-Master-01'));
          if (!target) return null;
          target.scrollIntoView({ block: 'nearest' });
          const r = target.getBoundingClientRect();
          if (!r || r.width <= 0 || r.height <= 0) return null;
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`),
      'search dropdown hit for K8s-Master-01',
    );
    await clickAt(pageCdp, searchHitPos.x, searchHitPos.y);
    await waitFor(
      () => pageCdp.evalValue(`(document.querySelector('[data-testid="inspector-node-name"]')?.textContent || '').includes('K8s-Master-01')`),
      'search hit opens K8s-Master-01 inspector',
    );
    await clickSelector(pageCdp, '[data-testid="inspector-close"]');
    await clearInput(pageCdp, '[data-testid="topo-search-input"]');

    // Toggle rack layout mode and back to tier mode
    logStep('Testing layout mode toggle: tier -> rack -> tier');
    await clickSelector(pageCdp, '[data-testid="topo-mode-rack"]');
    await waitFor(
      () => pageCdp.evalValue(`document.querySelectorAll('[data-testid="topo-svg"] [data-zone-id^="rack:"]').length > 0`),
      'rack layout zones',
    );
    await sleep(150);
    await assertZeroOverlapAndZeroTruncation(pageCdp, 'rack-mode');

    await clickSelector(pageCdp, '[data-testid="topo-mode-tier"]');
    await waitFor(
      () => pageCdp.evalValue(`document.querySelectorAll('[data-testid="topo-svg"] [data-zone-id^="tier:"]').length > 0`),
      'tier layout zones',
    );
    await clickSelector(pageCdp, '[data-testid="topo-fit-view"]');

    // 9. Test Path Finder
    logStep('Testing Path Finder (K8s-Master-01 -> 核心路由器 Core-GW)');
    await clickSelector(pageCdp, '[data-testid="topo-path-toggle"]');
    await waitFor(
      () => pageCdp.evalValue(`Boolean(document.querySelector('[data-testid="topo-path-panel"]'))`),
      'path finder panel',
    );
    await selectHeroOption(pageCdp, 'topo-path-source', { includes: 'K8s-Master-01' });
    await selectHeroOption(pageCdp, 'topo-path-target', { includes: 'Core-GW' });
    await waitFor(
      () =>
        pageCdp.evalValue(`Boolean(
          document.querySelector('[data-testid="topo-path-item-0"]') &&
          document.querySelector('[data-testid="topo-path-hops"]')
        )`),
      'path finder results and hops',
    );
    const pathState = await pageCdp.evalValue(`(() => {
      const hopsText = document.querySelector('[data-testid="topo-path-hops"]')?.textContent?.trim() || '';
      const itemText = document.querySelector('[data-testid="topo-path-item-0"]')?.textContent?.trim() || '';
      const highlightedNodes = Array.from(document.querySelectorAll('[data-testid="topo-svg"] [data-node-key]'))
        .filter((n) => (n.getAttribute('opacity') || '1') === '1').length;
      const dimmedNodes = Array.from(document.querySelectorAll('[data-testid="topo-svg"] [data-node-key]'))
        .filter((n) => parseFloat(n.getAttribute('opacity') || '1') < 0.5).length;
      return { hopsText, itemText, highlightedNodes, dimmedNodes };
    })()`);
    assert.ok(pathState.itemText.includes('跳'), `Expected hop count badge, got "${pathState.itemText}"`);
    assert.ok(pathState.hopsText.includes('K8s-Master-01') && pathState.hopsText.includes('Core-GW'), 'Path hops must include source and target');
    assert.ok(pathState.highlightedNodes >= 3, 'Multi-hop path should highlight >= 3 nodes');
    assert.ok(pathState.dimmedNodes > 0, 'Unrelated nodes should be dimmed during path highlight');
    logStep(`Path Finder verified: ${pathState.itemText}`);

    await clickSelector(pageCdp, '[data-testid="topo-path-clear"]');
    await clickSelector(pageCdp, '[data-testid="topo-path-toggle"]');

    // 10. Test SVG & PNG Exports
    logStep('Testing SVG & PNG exports and verifying file formats');
    const prevDlCount = completedDownloads.length;
    await clickSelector(pageCdp, '[data-testid="topo-export-svg"]');
    await waitFor(() => completedDownloads.length > prevDlCount, 'SVG download completion', 10000);
    const svgFile = await waitFor(() => {
      const files = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.svg'));
      return files.length > 0 ? path.join(downloadDir, files[0]) : null;
    }, 'downloaded .svg file');

    const svgContent = fs.readFileSync(svgFile, 'utf8');
    assert.ok(
      svgContent.startsWith('<?xml') || svgContent.startsWith('<svg'),
      'Exported SVG must start with <?xml or <svg',
    );
    assert.ok(svgContent.includes('xmlns="http://www.w3.org/2000/svg"'), 'Exported SVG missing xmlns');
    assert.ok(svgContent.includes('<svg') && svgContent.includes('</svg>'), 'Exported SVG missing <svg> / </svg>');
    assert.ok(svgContent.includes('id="topo-nodes"') && svgContent.includes('id="topo-links"'), 'Exported SVG missing topology nodes/links groups');

    const svgDomCheck = await pageCdp.evalValue(`(() => {
      const doc = new DOMParser().parseFromString(${JSON.stringify(svgContent)}, 'image/svg+xml');
      const err = doc.querySelector('parsererror');
      return {
        hasError: Boolean(err),
        errText: err ? err.textContent : '',
        rootTag: doc.documentElement?.tagName || '',
        nodeCount: doc.querySelectorAll('#topo-nodes > g').length,
        linkCount: doc.querySelectorAll('#topo-links > g').length,
      };
    })()`);
    assert.equal(svgDomCheck.hasError, false, `Exported SVG XML parsererror: ${svgDomCheck.errText}`);
    assert.equal(svgDomCheck.rootTag, 'svg', 'Parsed SVG root tag must be svg');
    assert.ok(svgDomCheck.nodeCount > 0 && svgDomCheck.linkCount > 0, 'Parsed SVG must contain rendered nodes and links');

    const prevDlCount2 = completedDownloads.length;
    await clickSelector(pageCdp, '[data-testid="topo-export-png"]');
    await waitFor(() => completedDownloads.length > prevDlCount2, 'PNG download completion', 10000);
    const pngFile = await waitFor(() => {
      const files = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.png'));
      return files.length > 0 ? path.join(downloadDir, files[0]) : null;
    }, 'downloaded .png file');

    const pngBuf = fs.readFileSync(pngFile);
    assert.ok(pngBuf.length >= 24, `PNG file too small: ${pngBuf.length} bytes`);
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.ok(pngBuf.subarray(0, 8).equals(pngSig), 'PNG signature mismatch');
    assert.equal(pngBuf.subarray(12, 16).toString('ascii'), 'IHDR', 'PNG missing IHDR chunk');
    const pngWidth = pngBuf.readUInt32BE(16);
    const pngHeight = pngBuf.readUInt32BE(20);
    assert.ok(pngWidth > 0 && pngHeight > 0, `Invalid PNG dimensions: ${pngWidth}x${pngHeight}`);
    logStep(`Exports verified: SVG (${svgContent.length} bytes, ${svgDomCheck.nodeCount} nodes), PNG (${pngBuf.length} bytes, ${pngWidth}x${pngHeight})`);

    // 11. Test Viewer Role Perspective (API + UI read-only mode)
    logStep('Testing viewer role perspective (read-only UI + 403 API guard)');
    const adminLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    assert.equal(adminLoginRes.status, 200);
    const { token: adminToken } = await adminLoginRes.json();

    const createViewerRes = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ username: 'e2e_viewer', password: 'viewer123', role: 'viewer' }),
    });
    assert.equal(createViewerRes.status, 201, 'Failed to create e2e_viewer user');

    const viewerLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'e2e_viewer', password: 'viewer123' }),
    });
    assert.equal(viewerLoginRes.status, 200);
    const { token: viewerToken } = await viewerLoginRes.json();

    const viewerWriteRes = await fetch(`${baseUrl}/api/v1/network-topology/layout`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${viewerToken}`,
      },
      body: JSON.stringify({ layout_mode: 'tier', positions: [{ node_key: 'dev:1', x: 100, y: 100 }] }),
    });
    assert.equal(viewerWriteRes.status, 403, 'Viewer must receive 403 on layout write API');

    // Log out from UI and log in as e2e_viewer
    await pageCdp.evalValue(`(() => {
      localStorage.removeItem('rackops_jwt_token');
      location.reload();
    })()`);
    await waitFor(
      () => pageCdp.evalValue(`Boolean(document.querySelector('input[placeholder="admin"]'))`),
      'login form for viewer',
    );
    await typeIntoInput(pageCdp, 'input[placeholder="admin"]', 'e2e_viewer');
    await typeIntoInput(pageCdp, 'input[type="password"]', 'viewer123');
    await clickSelector(pageCdp, 'button[type="submit"]', 'viewer login submit');
    await waitFor(
      () => pageCdp.evalValue(`Boolean(document.querySelector('[data-testid="nav-tab-nettopo"]'))`),
      'navbar after viewer login',
    );
    await clickSelector(pageCdp, '[data-testid="nav-tab-nettopo"]');
    await waitFor(
      () =>
        pageCdp.evalValue(`Boolean(
          document.querySelector('[data-testid="network-topology-page"]') &&
          document.querySelectorAll('[data-testid="topo-svg"] [data-node-key]').length > 0
        )`),
      'viewer topology page rendered',
    );

    const viewerUiState = await pageCdp.evalValue(`({
      hasUsersTab: Boolean(document.querySelector('[data-testid="nav-tab-users"]')),
      hasCreateLinkBtn: Boolean(document.querySelector('[data-testid="topo-create-link-btn"]')),
      hasEditLayoutBtn: Boolean(document.querySelector('[data-testid="topo-edit-layout-btn"]')),
      hasExportSvg: Boolean(document.querySelector('[data-testid="topo-export-svg"]')),
      hasExportPng: Boolean(document.querySelector('[data-testid="topo-export-png"]')),
    })`);
    assert.equal(viewerUiState.hasUsersTab, false, 'Viewer must not see Users tab');
    assert.equal(viewerUiState.hasCreateLinkBtn, false, 'Viewer must not see Create Link button');
    assert.equal(viewerUiState.hasEditLayoutBtn, false, 'Viewer must not see Edit Layout button');
    assert.equal(viewerUiState.hasExportSvg && viewerUiState.hasExportPng, true, 'Viewer must retain export buttons');

    // Verify viewer link inspector is read-only (no save/delete buttons)
    const viewerLinkPt = await pageCdp.evalValue(`(() => {
      const path = document.querySelector('[data-testid="topo-svg"] [data-link-id] path');
      if (!path) return null;
      const pt = path.getPointAtLength(path.getTotalLength() * 0.5);
      const sp = new DOMPoint(pt.x, pt.y).matrixTransform(path.getScreenCTM());
      return { x: sp.x, y: sp.y };
    })()`);
    assert.ok(viewerLinkPt, 'Viewer should have clickable link');
    await clickAt(pageCdp, viewerLinkPt.x, viewerLinkPt.y);
    await waitFor(
      () => pageCdp.evalValue(`Boolean(document.querySelector('[data-testid="topo-inspector"]'))`),
      'viewer link inspector',
    );
    const viewerInspectorEditBtns = await pageCdp.evalValue(`({
      hasSave: Boolean(document.querySelector('[data-testid="inspector-link-save"]')),
      hasDelete: Boolean(document.querySelector('[data-testid="inspector-link-delete"]')),
    })`);
    assert.equal(viewerInspectorEditBtns.hasSave, false, 'Viewer link inspector must not show save button');
    assert.equal(viewerInspectorEditBtns.hasDelete, false, 'Viewer link inspector must not show delete button');

    // 12. Final runtime/console/pageerror check
    const pageErrors = await pageCdp.evalValue(`window.__e2eErrors || []`);
    assert.deepEqual(pageErrors, [], `Expected 0 pageerror/unhandledrejection events, got: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(runtimeErrors, [], `Expected 0 console/runtime/log errors, got: ${JSON.stringify(runtimeErrors)}`);

    logStep('ALL E2E ACCEPTANCE CHECKS PASSED (0 console/runtime errors)');
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await cleanup();
  }
}

main().catch((err) => {
  console.error('[E2E FAILED]', err);
  process.exit(1);
});
