export async function startIfConfigured(config, invoke, refreshStatus) {
  if (!config.autoStart) return;
  const status = await invoke('get_status');
  if (!status.running) await invoke('start_automation', { login: false });
  await refreshStatus();
}
