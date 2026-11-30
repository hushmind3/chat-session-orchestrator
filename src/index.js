import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FileState, SessionRunner, validateConfig } from './orchestrator.js';
import { connectBrowserOverCDP, discoverChromeRemoteDebuggingEndpoint } from './browser-cdp.js';

export function resolveBrowserExecutable(browser, { platform = process.platform, home = process.env.HOME || '', exists = fs.existsSync } = {}) {
  if (browser.executablePath) return browser.executablePath;
  if (browser.channel !== 'brave') return null;
  const candidates = platform === 'darwin' ? [
    path.join(home, 'Applications/Brave Browser.app/Contents/MacOS/Brave Browser'),
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Brave Browser 2.app/Contents/MacOS/Brave Browser'
  ] : platform === 'win32' ? [
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'BraveSoftware/Brave-Browser/Application/brave.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware/Brave-Browser/Application/brave.exe')
  ] : ['/usr/bin/brave-browser', '/usr/bin/brave', '/snap/bin/brave'];
  return candidates.find(exists) || null;
}

export function resolveBrowserUserDataDir(browser, { platform = process.platform, home = process.env.HOME || '', root = process.cwd(), exists = fs.existsSync } = {}) {
  if (browser.userDataDir !== 'system') return path.resolve(root, browser.userDataDir || '.playwright-profile');
  const browserName = browser.channel === 'brave' ? 'BraveSoftware/Brave-Browser' : 'Google/Chrome';
  const candidates = platform === 'darwin' ? browser.channel === 'brave' ? [
    path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser'),
    path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser-Beta'),
    path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser-Nightly')
  ] : [path.join(home, 'Library/Application Support/Google/Chrome')] : platform === 'win32' ? [
    browser.channel === 'brave'
      ? path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware/Brave-Browser/User Data')
      : path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data'),
  ] : [
    path.join(home, '.config', browserName),
    ...(browser.channel === 'brave' ? [path.join(home, '.config/BraveSoftware/Brave-Browser-Beta')] : [])
  ];
  return candidates.find(candidate => exists(path.join(candidate, 'Local State'))) || null;
}

export async function main() {
  const root = process.cwd();
  const filename = process.env.ORCHESTRATOR_CONFIG || path.join(root, 'config.json');
  if (!fs.existsSync(filename)) throw Error('config.json 없음: cp config.example.json config.json 후 수정하세요.');
  const cfg = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const browser = cfg.browser || {};
  const loginOnly = process.argv.includes('--login');
  if (!loginOnly) validateConfig(cfg);
  const { chromium } = await import('playwright');
  // Chrome changes its browser WebSocket ID after restart. Prefer the live
  // DevToolsActivePort file over an endpoint saved by an older app session.
  const chromeEndpoint = await discoverChromeRemoteDebuggingEndpoint() || browser.remoteDebuggingEndpoint;
  const attached = chromeEndpoint
    ? await connectBrowserOverCDP(chromium, chromeEndpoint)
    : null;
  let context = attached?.context;
  if (!attached) {
    const executablePath = resolveBrowserExecutable(browser);
    if (browser.channel === 'brave' && !executablePath) throw Error('Brave Browser를 찾지 못했습니다. Brave를 설치하거나 browser.executablePath를 설정하세요.');
    const userDataDir = resolveBrowserUserDataDir(browser, { root });
    if (!userDataDir) throw Error('기존 Brave 프로필을 찾지 못했습니다. Brave를 한 번 실행한 뒤 다시 시도하세요.');
    context = await chromium.launchPersistentContext(userDataDir, {
      ...(executablePath ? { executablePath } : browser.channel && browser.channel !== 'brave' ? { channel: browser.channel } : {}),
      headless: loginOnly ? false : cfg.browser?.headless === true,
      viewport: { width: 1360, height: 900 }
    });
  }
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
  } finally {
    if (attached) await attached.close();
    else await context.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => { console.error(err.message || err); process.exitCode = 1; });
}
