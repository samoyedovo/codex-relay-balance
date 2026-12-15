import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { checkBalance } from './balance.mjs';
import { openFeeHistory } from './fee-history.mjs';

const maximumBaselineAge = 22000;
const settlementWindow = 9500;
const amountFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 });

export class TurnCharges {
  #started;
  #balanceSamples = [];
  #turns = new Map();
  #lastCompletion;

  get fee() { return this.#lastCompletion?.fee ?? ''; }

  constructor(started = Date.now()) {
    this.#started = started;
  }

  observe(rows, now) {
    let completed = false;
    for (const [id, turn] of this.#turns) {
      if ((turn.end || now) < now - 120000 || (!turn.end && turn.start < now - 14400000)) this.#turns.delete(id);
    }

    for (const row of rows) {
      const start = row.started_at * 1000;
      const end = (row.completed_at || 0) * 1000;
      if (!end && start < now - 14400000) continue;
      let turn = this.#turns.get(row.turn_id);
      if (!turn) {
        turn = { turnId: row.turn_id, start, end: 0, baseline: this.#balanceSamples.findLast(s => s.receivedAt < start && start - s.receivedAt <= maximumBaselineAge) };
        this.#turns.set(row.turn_id, turn);
      }
      if (row.status === 'inProgress' || turn.end) continue;
      turn.end = end || now;
      if (row.status !== 'completed' || !row.has_final || end < this.#started) continue;
      turn.replyId = row.final_agent_item_id;
      turn.fee = turn.baseline ? 'pending' : 'unavailable';
      if (end >= (this.#lastCompletion?.end || 0)) this.#lastCompletion = turn;
      completed = true;
    }
    return completed;
  }

  saveFees(save) {
    for (const turn of this.#turns.values()) {
      if (turn.replyId && turn.fee && turn.fee !== 'pending' && turn.savedFee !== turn.fee) {
        save({ turnId: turn.turnId, replyId: turn.replyId, fee: turn.fee });
        turn.savedFee = turn.fee;
      }
    }
  }

  sample(reading, requestedAt, receivedAt) {
    const after = reading.State === 'ok' && reading.totals
      ? { ...reading.totals, provider: reading.ProviderId, requestedAt, receivedAt }
      : null;
    this.#balanceSamples = this.#balanceSamples.filter(s => receivedAt - s.receivedAt <= maximumBaselineAge);
    if (after) this.#balanceSamples.push(after);

    for (const turn of this.#turns.values()) {
      if (turn.fee && turn.baseline && !turn.settled) this.#settle(turn, reading, after, requestedAt, receivedAt);
    }
  }

  #settle(turn, reading, after, requestedAt, receivedAt) {

    const before = turn.baseline;
    if (reading.ProviderId && reading.ProviderId !== before.provider) {
      if (turn.fee === 'pending') turn.fee = 'unavailable';
      turn.settled = true;
      return;
    }
    if ([...this.#turns.values()].some(other => other !== turn && other.start <= receivedAt
      && (!other.end || other.end + 1000 >= before.requestedAt))) {
      if (!turn.lastSampleAt || [...this.#turns.values()].some(other => other !== turn && other.start <= turn.lastSampleAt
        && (!other.end || other.end + 1000 >= before.requestedAt))) turn.fee = 'overlap';
      turn.settled = true;
      return;
    }

    if (after && requestedAt >= turn.end && after.provider === before.provider && after.unit === before.unit) {
      const difference = after.spent - before.spent;
      if (after.requests > before.requests && difference >= 0) {
        turn.lastSampleAt = receivedAt;
        turn.fee = difference > 0 && difference < 0.000001
          ? '< 0.000001 ' + after.unit
          : amountFormat.format(difference) + ' ' + after.unit;
      }
    }

    if (receivedAt >= turn.end + settlementWindow) {
      if (turn.fee === 'pending') turn.fee = 'unavailable';
      turn.settled = true;
    }
  }
}

function desktopHistory(directory) {
  const historyPath = join(directory, 'thread_history_1.sqlite');
  const statePath = join(directory, 'state_5.sqlite');
  if (!existsSync(historyPath) || !existsSync(statePath)) return null;
  const history = new DatabaseSync(historyPath, { readOnly: true, timeout: 200 });
  let state;
  try {
    state = new DatabaseSync(statePath, { readOnly: true, timeout: 200 });
    const turns = history.prepare(
      "SELECT thread_id, turn_id, started_at, completed_at, status, final_agent_item_id, final_agent_item_id IS NOT NULL AS has_final FROM thread_turns WHERE started_at IS NOT NULL AND (root_turn_id IS NULL OR root_turn_id = turn_id) AND (status = 'inProgress' OR COALESCE(completed_at, started_at) >= ?) ORDER BY started_at, completed_at",
    );
    const thread = state.prepare("SELECT 1 AS desktop FROM threads WHERE id = ? AND originator = 'Codex Desktop' AND source = 'vscode'");
    return cutoff => {
      const desktop = new Map();
      return turns.all(cutoff).filter(row => {
        if (!desktop.has(row.thread_id)) desktop.set(row.thread_id, !!thread.get(row.thread_id));
        return desktop.get(row.thread_id);
      });
    };
  } catch (error) {
    history.close();
    state?.close();
    throw error;
  }
}

function watch() {
  const directory = process.env.CODEX_HOME || join(homedir(), '.codex');
  const charges = new TurnCharges();
  const input = createInterface({ input: process.stdin });
  let readTurns;
  let nextHistoryOpen = 0;
  let readingInProgress = false;
  let refreshQueued = false;
  let settlementTimers = [];
  let feeHistory;

  const emit = message => console.log(JSON.stringify(message));

  function saveFees() {
    try {
      feeHistory ??= openFeeHistory();
      charges.saveFees(feeHistory.save);
    } catch {
      // The separate balance display remains usable if local fee history is unavailable.
    }
  }

  function pollTurns() {
    const now = Date.now();
    let rows;
    try {
      if (!readTurns && now >= nextHistoryOpen) {
        nextHistoryOpen = now + 10000;
        readTurns = desktopHistory(directory);
      }
      rows = readTurns?.(Math.floor((now - 120000) / 1000));
    } catch {
      return;
    }
    if (!rows || !charges.observe(rows, now)) return;
    emit({ Kind: 'Fee', Fee: charges.fee });
    saveFees();
    settlementTimers.forEach(clearTimeout);
    settlementTimers = [2500, 7000, settlementWindow].map(delay => setTimeout(refresh, delay));
    void refresh();
  }

  async function refresh() {
    if (readingInProgress) {
      refreshQueued = true;
      return;
    }
    readingInProgress = true;
    try {
      const requested = Date.now();
      const { totals, ...reading } = await checkBalance({ includeTotals: true });
      pollTurns();
      charges.sample({ ...reading, totals }, requested, Date.now());
      emit({ Kind: 'Balance', ...reading, Fee: charges.fee });
      saveFees();
    } finally {
      readingInProgress = false;
      if (refreshQueued) {
        refreshQueued = false;
        void refresh();
      }
    }
  }

  input.on('line', line => { if (line === 'refresh') void refresh(); });
  input.on('close', () => process.exit(0));
  setInterval(pollTurns, 1000);
  setInterval(refresh, 10000);
  pollTurns();
  void refresh();
}

if (process.argv[2] === '--watch') watch();
