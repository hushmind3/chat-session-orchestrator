import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FileState, SessionRunner, validateConfig } from './orchestrator.js';

export async function main() {
  const root = process.cwd();
  const filename = process.env.ORCHESTRATOR_CONFIG || path.join(root, 'config.json');
  if (!fs.existsSync(filename)) throw Error('config.json 없음: cp config.example.json config.json 후 수정하세요.');
  const cfg = JSON.parse(fs.readFileSync(filename, 'utf8'));
  validateConfig(cfg);
  const { chromium } = await import('playwright');
  const context = await chromium.launchPersistentContext(path.resolve(root, cfg.browser?.userDataDir || '.playwright-profile'), {
    headless: cfg.browser?.headless === true,
    viewport: { width: 1360, height: 900 }
  });
  let stopLogin;
  let runner;
  const stop = () => { if (runner) runner.stopping = true; if (stopLogin) stopLogin(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    if (process.argv.includes('--login')) {
      const page = await context.newPage();
      await page.goto(cfg.branches[0].projectUrl);
      console.log('로그인 창입니다. ChatGPT 로그인을 마친 다음 데스크톱 앱의 중지 버튼을 누르세요.');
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