import { execFileSync, spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { openFeeHistory } from './fee-history.mjs';
import { setReplyFooters } from './reply-footers.mjs';

const chatPaths = ['/index.html', '/detached-window.html'];

function isChatPage(target) {
  if (target.type !== 'page') return false;
  try {
    const url = new URL(target.url);
    return url.protocol === 'app:' && url.hostname === '-' && chatPaths.includes(url.pathname);
  } catch { return false; }
}

export class CodexPipe {
  #input;
  #output;
  #pending = new Map();
  #next = 0;
  #buffer = '';
  #closed = false;

  constructor(child) {
    this.#input = child.stdio[3];
    this.#output = child.stdio[4];
    this.#output.setEncoding('utf8');
    this.#output.on('data', data => this.#receive(data));
    this.#output.on('close', () => this.close());
    this.#output.on('error', () => this.close());
    this.#input.on('error', () => this.close());
    child.on('error', () => this.close());
    child.on('exit', () => this.close());
  }

  get closed() { return this.#closed; }

  call(method, params = {}, sessionId) {
    if (this.#closed) return Promise.reject(new Error('Codex closed the private pipe.'));
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error('Codex did not answer in time.'));
      }, 2500);
      this.#pending.set(id, { resolve, reject, timer });
      this.#input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }

  #receive(data) {
    this.#buffer += data;
    let end;
    while ((end = this.#buffer.indexOf('\0')) !== -1) {
      const frame = this.#buffer.slice(0, end);
      this.#buffer = this.#buffer.slice(end + 1);
      let response;
      try { response = JSON.parse(frame); } catch { continue; }
      const pending = this.#pending.get(response.id);
      if (!pending) continue;
      this.#pending.delete(response.id);
      clearTimeout(pending.timer);
      if (response.error) pending.reject(new Error('Codex did not accept the page request.'));
      else pending.resolve(response.result);
    }
    if (this.#buffer.length > 2000000) this.close();
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('The Codex private pipe closed.'));
    }
    this.#pending.clear();
    this.#input.destroy();
    this.#output.destroy();
  }
}

export async function attachChat(pipe, target) {
  if (!isChatPage(target)) return null;
  return (await pipe.call('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
}

export async function updateChatFees(pipe, session, receipts) {
  const expression = '(' + setReplyFooters.toString() + ')(' + JSON.stringify(receipts) + ')';
  const response = await pipe.call('Runtime.evaluate', { expression, returnByValue: true }, session);
  return response.exceptionDetails ? -1 : response.result?.value ?? -1;
}

function findOriginalCodex() {
  const powershell = join(process.env.SystemRoot || 'C:\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "$package = Get-AppxPackage -Name 'OpenAI.Codex' | Where-Object SignatureKind -eq Store | Sort-Object Version -Descending | Select-Object -First 1",
    'if (-not $package) { exit 2 }',
    "$bin = Join-Path $package.InstallLocation 'app\\ChatGPT.exe'",
    'if (-not (Test-Path -LiteralPath $bin -PathType Leaf)) { exit 3 }',
    "$active = @(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $bin })",
    '[pscustomobject]@{bin=$bin;active=($active.Count -gt 0)} | ConvertTo-Json -Compress',
  ].join('\n');
  try {
    return JSON.parse(execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 12000,
    }).trim());
  } catch { throw new Error('找不到 Microsoft Store 安装的原版 Codex。'); }
}

async function run() {
  const app = findOriginalCodex();
  if (app.active) throw new Error('请先在托盘彻底退出当前 Codex，再从这个入口打开。');

  const history = openFeeHistory();
  const child = spawn(app.bin, ['--remote-debugging-pipe'], {
    cwd: process.env.SystemRoot,
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const pipe = new CodexPipe(child);
  const sessions = new Map();
  const deadline = Date.now() + 20000;
  let connected = false;
  try {
    while (!pipe.closed) {
      try {
        const { targetInfos } = await pipe.call('Target.getTargets');
        const pages = targetInfos.filter(isChatPage);
        const shown = new Set(pages.map(target => target.targetId));
        for (const id of sessions.keys()) if (!shown.has(id)) sessions.delete(id);
        const receipts = history.list();
        const version = JSON.stringify(receipts);
        for (const target of pages) {
          let entry = sessions.get(target.targetId);
          try {
            if (!entry) {
              entry = { id: await attachChat(pipe, target), version: null, updated: 0 };
              sessions.set(target.targetId, entry);
            }
            if (entry.version === version && Date.now() - entry.updated < 10000) continue;
            if (await updateChatFees(pipe, entry.id, receipts) < 0) continue;
            entry.version = version;
            entry.updated = Date.now();
            if (!connected) console.log('本轮费用已接入原版 Codex。');
            connected = true;
          } catch { sessions.delete(target.targetId); }
        }
      } catch { /* The app may still be starting or may have just closed. */ }
      if (!connected && Date.now() >= deadline) break;
      if (!pipe.closed) await sleep(connected ? 1300 : 400);
    }
  } finally {
    pipe.close();
    history.close();
    child.unref();
  }
  if (!connected) throw new Error('原版 Codex 已启动或正在启动，但费用标签未能接入。请完全退出后重试。');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { await run(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
