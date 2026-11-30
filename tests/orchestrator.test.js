import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileState, SessionRunner, validateConfig } from '../src/orchestrator.js';

function fixture({ turns = 3, rollover = 2, dryRun = false, neverReply = false } = {}) {
  const cfg = {
    allowedHosts: ['chatgpt.com'], dryRun,
    pollMs: 4, stableMs: 8, responseTimeoutMs: 90, betweenMessagesMs: 0,
    maxTurnsPerBranch: turns, maxMessagesPerChat: rollover,
    selectors: {
      projectNewChat: 'project-new-chat', composer: 'composer', sendButton: 'send',
      stopButton: 'stop', assistantMessage: 'assistant'
    },
    branches: [1, 2, 3, 4].map(i => ({
      name: `브랜치${i}`, projectUrl: 'https://chatgpt.com/g/project',
      introMessage: `브랜치${i}`, handoffMessage: `HANDOFF ${i}`, followupMessage: `CHECK ${i}`
    }))
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-'));
  const state = new FileState(path.join(dir, 'state.json'));
  const context = new FakeContext({ neverReply });
  const logs = [];
  const runner = new SessionRunner({ cfg, context, state, log: s => logs.push(s) });
  return { cfg, dir, context, state, logs, runner };
}
class FakeContext {
  constructor({ neverReply = false } = {}) {
    this.chats = new Map(); this.sent = []; this.created = []; this.pages = [];
    this.neverReply = neverReply;
  }
  async newPage() { const page = new FakePage(this); this.pages.push(page); return page; }
}
class FakePage {
  constructor(context) { this.ctx = context; this.currentUrl = 'about:blank'; this.draft = ''; }
  url() { return this.currentUrl; }
  async goto(url) {
    this.currentUrl = url;
    if (url.includes('/c/') && !this.ctx.chats.has(url)) throw Error('대화가 없습니다');
  }
  async close() { this.closed = true; }
  locator(selector) {
    const page = this;
    const ctx = this.ctx;
    const result = {
      first() { return result; }, last() { return result; },
      async waitFor() { return; },
      async isVisible() { return selector !== 'stop'; },
      async isEnabled() { return true; },
      async count() {
        return selector === 'assistant' ? (ctx.chats.get(page.currentUrl)?.replies.length ?? 0) : 1;
      },
      async innerText() {
        return ctx.chats.get(page.currentUrl)?.replies.at(-1) ?? '';
      },
      async fill(text) { if (selector !== 'composer') throw Error('잘못된 입력창'); page.draft = text; },
      async click() {
        if (selector === 'project-new-chat') {
          if (!page.currentUrl.includes('/g/project')) throw Error('프로젝트 페이지가 아님');
          const newUrl = `https://chatgpt.com/c/${ctx.created.length + 1}`;
          ctx.created.push(newUrl);
          ctx.chats.set(newUrl, { replies: [] });
          page.currentUrl = newUrl;
        } else if (selector === 'send') {
          ctx.sent.push({ url: page.currentUrl, message: page.draft });
          if (!ctx.neverReply) ctx.chats.get(page.currentUrl).replies.push(`작업 결과 ${ctx.sent.length}`);
        } else throw Error('잘못된 버튼');
      }
    };
    return result;
  }
}

test('구성 오류: 브랜치 수, URL, 메시지 최소치 검사', () => {
  const { cfg } = fixture();
  assert.doesNotThrow(() => validateConfig(cfg));
  assert.throws(() => validateConfig({ ...cfg, branches: cfg.branches.slice(0, 3) }), /4개/);
  assert.throws(() => validateConfig({ ...cfg, maxMessagesPerChat: 1 }), /최소 2/);
  assert.throws(() => validateConfig({ ...cfg, branches: cfg.branches.map(b => ({ ...b, projectUrl: 'https://evil.test' })) }), /허용되지 않은/);
});

test('네 세션 동시 실행, 첫 인사→인계→새 채팅 인사를 각각 수행', async () => {
  const f = fixture({ turns: 3, rollover: 2 });
  validateConfig(f.cfg);
  await f.runner.run();
  assert.equal(f.context.sent.length, 12);
  assert.equal(f.context.created.length, 8);
  for (const b of f.cfg.branches) {
    const sent = f.context.sent.filter(x => x.message === b.introMessage || x.message === b.handoffMessage);
    assert.deepEqual(sent.map(x => x.message), [b.introMessage, b.handoffMessage, b.introMessage]);
    const record = f.state.get(b.name);
    assert.equal(record.messages, 1);
    assert.equal(record.phase, 'handoff');
    assert.equal(record.paused, false);
    assert.equal(record.pending, null);
  }
  assert.ok(f.context.pages.every(p => p.closed));
});

test('재실행 후 각 세션은 마지막 대화에서 후속 지시만 보냄', async () => {
  const f = fixture({ turns: 2, rollover: 6 });
  await f.runner.run();
  assert.equal(f.context.created.length, 4);
  const persistentState = new FileState(path.join(f.dir, 'state.json'));
  const cfg = { ...f.cfg, maxTurnsPerBranch: 1 };
  await new SessionRunner({ cfg, context: f.context, state: persistentState, log: () => {} }).run();
  assert.equal(f.context.created.length, 4);
  assert.deepEqual(f.context.sent.slice(8).map(x => x.message).sort(), cfg.branches.map(b => b.followupMessage).sort());
  assert.ok(cfg.branches.every(b => persistentState.get(b.name).messages === 3));
});

test('응답 타임아웃 시 정지하고 재시작 후에도 중복 전송하지 않음', async () => {
  const f = fixture({ turns: 1, neverReply: true });
  await f.runner.run();
  assert.equal(f.context.sent.length, 4);
  assert.ok(f.cfg.branches.every(b => f.state.get(b.name).paused && f.state.get(b.name).pending));
  await f.runner.run();
  assert.equal(f.context.sent.length, 4);
});

test('dry run은 실제 채팅을 생성하거나 지시를 보내지 않음', async () => {
  const f = fixture({ dryRun: true });
  await f.runner.run();
  assert.equal(f.context.pages.length, 0);
  assert.equal(f.context.sent.length, 0);
});