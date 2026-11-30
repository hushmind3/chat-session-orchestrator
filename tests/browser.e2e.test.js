import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';
import { FileState, SessionRunner } from '../src/orchestrator.js';

const html = String.raw`<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>Fake Project</title></head><body>
<button data-testid="project-new-chat" id="project-button">프로젝트에서 새 채팅</button>
<div id="app"></div>
<script>
const app = document.querySelector('#app');
const newButton = document.querySelector('#project-button');
const getChat = id => JSON.parse(localStorage.getItem('fakeChat:'+id) || '[]');
const saveChat = (id,lines) => localStorage.setItem('fakeChat:'+id,JSON.stringify(lines));
let current = location.pathname.startsWith('/c/') ? location.pathname.slice(3) : null;
function draw() {
  newButton.style.display = current ? 'none' : 'block';
  app.innerHTML = current ? '<section id="messages"></section><div id="compose"><div id="prompt-textarea" contenteditable="true"></div><button data-testid="send-button">전송</button></div>' : '';
  if (!current) return;
  const lines = getChat(current);
  for (const line of lines) {
    const node=document.createElement('div'); node.setAttribute('data-message-author-role',line.role);node.textContent=line.text;
    document.querySelector('#messages').append(node);
  }
  document.querySelector('[data-testid="send-button"]').onclick = () => {
    const editor = document.querySelector('#prompt-textarea'); const draft=editor.textContent.trim(); if (!draft) return;
    const lines = getChat(current); lines.push({role:'user',text:draft}); saveChat(current,lines);
    editor.textContent='';
    const node=document.createElement('div'); node.setAttribute('data-message-author-role','assistant');node.textContent='응답 생성 중';
    document.querySelector('#messages').append(node);
    const stop=document.createElement('button');stop.setAttribute('data-testid','stop-button'); stop.textContent='중지';app.append(stop);
    setTimeout(() => {
      node.textContent='작업 처리 완료: '+draft;
      const updated=getChat(current);updated.push({role:'assistant',text:node.textContent});saveChat(current,updated);
      stop.remove();
    }, 140);
  };
}
newButton.onclick = () => {
  current = String(Date.now())+'-'+Math.random().toString(36).slice(2,8);
  saveChat(current,[]);
  history.pushState(null,'','/c/'+current);draw();
};
draw();
</script>
</body></html>`;

async function listen(server) {
  return await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
}

