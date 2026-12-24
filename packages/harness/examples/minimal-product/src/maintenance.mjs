// Retention. Runs on demand with the only role allowed to delete.
import { purgeFinished, withTransaction } from '@leandroclf/product-platform-harness';
import { log, openPool, paymentScope } from './config.mjs';

const pool = openPool('MAINTENANCE_PASSWORD', 1), total = { inbox: 0, outbox: 0, rateWindows: 0 };
try {
  for (;;) {
    const deleted = await withTransaction(pool, tx => purgeFinished(tx, paymentScope, { olderThanDays: Number(process.env.RETENTION_DAYS ?? 90) }));
    for (const name of Object.keys(total)) total[name] += deleted[name];
    if (Object.values(deleted).every(x => x === 0)) break;
  }
  log('retention_finished', total);
} finally { await pool.end(); }
