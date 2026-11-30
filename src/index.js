import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FileState, SessionRunner, validateConfig } from './orchestrator.js';

export async function main() {
  const root = process.cwd();
  const filename = process.env.ORCHESTRATOR_CONFIG || path.join(root, 'config.json');
  if (!fs.existsSync(filename)) throw Error('config.json 없음: cp config.example.json config.json 후 수정하세요.');
  const cfg = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const loginOnly = process.argv.includes('--login');
  if (!loginOnly) validateConfig(cfg);
  const { chromium } = await import('playwright');
  const context = await chromium.launchPersistentContext(path.resolve(root, cfg.browser?.userDataDir || '.playwright-profile'), {
    ...(cfg.browser?.channel ? { channel: cfg.browser.channel } : {}),
    headless: loginOnly ? false : cfg.browser?.headless === true,
    viewport: { width: 1360, height: 900 }
  });
  let stopLogin;
  let runner;
  const stop = () => { if (runner) runner.stopping = true; if (stopLogin) stopLogin(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    if (loginOnly) {
      const page = await context.newPage();
      await page.goto('https://chatgpt.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      console.log('ChatGPT 웹 로그인 창입니다. 인증한 후 앱의 중지 버튼을 누르면 브라우저 프로필이 저장됩니다.');
      await new Promise(resolve => { stopLogin = resolve; });
      await page.close();
      return;
    }
    runner = new SessionRunner({ cfg, context, state: new FileState(path.join(root, 'state', 'session-state.json')) });
    await runner.run();
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => { console.error(err.message || err); process.exitCode = 1; });
}