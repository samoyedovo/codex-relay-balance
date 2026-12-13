import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const relay = 'https://api.zyuou.com';
const usageUrl = new URL('/v1/usage', relay);

function readProvider(directory) {
  let current;
  try {
    const settings = JSON.parse(readFileSync(join(directory, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
    current = settings.currentProviderCodex;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const database = new DatabaseSync(join(directory, 'cc-switch.db'), { readOnly: true, timeout: 500 });
  try {
    if (typeof current === 'string' && current.length > 0) {
      const selected = database.prepare(
        "SELECT id, name, settings_config, meta FROM providers WHERE app_type = 'codex' AND id = ?",
      ).get(current);
      if (selected) return selected;
    }
    return database.prepare(
      "SELECT id, name, settings_config, meta FROM providers WHERE app_type = 'codex' AND is_current = 1 LIMIT 1",
    ).get();
  } finally {
    database.close();
  }
}

function matchesRelay(config) {
  if (typeof config !== 'string') return false;
  const urls = [...config.matchAll(/^[ \t]*base_url[ \t]*=[ \t]*["']([^"'\r\n]+)["'][ \t]*(?:#[^\r\n]*)?\r?$/gm)];
  if (urls.length !== 1) return false;
  try {
    const url = new URL(urls[0][1]);
    const path = url.pathname.replace(/\/+$/, '');
    return url.origin === relay && ['', '/v1'].includes(path)
      && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function extractBalance(body) {
  if ((body?.is_active ?? body?.isValid ?? true) === false) return { State: 'inactive' };
  const value = body?.remaining ?? body?.quota?.remaining ?? body?.balance;
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) {
    return { State: 'invalidResponse' };
  }
  const amount = Number(value);
  if (!Number.isFinite(amount)) return { State: 'invalidResponse' };
  const rawUnit = body?.unit ?? body?.quota?.unit ?? 'USD';
  const unit = typeof rawUnit === 'string' ? rawUnit.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(unit)) return { State: 'invalidResponse' };
  const formatted = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(amount);
  return { State: 'ok', Amount: formatted + ' ' + unit };
}

export async function checkBalance({ directory = join(homedir(), '.cc-switch'), request = fetch, includeTotals = false } = {}) {
  let provider;
  let config;
  let script;
  try {
    provider = readProvider(directory);
    if (!provider) return { State: 'noProvider' };
    config = JSON.parse(provider.settings_config);
    script = JSON.parse(provider.meta)?.usage_script;
  } catch {
    return { State: 'configError' };
  }

  const selected = { ProviderId: provider.id, Provider: provider.name };
  const result = State => ({ ...selected, State });
  if (!matchesRelay(config?.config)) return result('unsupported');
  if (!script?.enabled) return result('disabled');
  const token = config?.auth?.OPENAI_API_KEY;
  if (typeof token !== 'string' || !token.trim()) return result('missingKey');

  try {
    const response = await request(usageUrl, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token.trim(), Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    if (response.status === 401 || response.status === 403) return result('authError');
    if (response.status === 429) return result('rateLimit');
    if (!response.ok) return result('httpError');
    try {
      const body = await response.json();
      const reading = { ...selected, ...extractBalance(body) };
      if (includeTotals && reading.State === 'ok') {
        const { actual_cost: spent, requests } = body?.usage?.total ?? {};
        if (Number.isFinite(spent) && spent >= 0 && Number.isSafeInteger(requests) && requests >= 0) {
          reading.totals = { spent, requests, unit: reading.Amount.slice(-3) };
        }
      }
      return reading;
    } catch (error) {
      return result(error instanceof SyntaxError ? 'invalidResponse' : 'networkError');
    }
  } catch {
    return result('networkError');
  }
}

if (process.argv[2] === '--query') {
  console.log(JSON.stringify(await checkBalance()));
}
