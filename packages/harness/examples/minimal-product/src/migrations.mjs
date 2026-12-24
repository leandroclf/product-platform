import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const harness = join(fileURLToPath(import.meta.resolve('@leandroclf/product-platform-harness')), '../../migrations');
const own = join(import.meta.dirname, '../migrations');

export const migrations = [harness, own].flatMap(directory => readdirSync(directory).filter(x => x.endsWith('.sql')).sort().map(name => {
  const sql = readFileSync(join(directory, name), 'utf8');
  return { name, sql, sha256: createHash('sha256').update(sql).digest('hex') };
}));

/** A database ahead of this image is accepted: rollback changes code only and migrations are EXPAND. */
export function pending(applied) {
  const known = new Map(applied.map(x => [x.name, x.sha256]));
  for (const { name, sha256 } of migrations) if (known.has(name) && known.get(name) !== sha256) throw new Error('applied migration was modified: ' + name);
  return migrations.filter(x => !known.has(x.name));
}
