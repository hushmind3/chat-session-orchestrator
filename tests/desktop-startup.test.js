import test from 'node:test';
import assert from 'node:assert/strict';
import { startIfConfigured } from '../desktop/startup.js';

test('자동 시작 설정이 꺼져 있으면 러너를 시작하지 않음', async () => {
  const calls = [];
  await startIfConfigured({ autoStart: false }, async (...args) => calls.push(args), async () => calls.push(['refresh']));
  assert.deepEqual(calls, []);
});

test('앱 화면이 준비된 뒤 정지 상태면 러너를 시작하고 상태를 새로 읽음', async () => {
  const calls = [];
  await startIfConfigured({ autoStart: true }, async (...args) => {
    calls.push(args);
    return args[0] === 'get_status' ? { running: false } : undefined;
  }, async () => calls.push(['refresh']));
  assert.deepEqual(calls, [
    ['get_status'],
    ['start_automation', { login: false }],
    ['refresh']
  ]);
});

test('설정 시 이미 실행 중인 러너를 중복 시작하지 않음', async () => {
  const calls = [];
  await startIfConfigured({ autoStart: true }, async (...args) => {
    calls.push(args);
    return { running: true };
  }, async () => calls.push(['refresh']));
  assert.deepEqual(calls, [['get_status'], ['refresh']]);
});
