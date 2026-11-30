import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileState, SessionRunner, isConversationLimitMessage } from '../src/orchestrator.js';

function setup({ missingMenu = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-rollover-'));
  const state = new FileState(path.join(dir, 'state.json'));
  const chat = { oldUrl: 'https://chatgpt.com/c/exhausted', replies: new Map(), created: 0, removals: 0, sent: [] };
  const cfg = {
    allowedHosts: ['chatgpt.com'], dryRun: false, pollMs: 5, stableMs: 12, responseTimeoutMs: 1000,
    betweenMessagesMs: 0, maxTurnsPerBranch: 2, maxMessagesPerChat: 0,
    selectors: {
      projectNewChat:'new', composer:'editor', sendButton:'send', stopButton:'stop',
      assistantMessage:'assistant', lengthLimitNotice:'limit',
      conversationOptions:'options', removeFromProject: 'remove'
    },
    branches:[1,2,3,4].map(i=>({
      name:'브랜치'+i,projectUrl:'https://chatgpt.com/g/g-p-example/project',
      introMessage:'브랜치'+i,handoffMessage:'이전 작업을 이어서 수행',followupMessage:'진행'
    }))
  };
  const context = { async newPage() {
    const page = {
      at:'about:blank', draft:'',
      url() { return this.at; },
      async goto(url) { this.at=url; },
      async close() { this.closed=true; },
      locator(selector) {
        const loc = {
          first() { return loc; }, last() { return loc; },
          async waitFor() { if (missingMenu && selector==='options') throw Error('대화 메뉴를 찾지 못했습니다'); },
          async allTextContents() { return selector==='limit' && page.at===chat.oldUrl ? ['이 대화가 최대 길이에 도달했습니다.'] : []; },
          async innerText() { return selector==='assistant' ? (chat.replies.get(page.at) || []).at(-1) || '' : ''; },
          async isVisible() { return false; },
          async count() { return selector==='assistant' ? (chat.replies.get(page.at)||[]).length : 0; },
          async fill(value) { if(selector!=='editor')throw Error('wrong editor');page.draft=value; },
          async click() {
            if (selector==='options') return;
            if (selector==='remove') {chat.removals++; return;}
            if (selector==='new') {chat.created++;page.at='https://chatgpt.com/c/new-'+chat.created;chat.replies.set(page.at,[]);return;}
            if (selector==='send') {chat.sent.push({url:page.at,text:page.draft});chat.replies.get(page.at).push('완료: '+page.draft);return;}
            throw Error('unexpected selector '+selector);
          }
        };
        return loc;
      }
    };
    return page;
  }};
  const runner = new SessionRunner({ cfg, context, state, sleepFn: async ms=>new Promise(r=>setTimeout(r,ms)),log:()=>{} });
  return { cfg, runner, state, chat, dir };
}

test('한국어와 영어의 대화 길이 한도만 감지', () => {
  assert.ok(isConversationLimitMessage('이 대화가 최대 길이에 도달했습니다.'));
  assert.ok(isConversationLimitMessage("This conversation has reached its maximum length."));
  assert.equal(isConversationLimitMessage('오늘은 컴포넌트를 분리하고 CI를 통과했습니다.'),false);
});

test('길이 한도 대화 제거 후 같은 프로젝트의 브랜치4로 재시작하고 인계', async () => {
  const f=setup();
  const record=f.state.get('브랜치4');
  record.url=f.chat.oldUrl;
  record.phase='followup';
  record.messages=47;
  f.state.save();
  await f.runner.runBranch(f.cfg.branches[3]);
  assert.equal(f.chat.removals,1);
  assert.equal(f.chat.created,1);
  assert.deepEqual(f.chat.sent.map(x=>x.text),['브랜치4','이전 작업을 이어서 수행']);
  assert.equal(f.state.get('브랜치4').removedChats.length,1);
  assert.equal(f.state.get('브랜치4').phase,'followup');
  assert.equal(f.state.get('브랜치4').paused,false);
  fs.rmSync(f.dir,{force:true,recursive:true});
});

test('프로젝트에서 제거 메뉴가 없으면 기존 대화를 보존하고 정지',async()=>{
  const f=setup({missingMenu:true});
  const record=f.state.get('브랜치4');
  record.url=f.chat.oldUrl; record.messages=70; f.state.save();
  await f.runner.runBranch(f.cfg.branches[3]);
  assert.equal(f.chat.removals,0);
  assert.equal(f.chat.created,0);
  assert.equal(f.state.get('브랜치4').url,f.chat.oldUrl);
  assert.equal(f.state.get('브랜치4').paused,true);
  fs.rmSync(f.dir,{force:true,recursive:true});
});
