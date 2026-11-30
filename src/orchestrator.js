import fs from 'node:fs';
import path from 'node:path';

export const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
export class ConversationLimitError extends Error {
  constructor() { super('ChatGPT 대화 길이 한도 도달'); this.name = 'ConversationLimitError'; }
}
export class LoginRequiredError extends Error {
  constructor() { super('브라우저에서 ChatGPT 로그인이 필요합니다. 로그인하면 자동으로 이어서 재시도합니다.'); this.name = 'LoginRequiredError'; }
}
export class BrowserChallengeError extends Error {
  constructor() { super('ChatGPT 웹사이트 보안 확인이 필요합니다. 브라우저에서 확인을 마치면 자동으로 이어서 진행합니다.'); this.name = 'BrowserChallengeError'; }
}
const CHALLENGE_TITLE = /just a moment|잠시만 기다리십시오|checking your browser|verify you are human/i;
export function isConversationLimitMessage(text = '') {
  const value = String(text).trim().slice(0, 500);
  return /(?:대화|채팅).{0,36}(?:최대 길이|길이 제한|길이 한도)|(?:최대 길이|길이 제한|길이 한도).{0,36}(?:도달|초과|대화|채팅)|(?:conversation).{0,64}(?:maximum length|length limit)|(?:maximum length|length limit).{0,64}(?:conversation)/i.test(value);
}
const hostOf = (url) => new URL(url).hostname;
const DEFAULT_LOGIN_INDICATOR = "a[href*='/auth/login'], a[href*='/log-in'], button:has-text('Log in'), button:has-text('Sign up'), button:has-text('로그인'), button:has-text('가입')";

export function validateConfig(cfg) {
  if (!Array.isArray(cfg.branches) || cfg.branches.length !== 4) throw Error('branches 항목이 정확히 4개여야 합니다.');
  if (new Set(cfg.branches.map(x => x.name)).size !== 4) throw Error('브랜치 이름이 중복되었습니다.');
  if (!cfg.selectors?.projectNewChat || !cfg.selectors?.composer || !cfg.selectors?.sendButton || !cfg.selectors?.assistantMessage) throw Error('필수 selectors 설정이 없습니다.');
  if (!Number.isInteger(cfg.maxMessagesPerChat) || (cfg.maxMessagesPerChat !== 0 && cfg.maxMessagesPerChat < 2)) throw Error('maxMessagesPerChat은 0(제한 없음) 또는 최소 2입니다.');
  if (!Number.isInteger(cfg.maxTurnsPerBranch) || cfg.maxTurnsPerBranch < 0) throw Error('maxTurnsPerBranch는 0 이상 정수입니다.');
  if (cfg.retryDelayMs !== undefined && (!Number.isInteger(cfg.retryDelayMs) || cfg.retryDelayMs < 1000)) throw Error('retryDelayMs는 1000 이상 정수입니다.');
  const hosts = cfg.allowedHosts ?? ['chatgpt.com'];
  for (const branch of cfg.branches) {
    if (!branch.projectUrl || branch.projectUrl.includes('REPLACE_ME')) throw Error(`${branch.name}: 실제 프로젝트 URL을 입력하세요.`);
    const url = new URL(branch.projectUrl);
    if (!['https:', 'http:'].includes(url.protocol) || !hosts.includes(url.hostname)) throw Error(`${branch.name}: 허용되지 않은 프로젝트 URL입니다.`);
    if (!branch.followupMessage || !branch.handoffMessage) throw Error(`${branch.name}: 지시문이 없습니다.`);
  }
}

