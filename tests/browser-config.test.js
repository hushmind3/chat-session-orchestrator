import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveBrowserExecutable, resolveBrowserUserDataDir } from '../src/index.js';
import { connectBrowserOverCDP, discoverChromeRemoteDebuggingEndpoint, resolveBrowserCDPEndpoint } from '../src/browser-cdp.js';

test('Brave를 우선 사용하는 Mac 실행 경로를 찾음', () => {
  const home = '/Users/example';
  const actual = '/Applications/Brave Browser 2.app/Contents/MacOS/Brave Browser';
  const found = resolveBrowserExecutable({ channel: 'brave' }, { platform: 'darwin', home, exists: value => value === actual });
  assert.equal(found, actual);
});

test('system 프로필 설정은 브라우저 채널에 맞는 기존 사용자 데이터 경로를 선택', () => {
  const home = '/Users/example';
  const expected = path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser');
  const found = resolveBrowserUserDataDir({ channel: 'brave', userDataDir: 'system' }, {
    platform: 'darwin', home, exists: value => value === path.join(expected, 'Local State')
  });
  assert.equal(found, expected);
  const chrome = path.join(home, 'Library/Application Support/Google/Chrome');
  assert.equal(resolveBrowserUserDataDir({ channel: 'chrome', userDataDir: 'system' }, {
    platform: 'darwin', home, exists: value => value === path.join(chrome, 'Local State')
  }), chrome);
});

test('기존 브라우저 프로필을 요청했으나 없으면 새 폴더를 만들지 않고 실패 처리', () => {
  assert.equal(resolveBrowserUserDataDir({ userDataDir: 'system' }, {
    platform: 'darwin', home: '/missing', exists: () => false
  }), null);
});

test('Chrome CDP 연결은 기존 기본 컨텍스트를 쓰고 연결만 끊음', async () => {
  let disconnected = false;
  let connectOptions;
  const context = { close() { throw Error('기존 Chrome 컨텍스트를 닫으면 안 됩니다.'); } };
  const browser = { contexts: () => [context], close: async () => { disconnected = true; } };
  const session = await connectBrowserOverCDP({ connectOverCDP: async (endpoint, options) => {
    assert.equal(endpoint, 'http://127.0.0.1:9222');
    connectOptions = options;
    return browser;
  } }, 'http://127.0.0.1:9222', { readFile: async () => { throw Error('no discovery file'); } });
  assert.equal(session.context, context);
  assert.equal(connectOptions.timeout, 0, 'Chrome 권한 승인을 기다릴 때 연결 시도 횟수를 늘리지 않아야 함');
  assert.equal(disconnected, false);
  await session.close();
  assert.equal(disconnected, true);
});

test('Chrome CDP 연결은 원격 주소를 거부하고 연결 실패를 알기 쉽게 설명', async () => {
  await assert.rejects(() => connectBrowserOverCDP({}, 'https://example.com:9222'), /localhost 주소만 허용/);
  await assert.rejects(() => connectBrowserOverCDP({ connectOverCDP: async () => { throw Error('ECONNREFUSED'); } }, 'http://127.0.0.1:9222', { readFile: async () => { throw Error('no discovery file'); } }), /Chrome의 원격 디버깅 설정과 허용 창을 확인한 뒤 다시 시작하세요.*ECONNREFUSED/);
});

test('Chrome 144+의 DevToolsActivePort에서 WebSocket 전용 주소를 읽음', async () => {
  const endpoint = await resolveBrowserCDPEndpoint('http://127.0.0.1:9222', {
    platform: 'darwin', home: '/Users/example',
    readFile: async filename => {
      assert.equal(filename, '/Users/example/Library/Application Support/Google/Chrome/DevToolsActivePort');
      return '9222\n/devtools/browser/abc-123\n';
    }
  });
  assert.equal(endpoint, 'ws://127.0.0.1:9222/devtools/browser/abc-123');
});

test('Chrome 원격 디버깅이 켜져 있으면 포트를 자동 발견', async () => {
  const endpoint = await discoverChromeRemoteDebuggingEndpoint({
    platform: 'darwin', home: '/Users/example',
    readFile: async () => '9222\n/devtools/browser/abc-123\n'
  });
  assert.equal(endpoint, 'ws://127.0.0.1:9222/devtools/browser/abc-123');
  assert.equal(await discoverChromeRemoteDebuggingEndpoint({ readFile: async () => { throw Error('not enabled'); } }), null);
});
