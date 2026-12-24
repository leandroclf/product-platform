export interface MetricSample {
  name: string; help: string; type: 'gauge' | 'counter';
  /** null means unavailable: the sample is omitted, never reported as zero. */
  value: number | null;
  labels?: Partial<Record<SafeLabel, string>>;
}
const safeLabels = ['product_id', 'environment', 'release_sha', 'gateway', 'queue', 'state', 'capability'] as const;
export type SafeLabel = typeof safeLabels[number];
const escapeText = (value: string) => value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');

/** Prometheus text format. Labels are allowlisted so tenant, event and resource identities cannot leak. */
export function renderMetrics(samples: readonly MetricSample[]): string {
  const families = new Map<string, { help: string; type: string; lines: string[] }>();
  const series = new Set<string>();
  for (const { name, help, type, value, labels = {} } of samples) {
    if (!/^[a-z][a-z0-9_]{0,99}$/.test(name)) throw new Error('invalid metric name');
    if (type !== 'gauge' && type !== 'counter') throw new Error('invalid metric type');
    const pairs = Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : 1)).map(([label, text]) => {
      if (!(safeLabels as readonly string[]).includes(label)) throw new Error('metric label is not allowed: ' + label);
      if (typeof text !== 'string' || text.length > 128) throw new Error('invalid metric label value: ' + label);
      return `${label}="${escapeText(text).replace(/"/g, '\\"')}"`;
    });
    if (value === null) continue;
    if (!Number.isFinite(value) || (type === 'counter' && value < 0)) throw new Error('invalid metric value: ' + name);
    const family = families.get(name) ?? { help, type, lines: [] };
    if (family.help !== help || family.type !== type) throw new Error('conflicting metric definition: ' + name);
    const key = name + (pairs.length ? `{${pairs.join(',')}}` : '');
    if (series.has(key)) throw new Error('duplicate metric series: ' + name);
    series.add(key); family.lines.push(`${key} ${value}`); families.set(name, family);
  }
  return [...families].map(([name, { help, type, lines }]) => `# HELP ${name} ${escapeText(help)}\n# TYPE ${name} ${type}\n${lines.join('\n')}\n`).join('');
}
