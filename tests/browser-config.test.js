import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveBrowserExecutable, resolveBrowserUserDataDir } from '../src/index.js';

test('Brave를 우선 사용하는 Mac 실행 경로를 찾음', () => {
  const home = '/Users/example';
  const actual = '/Applications/Brave Browser 2.app/Contents/MacOS/Brave Browser';
  const found = resolveBrowserExecutable({ channel: 'brave' }, { platform: 'darwin', home, exists: value => value === actual });
  assert.equal(found, actual);
});

test('system 프로필 설정은 기존 Brave 사용자 데이터 경로를 선택', () => {
  const home = '/Users/example';
  const expected = path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser');
  const found = resolveBrowserUserDataDir({ channel: 'brave', userDataDir: 'system' }, {
    platform: 'darwin', home, exists: value => value === path.join(expected, 'Local State')
  });
  assert.equal(found, expected);
});

test('기존 브라우저 프로필을 요청했으나 없으면 새 폴더를 만들지 않고 실패 처리', () => {
  assert.equal(resolveBrowserUserDataDir({ userDataDir: 'system' }, {
    platform: 'darwin', home: '/missing', exists: () => false
  }), null);
});
