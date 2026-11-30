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
const historyKey = 'fakeChatHistory';
const histories = () => JSON.parse(localStorage.getItem(historyKey) || '{}');
const save = x => localStorage.setItem(historyKey, JSON.stringify(x));
let current = location.pathname.startsWith('/c/') ? location.pathname.slice(3) : null;
function draw() {
  newButton.style.display = current ? 'none' : 'block';
  app.innerHTML = current ? '<section id="messages"></section><div id="compose"><div id="prompt-textarea" contenteditable="true"></div><button data-testid="send-button">전송</button></div>' : '';
  if (!current) return;
  const chats = histories(), lines = chats[current] || [];
  for (const line of lines) {
    const node=document.createElement('div'); node.setAttribute('data-message-author-role',line.role);node.textContent=line.text;
    document.querySelector('#messages').append(node);
  }
  document.querySelector('[data-testid="send-button"]').onclick = () => {
    const editor = document.querySelector('#prompt-textarea'); const draft=editor.textContent.trim(); if (!draft) return;
    const chats = histories(); chats[current] ||= []; chats[current].push({role:'user',text:draft}); save(chats);
    editor.textContent='';
    const node=document.createElement('div'); node.setAttribute('data-message-author-role','assistant');node.textContent='응답 생성 중';
    document.querySelector('#messages').append(node);
    const stop=document.createElement('button');stop.setAttribute('data-testid','stop-button'); stop.textContent='중지';app.append(stop);
    setTimeout(() => {
      node.textContent='작업 처리 완료: '+draft;
      const updated=histories();updated[current].push({role:'assistant',text:node.textContent});save(updated);
      stop.remove();
    }, 140);
  };
}
newButton.onclick = () => {
  current = String(Date.now())+'-'+Math.random().toString(36).slice(2,8);
  const histories2=histories(); histories2[current]=[]; save(histories2);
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
    const history=await p.evaluate(()=>JSON.parse(localStorage.getItem('fakeChatHistory')||'{}'));
    assert.equal(Object.keys(history).length,8);
    assert.equal(Object.values(history).flat().filter(x=>x.role==='user').length,12);
    await p.close();
  } finally {
    if(ctx) await ctx.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  }
});