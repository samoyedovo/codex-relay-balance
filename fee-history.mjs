import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const path = fileURLToPath(new URL('./turn-fees.sqlite', import.meta.url));
const validId = /^[a-zA-Z0-9_-]{1,100}$/;
const validFee = /^(?:unavailable|overlap|<? ?[\d,.]+ [A-Z]{3})$/;

export function openFeeHistory(file = path) {
  const database = new DatabaseSync(file, { timeout: 500 });
  database.exec('CREATE TABLE IF NOT EXISTS fees (turn_id TEXT PRIMARY KEY, reply_id TEXT NOT NULL, fee TEXT NOT NULL)');
  const save = database.prepare("INSERT INTO fees VALUES (?, ?, ?) ON CONFLICT(turn_id) DO UPDATE SET reply_id=excluded.reply_id, fee=excluded.fee WHERE excluded.fee <> 'unavailable' OR fees.fee = 'unavailable'");
  const list = database.prepare('SELECT turn_id, reply_id, fee FROM fees');
  return {
    save(row) {
      if ([row.turnId, row.replyId].every(id => typeof id === 'string' && validId.test(id)) && validFee.test(row.fee)) {
        save.run(row.turnId, row.replyId, row.fee);
      }
    },
    list: () => list.all(),
    close: () => database.close(),
  };
}