export class FileState {
  constructor(filename) {
    this.filename = filename;
    this.data = fs.existsSync(filename) ? JSON.parse(fs.readFileSync(filename, 'utf8')) : {};
  }
  get(name) { return this.data[name] ||= { url: null, messages: 0, phase: 'intro', paused: false, pending: null }; }
  save() {
    fs.mkdirSync(path.dirname(this.filename), { recursive: true });
    const tmp = `${this.filename}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.filename);
  }
}

function validateHost(url, cfg) {
  if (!(cfg.allowedHosts ?? ['chatgpt.com']).includes(hostOf(url))) throw Error(`예상하지 못한 페이지로 이동했습니다: ${url}`);
}

export class SessionRunner {
  constructor({ cfg, context, state, log = console.log, sleepFn = sleep, now = Date.now }) {
    this.cfg = cfg; this.context = context; this.state = state;
    this.log = log; this.sleep = sleepFn; this.now = now;
    this.stopping = false;
    this.challengeWait = null;
  }
  say(branch, message) { this.log(`[${branch.name}] ${message}`); }
  async composer(page) {
    const editor = page.locator(this.cfg.selectors.composer).first();
    await editor.waitFor({ state: 'visible', timeout: 30000 });
    return editor;
  }
  async requireLoginIfNeeded(page) {
    const url = new URL(page.url());
    if ((url.hostname === 'chatgpt.com' && /^\/(?:auth|login)(?:\/|$)/i.test(url.pathname))
      || (/(^|\.)openai\.com$/i.test(url.hostname) && /(?:auth|login|log-in|sign-in)/i.test(url.pathname))) {
      throw new LoginRequiredError();
    }
    let title = '';
    try { title = await page.title(); } catch { /* Test adapters may not expose the page title. */ }
    if (CHALLENGE_TITLE.test(title)) {
      throw new BrowserChallengeError();
    }
    let loginActionVisible = false;
    try {
      loginActionVisible = await page.locator('button, a, [role="button"]').evaluateAll(nodes => nodes.some(node => {
        const style = window.getComputedStyle(node);
        const visible = style.display !== 'none' && style.visibility !== 'hidden' && node.getClientRects().length > 0;
        const label = [node.innerText, node.getAttribute('aria-label'), node.getAttribute('title')].filter(Boolean).join(' ');
        return visible && /log\s*in|sign\s*in|sign\s*up|로그인|가입/i.test(label);
      }));
    } catch { /* Non-DOM test adapters may not expose evaluateAll. */ }
    let authenticatedUiEvidence = false;
    if (loginActionVisible) {
      // ChatGPT can briefly render sign-in controls while hydrating a logged-in
      // project page. Existing project conversations are stronger evidence of
      // an authenticated session than a transient CTA in the shared sidebar.
      const projectConversationCount = await page.locator('a[href*="/g/g-p-"][href*="/c/"], a[href*="/c/"]').count().catch(() => 0);
      const composerVisible = await page.locator(this.cfg.selectors.composer).first().isVisible().catch(() => false);
      authenticatedUiEvidence = projectConversationCount > 0 || composerVisible;
      if (!authenticatedUiEvidence) throw new LoginRequiredError();
    }
    // Existing app-data configs are intentionally preserved during upgrades,
    // so apply the default even when an older config has no such selector yet.
    const indicator = this.cfg.selectors.loginRequiredIndicator || DEFAULT_LOGIN_INDICATOR;
    if (!authenticatedUiEvidence && indicator && await page.locator(indicator).first().isVisible().catch(() => false)) {
      throw new LoginRequiredError();
    }
  }
  async waitForChallengeResolution(page, branch) {
    if (!this.challengeWait) {
      this.challengeWait = (async () => {
        this.say(branch, '웹사이트 보안 확인 대기 중. 확인 페이지를 유지합니다.');
        while (!this.stopping) {
          await this.sleep(2000);
          if (this.stopping) return false;
          try {
            if (!CHALLENGE_TITLE.test(await page.title())) return true;
          } catch { /* Keep waiting while the challenge tab is temporarily unavailable. */ }
        }
        return false;
      })().finally(() => { this.challengeWait = null; });
    }
    return this.challengeWait;
  }
  async openNewChat(page, branch, record) {
    await page.goto(branch.projectUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await this.requireLoginIfNeeded(page);
    validateHost(page.url(), this.cfg);
    const projectId = new URL(branch.projectUrl).pathname.match(/^\/g\/([^/]+)/)?.[1];
    const conversationSelector = this.cfg.selectors.projectConversationLink;
    let branchConversationCount = 0;
    if (projectId && conversationSelector) {
      const selector = this.cfg.selectors.showMoreConversations;
      if (selector) {
        const more = page.locator(selector).first();
        if (await more.isVisible().catch(() => false)) await more.click().catch(() => {});
      }
      const links = await page.locator(conversationSelector).evaluateAll(nodes => nodes.map(node => ({
        href: node.href || node.getAttribute('href') || '',
        title: (node.innerText || node.getAttribute('aria-label') || node.getAttribute('title') || '').trim()
      })));
      const prefix = `/g/${projectId}/c/`;
      const branchLinks = links.filter(item => item.title.includes(branch.name) && new URL(item.href, page.url()).pathname.startsWith(prefix));
      branchConversationCount = branchLinks.length;
      const match = branchLinks[0];
      if (match) {
        await page.goto(new URL(match.href, page.url()).href, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await this.requireLoginIfNeeded(page);
        validateHost(page.url(), this.cfg);
        record.url = page.url();
        record.messages = 0;
        record.phase = 'handoff';
        this.state.save();
        await this.composer(page);
        this.say(branch, `기존 프로젝트 대화 이어서 열기 (${match.title})`);
        return true;
      }
    }
    // Never use the global New Chat button. Only a verified project-scoped selector is accepted.
    const button = page.locator(this.cfg.selectors.projectNewChat).first();
    try {
      const deadline = this.now() + 15000;
      while (true) {
        try {
          await button.waitFor({ state: 'visible', timeout: 1000 });
          break;
        } catch (error) {
          await this.requireLoginIfNeeded(page);
          if (this.now() >= deadline) throw error;
        }
      }
    } catch (error) {
      // Authentication and Cloudflare challenges can appear after DOMContentLoaded.
      await this.requireLoginIfNeeded(page);
      let actions = [];
      try {
        actions = await page.locator('button, a, [role="button"]').evaluateAll(nodes => nodes
          .filter(node => {
            const style = window.getComputedStyle(node);
            return style.display !== 'none' && style.visibility !== 'hidden' && node.getClientRects().length > 0;
          })
          .map(node => [node.innerText, node.getAttribute('aria-label'), node.getAttribute('title')].filter(Boolean).join(' ').trim())
          .filter(label => /log\s*in|sign\s*in|sign\s*up|login|로그인|가입|new chat|새\s*채팅/i.test(label))
          .slice(0, 8));
      } catch { /* Keep diagnostics available to non-DOM test adapters. */ }
      let pageSummary = {};
      try {
        pageSummary = await page.evaluate(() => {
          const text = document.body?.innerText || '';
          return {
            title: document.title,
            ready: document.readyState,
            bodyChars: text.length,
            hasLoginText: /log\s*in|sign\s*in|sign\s*up|로그인|가입/i.test(text),
            hasProjectText: /project|프로젝트/i.test(text),
            hasNewChatText: /new chat|새\s*채팅/i.test(text),
            hasLoadingText: /loading|불러오는 중|로딩/i.test(text),
            hasNetworkErrorText: /network error|connection error|네트워크 오류|연결 오류/i.test(text),
            hasChallengeText: /captcha|cloudflare|verify you are human|사람인지 확인/i.test(text),
            anchorCount: document.querySelectorAll('a[href]').length,
            buttonCount: document.querySelectorAll('button,[role="button"]').length,
            hasComposer: !!document.querySelector('[contenteditable="true"], textarea')
          };
        });
      } catch { /* Keep diagnostics available to non-DOM test adapters. */ }
      const pagePath = new URL(page.url()).pathname;
      throw Error(`${error.message} (프로젝트 UI 확인: path=${pagePath}; 브랜치 대화 링크=${branchConversationCount}; 동작 버튼=${JSON.stringify(actions)}; 페이지 요약=${JSON.stringify(pageSummary)})`);
    }
    await button.click();
    validateHost(page.url(), this.cfg);
    if (!new URL(page.url()).pathname.includes('/c/')) throw Error('프로젝트 안의 새 대화 주소를 확인할 수 없습니다. 다른 채팅으로 이동하지 않았습니다.');
    record.url = page.url();
    record.messages = 0;
    record.phase = 'intro';
    this.state.save();
    await this.composer(page);
    validateHost(page.url(), this.cfg);
    this.say(branch, '프로젝트 전용 새 채팅 열기');
    return false;
  }
  async hasLengthLimit(page) {
    const { selectors: s } = this.cfg;
    if (s.lengthLimitNotice) {
      const texts = await page.locator(s.lengthLimitNotice).allTextContents().catch(() => []);
      if (texts.some(isConversationLimitMessage)) return true;
    }
    // Some ChatGPT variants render the limit in the last assistant bubble.
    const last = await page.locator(s.assistantMessage).last().innerText().catch(() => '');
    return last.length <= 320 && isConversationLimitMessage(last);
  }
  async removeExhaustedChat(page, branch, record) {
    if (!record.url) throw Error('제거할 이전 대화 주소가 없습니다.');
    const oldUrl = record.url;
    if (new URL(page.url()).pathname !== new URL(oldUrl).pathname) {
      await page.goto(oldUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    }
    validateHost(page.url(), this.cfg);
    if (!(await this.hasLengthLimit(page))) {
      throw Error('대화 길이 한도가 화면에 없어 프로젝트 제거를 중지했습니다.');
    }
    const { selectors: s } = this.cfg;
    if (!s.conversationOptions || !s.removeFromProject) {
      throw Error('대화 메뉴와 프로젝트에서 제거 선택자를 설정해야 합니다.');
    }
    const options = page.locator(s.conversationOptions).first();
    await options.waitFor({ state: 'visible', timeout: 12000 });
    await options.click();
    const remove = page.locator(s.removeFromProject).first();
    await remove.waitFor({ state: 'visible', timeout: 12000 });
    await remove.click();
    if (s.confirmRemoveFromProject) {
      const confirm = page.locator(s.confirmRemoveFromProject).first();
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
    }
    // This action is "remove from project", never delete the conversation.
    record.removedChats = [...(record.removedChats || []).slice(-19), { url: oldUrl, at: new Date().toISOString() }];
    record.url = null; record.messages = 0; record.phase = 'intro'; record.pending = null;
    this.state.save();
    this.say(branch, '길이 한도 채팅을 프로젝트에서 제거했습니다. 같은 프로젝트의 새 채팅으로 인계합니다.');
  }
  async waitReply(page, beforeCount, beforeLast, branch) {
    const { selectors: s } = this.cfg;
    const deadline = this.now() + this.cfg.responseTimeoutMs;
    let current = '', changedSince = 0, seenChange = false;
    while (!this.stopping && this.now() < deadline) {
      await this.sleep(this.cfg.pollMs);
      validateHost(page.url(), this.cfg);
      if (await this.hasLengthLimit(page)) throw new ConversationLimitError();
      const count = await page.locator(s.assistantMessage).count();
      if (!count) continue;
      const last = (await page.locator(s.assistantMessage).last().innerText().catch(() => '')).trim();
      const newAnswer = count > beforeCount || (last && last !== beforeLast);
      if (!newAnswer || !last) continue;
      const generating = s.stopButton ? await page.locator(s.stopButton).first().isVisible().catch(() => false) : false;
      if (last !== current) { current = last; changedSince = this.now(); seenChange = true; }
      if (!generating && seenChange && this.now() - changedSince >= this.cfg.stableMs) {
        this.say(branch, `답변 완료 감지 (${last.length}자)`);
        return last;
      }
    }
    throw Error('답변 완료가 확인되지 않았습니다. 중복 전송 방지를 위해 이 세션을 정지합니다.');
  }
  async dispatch(page, branch, record, message) {
    const s = this.cfg.selectors;
    const messages = page.locator(s.assistantMessage);
    const beforeCount = await messages.count();
    const beforeLast = beforeCount ? (await messages.last().innerText().catch(() => '')).trim() : '';
    // An interruption between saving pending and clicking Send is ambiguous: fail closed on restart.
    record.pending = { phase: record.phase, startedAt: new Date().toISOString() };
    this.state.save();
    const editor = await this.composer(page);
    await editor.fill(message);
    const send = page.locator(s.sendButton).first();
    await send.waitFor({ state: 'visible', timeout: 15000 });
    await send.click();
    record.url = page.url();
    validateHost(record.url, this.cfg);
    this.state.save();
    this.say(branch, `${record.phase} 지시 전송`);
    const reply = await this.waitReply(page, beforeCount, beforeLast, branch);
    record.url = page.url();
    record.messages += 1;
    record.phase = record.phase === 'intro' ? 'handoff' : 'followup';
    record.pending = null;
    record.lastSuccess = new Date().toISOString();
    record.lastReplyLength = reply.length;
    this.state.save();
  }
  async runBranch(branch, startupDelayMs = 0) {
    const record = this.state.get(branch.name);
    if (record.paused || record.pending) {
      this.say(branch, '일시 정지/미확인 전송 상태 — 재전송하지 않음');
      return;
    }
    if (this.cfg.dryRun) {
      this.say(branch, `DRY RUN: ${record.url ? '기존 채팅' : '프로젝트 내 새 채팅'} / 자동 전송 없음`);
      return;
    }
    if (startupDelayMs) await this.sleep(startupDelayMs);
    if (this.stopping) return;
    const page = await this.context.newPage();
    let turn = 0;
    try {
      while (!this.stopping && (this.cfg.maxTurnsPerBranch === 0 || turn < this.cfg.maxTurnsPerBranch)) {
        try {
          if (!record.url || (this.cfg.maxMessagesPerChat > 0 && record.messages >= this.cfg.maxMessagesPerChat)) {
            await this.openNewChat(page, branch, record);
          } else {
            await page.goto(record.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await this.requireLoginIfNeeded(page);
            validateHost(page.url(), this.cfg);
            if (await this.hasLengthLimit(page)) {
              await this.removeExhaustedChat(page, branch, record);
              continue;
            }
            await this.composer(page);
          }
          const message = record.phase === 'intro' ? (branch.introMessage || branch.name)
            : record.phase === 'handoff' ? branch.handoffMessage : branch.followupMessage;
          await this.dispatch(page, branch, record, message);
          turn++;
          record.retryCount = 0;
          record.error = null;
          this.state.save();
          if (!this.stopping && this.cfg.betweenMessagesMs) await this.sleep(this.cfg.betweenMessagesMs);
        } catch (err) {
          let failure = err;
          if (err instanceof ConversationLimitError) {
            try {
              await this.removeExhaustedChat(page, branch, record);
              continue;
            } catch (removeError) { failure = removeError; }
          }
          record.error = String(failure.message || failure);
          const unsafeToRetry = /대화 길이 한도가 화면에|프로젝트 제거|메뉴를 찾지 못했습니다|제거 선택자/.test(record.error);
          if (record.pending || unsafeToRetry) {
            record.paused = true;
            this.state.save();
            this.say(branch, `${record.pending ? '안전 정지: 전송 여부를 확인할 수 없어 중복 전송을 막았습니다.' : '안전 정지: 대화 교체 단계를 확인할 수 없습니다.'} (${record.error})`);
            break;
          }
          if (failure instanceof BrowserChallengeError) {
            record.paused = false;
            record.error = failure.message;
            this.state.save();
            if (await this.waitForChallengeResolution(page, branch)) {
              record.error = null;
              this.state.save();
              this.say(branch, '웹사이트 보안 확인 완료. 세션 작업을 재개합니다.');
              continue;
            }
            break;
          }
          record.paused = false;
          record.retryCount = (record.retryCount || 0) + 1;
          record.lastRetryAt = new Date().toISOString();
          this.state.save();
          const base = this.cfg.retryDelayMs || 15000;
          const waitingForLogin = failure instanceof LoginRequiredError;
          const delay = waitingForLogin ? 60000 : Math.min(base * (2 ** Math.min(record.retryCount - 1, 5)), 300000);
          this.say(branch, waitingForLogin
            ? `ChatGPT 로그인 대기 중. 브라우저에서 로그인하면 자동 재개합니다 (재시도 ${record.retryCount}회)`
            : `화면/네트워크 오류 후 ${Math.round(delay / 1000)}초 뒤 재시도 ${record.retryCount}회: ${record.error}`);
          if (!this.stopping) await this.sleep(delay);
        }
      }
    } finally {
      await page.close();
    }
  }
  async run() {
    // Avoid hitting ChatGPT's project page with four simultaneous cold loads,
    // which can trigger its human verification challenge for the whole session.
    await Promise.all(this.cfg.branches.map((branch, index) => this.runBranch(branch, index * 2000)));
  }
}
