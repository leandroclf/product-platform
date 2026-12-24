if (process.argv[2] === 'worker') {
  const { openPool } = await import('./config.mjs');
  const pool = openPool('RUNTIME_PASSWORD', 1);
  const { rows } = await pool.query("SELECT 1 FROM app_worker_heartbeat WHERE worker='main' AND beat_at>clock_timestamp()-interval '30 seconds'");
  await pool.end();
  if (!rows.length) process.exitCode = 1;
} else {
  const response = await fetch('http://127.0.0.1:8080/ready', { signal: AbortSignal.timeout(3000) });
  if (!response.ok) process.exitCode = 1;
}
