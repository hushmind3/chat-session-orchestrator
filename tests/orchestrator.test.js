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
      stopButton: 'stop', assistantMessage: 'assistant', loginRequiredIndicator: 'login-indicator'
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
    this.chats = new Map(); this.sent = []; this.created = []; this.pages = []; this.links = [];
    this.neverReply = neverReply;
  }
  async newPage() { const page = new FakePage(this); this.pages.push(page); return page; }
}
class FakePage {
  constructor(context) { this.ctx = context; this.currentUrl = 'about:blank'; this.draft = ''; }
  url() { return this.currentUrl; }
  async goto(url) {
    if (this.ctx.failNavigationOnce && url.includes('/g/project')) { this.ctx.failNavigationOnce = false; throw Error('temporary network failure'); }
    this.currentUrl = this.ctx.redirectToLogin && url.includes('/g/project') ? 'https://chatgpt.com/auth/login' : url;
    if (this.currentUrl.includes('/c/') && !this.ctx.chats.has(url)) throw Error('대화가 없습니다');
  }
  async close() { this.closed = true; }
  locator(selector) {
    const page = this;
    const ctx = this.ctx;
    const result = {
      first() { return result; }, last() { return result; },
      async waitFor() { return; },
      async isVisible() {
        if (selector === 'composer') return ctx.composerVisible ?? true;
        return selector === 'login-indicator' || (typeof selector === 'string' && selector.includes("/auth/login")) ? !!ctx.loginIndicatorVisible : selector !== 'stop';
      },
      async isEnabled() { return true; },
      async count() {
        return selector === 'assistant' ? (ctx.chats.get(page.currentUrl)?.replies.length ?? 0)
          : selector.includes('a[href') ? ctx.links.length : 1;
      },
      async evaluateAll() { return selector === 'project-chat-link' ? ctx.links : selector === 'button, a, [role="button"]' ? !!ctx.loginActionVisible : []; },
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

test('프로젝트에서 브랜치 이름이 있는 기존 대화를 찾아 이어서 사용', async () => {
  const f = fixture({ turns: 1, rollover: 0 });
  f.cfg.selectors.projectConversationLink = 'project-chat-link';
  f.cfg.selectors.showMoreConversations = null;
  const oldUrl = 'https://chatgpt.com/g/project/c/existing-branch4';
  f.context.chats.set(oldUrl, { replies: ['이전 브랜치4 작업 결과'] });
  f.context.links.push({ href: oldUrl, title: '브랜치4 개발 완료' });
  await f.runner.runBranch(f.cfg.branches[3]);
  assert.equal(f.context.created.length, 0);
  assert.equal(f.context.sent.length, 1);
  assert.equal(f.context.sent[0].message, f.cfg.branches[3].handoffMessage);
  assert.equal(f.state.get('브랜치4').url, oldUrl);
});

test('보내기 전 일시 네트워크 오류는 대화 중복 없이 자동 재시도', async () => {
  const f = fixture({ turns: 1, rollover: 0 });
  f.context.failNavigationOnce = true;
  f.runner.sleep = async () => {};
  await f.runner.runBranch(f.cfg.branches[0]);
  assert.equal(f.context.created.length, 1);
  assert.equal(f.context.sent.length, 1);
  assert.equal(f.state.get('브랜치1').paused, false);
  assert.equal(f.state.get('브랜치1').retryCount, 0);
});

test('로그인 페이지면 지시를 보내지 않고 로그인 대기로 재시도', async () => {
  const f = fixture({ turns: 1, rollover: 0 });
  f.context.redirectToLogin = true;
  f.runner.sleep = async () => { f.runner.stopping = true; };
  await f.runner.runBranch(f.cfg.branches[0]);
  assert.equal(f.context.sent.length, 0);
  assert.equal(f.state.get('브랜치1').paused, false);
  assert.equal(f.state.get('브랜치1').retryCount, 1);
  assert.match(f.logs.at(-1), /ChatGPT 로그인 대기 중/);
});

test('URL이 프로젝트 주소에 남아 있어도 로그인 버튼이 보이면 지시를 보내지 않음', async () => {
  const f = fixture({ turns: 1, rollover: 0 });
  delete f.cfg.selectors.loginRequiredIndicator;
  f.context.loginActionVisible = true;
  f.context.composerVisible = false;
  f.runner.sleep = async () => { f.runner.stopping = true; };
  await f.runner.runBranch(f.cfg.branches[0]);
  assert.equal(f.context.sent.length, 0);
  assert.equal(f.state.get('브랜치1').paused, false);
  assert.match(f.logs.at(-1), /ChatGPT 로그인 대기 중/);
});

test('로그인 CTA가 잠깐 보여도 프로젝트 대화 목록이 있으면 로그인 상태로 판단', async () => {
  const f = fixture();
  f.context.loginActionVisible = true;
  f.context.loginIndicatorVisible = true;
  f.context.composerVisible = false;
  f.context.links = [{ title: '브랜치3 실행 신뢰성 개선', href: 'https://chatgpt.com/g/g-p-project/c/123' }];
  const page = await f.context.newPage();
  page.currentUrl = 'https://chatgpt.com/g/g-p-project/project';
  await assert.doesNotReject(() => f.runner.requireLoginIfNeeded(page));
});
