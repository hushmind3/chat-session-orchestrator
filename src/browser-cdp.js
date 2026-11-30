export async function connectBrowserOverCDP(chromium, endpoint) {
  let url;
  try { url = new URL(endpoint); } catch { throw Error('Chrome 원격 디버깅 주소가 올바르지 않습니다. 예: http://127.0.0.1:9222'); }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw Error('Chrome 원격 디버깅은 이 Mac의 localhost 주소만 허용합니다.');
  }
  let browser;
  try {
    browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
  } catch (error) {
    throw Error(`Chrome 원격 디버깅 연결 실패 (${endpoint}). Chrome에서 원격 디버깅을 켠 뒤 다시 시작하세요. ${error.message}`);
  }
  const context = browser.contexts()[0];
  if (!context) {
    await browser.close();
    throw Error('연결된 Chrome 프로필을 찾을 수 없습니다. Chrome을 일반 창으로 연 뒤 다시 시작하세요.');
  }
  // For a CDP attachment, close() disconnects Playwright; it does not close the user's Chrome.
  return { browser, context, close: () => browser.close() };
}
