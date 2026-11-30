import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function discoverChromeRemoteDebuggingEndpoint({
  platform = process.platform,
  home = os.homedir(),
  readFile = fs.readFile
} = {}) {
  const activePortFile = platform === 'darwin'
    ? path.join(home, 'Library/Application Support/Google/Chrome/DevToolsActivePort')
    : platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data/DevToolsActivePort')
      : path.join(home, '.config/google-chrome/DevToolsActivePort');
  try {
    const [port, wsPath] = (await readFile(activePortFile, 'utf8')).trim().split(/\r?\n/);
    if (/^\d+$/.test(port) && wsPath?.startsWith('/devtools/browser/')) return `ws://127.0.0.1:${port}${wsPath}`;
  } catch { /* Chrome remote debugging is not enabled. */ }
  return null;
}

export async function resolveBrowserCDPEndpoint(endpoint, {
  platform = process.platform,
  home = os.homedir(),
  readFile = fs.readFile
} = {}) {
  let url;
  try { url = new URL(endpoint); } catch { throw Error('Chrome 원격 디버깅 주소가 올바르지 않습니다. 예: http://127.0.0.1:9222'); }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) throw Error('Chrome 원격 디버깅 주소는 HTTP 또는 WebSocket 주소여야 합니다.');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw Error('Chrome 원격 디버깅은 이 Mac의 localhost 주소만 허용합니다.');
  }

  // Chrome 144+ enables a WebSocket-only debugger from chrome://inspect. Its
  // DevToolsActivePort file is the discovery source; /json/version returns 404.
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    const activePortFile = platform === 'darwin'
      ? path.join(home, 'Library/Application Support/Google/Chrome/DevToolsActivePort')
      : platform === 'win32'
        ? path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data/DevToolsActivePort')
        : path.join(home, '.config/google-chrome/DevToolsActivePort');
    try {
      const [port, wsPath] = (await readFile(activePortFile, 'utf8')).trim().split(/\r?\n/);
      if (port && wsPath?.startsWith('/devtools/browser/') && Number(port) === Number(url.port || (url.protocol === 'https:' ? 443 : 80))) {
        return `ws://${url.hostname.replace(/^\[|\]$/g, '')}:${port}${wsPath}`;
      }
    } catch { /* Older Chrome or a disabled debugging server uses HTTP discovery. */ }
  }
  return endpoint;
}

export async function connectBrowserOverCDP(chromium, endpoint, options = {}) {
  const cdpEndpoint = await resolveBrowserCDPEndpoint(endpoint, options);
  if (cdpEndpoint.startsWith('ws:')) console.log('Chrome 원격 디버깅 연결 승인 대기 중. Chrome의 허용 창에서 승인하면 세션 작업을 시작합니다.');
  let browser;
  try {
    // Chrome 144+ asks for approval for every external debugging session.
    // Keep this single connection attempt pending while the user is away so
    // a 90-second timeout does not force another approval dialog on restart.
    browser = await chromium.connectOverCDP(cdpEndpoint, { timeout: 0 });
  } catch (error) {
    throw Error(`Chrome 원격 디버깅 연결 실패 (${cdpEndpoint}). Chrome의 원격 디버깅 설정과 허용 창을 확인한 뒤 다시 시작하세요. ${error.message}`);
  }
  const context = browser.contexts()[0];
  if (!context) {
    await browser.close();
    throw Error('연결된 Chrome 프로필을 찾을 수 없습니다. Chrome을 일반 창으로 연 뒤 다시 시작하세요.');
  }
  // For a CDP attachment, close() disconnects Playwright; it does not close the user's Chrome.
  return { browser, context, close: () => browser.close() };
}