test('실제 Chromium에서 프로젝트 새 채팅, 네 탭 병렬, 답변 감지, 인계, 대화 교체', { timeout: 60000 }, async () => {
  const server = http.createServer((req,res) => { res.writeHead(200, {'content-type':'text/html; charset=utf-8'}); res.end(html); });
  await listen(server);
  const { port } = server.address();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'chat-session-browser-'));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(path.join(dir,'profile'),{ headless:true });
    ctx.on('page', page => page.on('pageerror', error => console.log('BROWSER PAGE ERROR:', error.message)));
    const cfg = {
      allowedHosts:['127.0.0.1'], dryRun:false, pollMs:40, stableMs:150, responseTimeoutMs:7000,
      betweenMessagesMs:0, maxTurnsPerBranch:3, maxMessagesPerChat:2,
      selectors:{projectNewChat:'button[data-testid="project-new-chat"]',composer:'#prompt-textarea',sendButton:'button[data-testid="send-button"]',stopButton:'button[data-testid="stop-button"]',assistantMessage:'[data-message-author-role="assistant"]'},
      branches:[1,2,3,4].map(i=>({name:'브랜치'+i,projectUrl:'http://127.0.0.1:'+port+'/g/project',introMessage:'브랜치'+i,handoffMessage:'HANDOFF'+i,followupMessage:'NEXT'+i}))
    };
    const state=new FileState(path.join(dir,'state.json'));
    const runner=new SessionRunner({cfg,context:ctx,state,log:line=>console.log("BROWSER TRACE",line)});
    await runner.run();
    for(const branch of cfg.branches){
      const record=state.get(branch.name);
      console.log("RECORD",branch.name,JSON.stringify(record));
      assert.equal(record.paused,false,record.error);
      assert.equal(record.messages,1);
      assert.equal(record.phase,'handoff');
      assert.match(record.url,/\/c\//);
    }
    const p=await ctx.newPage();await p.goto('http://127.0.0.1:'+port+'/g/project');
    const history=await p.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>k.startsWith('fakeChat:')).map(k=>[k,JSON.parse(localStorage.getItem(k))])));
    assert.equal(Object.keys(history).length,8);
    assert.equal(Object.values(history).flat().filter(x=>x.role==='user').length,12);
    await p.close();
  } finally {
    if(ctx) await ctx.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('실제 Chromium에서 로그인 버튼 감지 후 전송 없이 대기', { timeout: 30000 }, async () => {
  const server = http.createServer((req,res) => {
    res.writeHead(200, {'content-type':'text/html; charset=utf-8'});
    res.end('<!doctype html><html><body><a href="/auth/login">Log in</a><button>Sign up</button></body></html>');
  });
  await listen(server);
  const { port } = server.address();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'chat-session-login-'));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(path.join(dir,'profile'),{ headless:true });
    const cfg = {
      allowedHosts:['127.0.0.1'], dryRun:false, pollMs:20, stableMs:50, responseTimeoutMs:100,
      betweenMessagesMs:0, maxTurnsPerBranch:1, maxMessagesPerChat:0,
      selectors:{projectNewChat:'button[data-testid="project-new-chat"]',composer:'#prompt-textarea',sendButton:'button[data-testid="send-button"]',assistantMessage:'[data-message-author-role="assistant"]'},
      branches:[1,2,3,4].map(i=>({name:'브랜치'+i,projectUrl:'http://127.0.0.1:'+port+'/g/project',introMessage:'브랜치'+i,handoffMessage:'HANDOFF'+i,followupMessage:'NEXT'+i}))
    };
    const state=new FileState(path.join(dir,'state.json'));
    const logs=[];
    const runner=new SessionRunner({cfg,context:ctx,state,log:line=>logs.push(line),sleepFn:async()=>{runner.stopping=true;}});
    await runner.runBranch(cfg.branches[0]);
    assert.equal(state.get('브랜치1').pending,null);
    assert.equal(state.get('브랜치1').paused,false);
    assert.ok(logs.some(line=>line.includes('ChatGPT 로그인 대기 중')));
    assert.ok(!logs.some(line=>line.includes('지시 전송')));
  } finally {
    if(ctx) await ctx.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('Cloudflare 확인 중 페이지를 다시 탐색하지 않고 대기', { timeout: 30000 }, async () => {
  let requests = 0;
  const server = http.createServer((req,res) => {
    requests++;
    res.writeHead(200, {'content-type':'text/html; charset=utf-8'});
    res.end('<!doctype html><html><head><title>ChatGPT</title></head><body><script>setTimeout(()=>document.title="잠시만 기다리십시오…",1200)</script></body></html>');
  });
  await listen(server);
  const { port } = server.address();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'chat-session-challenge-'));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(path.join(dir,'profile'),{ headless:true });
    const cfg = {
      allowedHosts:['127.0.0.1'], dryRun:false, pollMs:20, stableMs:50, responseTimeoutMs:100,
      betweenMessagesMs:0, maxTurnsPerBranch:1, maxMessagesPerChat:0,
      selectors:{projectNewChat:'button[data-testid="project-new-chat"]',composer:'#prompt-textarea',sendButton:'button[data-testid="send-button"]',assistantMessage:'[data-message-author-role="assistant"]'},
      branches:[1,2,3,4].map(i=>({name:'브랜치'+i,projectUrl:'http://127.0.0.1:'+port+'/g/project',introMessage:'브랜치'+i,handoffMessage:'HANDOFF'+i,followupMessage:'NEXT'+i}))
    };
    const state=new FileState(path.join(dir,'state.json'));
    const logs=[];
    const runner=new SessionRunner({cfg,context:ctx,state,log:line=>logs.push(line),sleepFn:async ms=>{assert.equal(ms,2000);runner.stopping=true;}});
    await runner.runBranch(cfg.branches[0]);
    assert.equal(state.get('브랜치1').pending,null);
    assert.equal(state.get('브랜치1').paused,false);
    assert.equal(state.get('브랜치1').retryCount,undefined);
    assert.equal(requests,1,'challenge 대기 중 페이지를 다시 탐색하지 않아야 함');
    assert.ok(logs.some(line=>line.includes('Cloudflare 확인 대기 중')));
    assert.ok(!logs.some(line=>line.includes('지시 전송')));
  } finally {
    if(ctx) await ctx.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('Cloudflare 확인이 끝나면 같은 실행에서 프로젝트 작업을 재개', { timeout: 30000 }, async () => {
  let requests = 0;
  const server = http.createServer((req,res) => {
    requests++;
    res.writeHead(200, {'content-type':'text/html; charset=utf-8'});
    if (requests === 1) {
      res.end('<!doctype html><html><head><title>Just a moment...</title></head><body>challenge<script>setTimeout(()=>document.title="ChatGPT",1300)</script></body></html>');
    } else res.end(html);
  });
  await listen(server);
  const { port } = server.address();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'chat-session-challenge-resume-'));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(path.join(dir,'profile'),{ headless:true });
    const cfg = {
      allowedHosts:['127.0.0.1'], dryRun:false, pollMs:20, stableMs:50, responseTimeoutMs:5000,
      betweenMessagesMs:0, maxTurnsPerBranch:1, maxMessagesPerChat:0,
      selectors:{projectNewChat:'button[data-testid="project-new-chat"]',composer:'#prompt-textarea',sendButton:'button[data-testid="send-button"]',assistantMessage:'[data-message-author-role="assistant"]'},
      branches:[1,2,3,4].map(i=>({name:'브랜치'+i,projectUrl:'http://127.0.0.1:'+port+'/g/project',introMessage:'브랜치'+i,handoffMessage:'HANDOFF'+i,followupMessage:'NEXT'+i}))
    };
    const state=new FileState(path.join(dir,'state.json'));
    const logs=[];
    const runner=new SessionRunner({cfg,context:ctx,state,log:line=>logs.push(line)});
    await runner.runBranch(cfg.branches[0]);
    assert.equal(requests,2,'확인 화면 이후에만 프로젝트를 다시 열어야 함');
    assert.equal(state.get('브랜치1').messages,1);
    assert.equal(state.get('브랜치1').phase,'handoff');
    assert.ok(logs.some(line=>line.includes('Cloudflare 확인 완료')));
  } finally {
    if(ctx) await ctx.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
