async function main() {
  const startedAt = new Date().toISOString();
  console.log(JSON.stringify({ level: 'info', msg: 'worker started', startedAt }));

  const shutdown = (signal: string) => {
    console.log(JSON.stringify({ level: 'info', msg: 'worker shutting down', signal }));
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Placeholder until P2-3 wires BullMQ: keep the process alive.
  setInterval(() => {}, 60_000);
}

main().catch((err) => {
  console.error(JSON.stringify({ level: 'error', msg: 'worker crashed', error: String(err) }));
  process.exit(1);
});

export {};
