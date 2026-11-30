import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const configFile = process.env.ORCHESTRATOR_CONFIG || path.join(root, 'config.json');
if (!fs.existsSync(configFile)) {
  console.error('config.json이 없습니다. config.example.json을 복사하고 프로젝트 URL을 설정하세요.');
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(configFile, 'utf8'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
const stateFile = path.join(stateDir, 'session-state.json');
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n');
const sel = cfg.selectors;
let stopping = false;
process.on('SIGINT', () => { stopping = true; console.log('중지 요청: 현재 단계 이후 종료'); });
const log = (branch, message) => console.log(`[${new Date().toLocaleString('ko-KR')}] [${branch}] ${message}`);

function configured(branch) {
  if (!branch.projectUrl || branch.projectUrl.includes('REPLACE_ME')) {
    throw Error(`${branch.name}: projectUrl을 실제 ChatGPT 프로젝트 URL로 설정하세요.`);
  }
}
async function waitForComposer(page) {
  const editor = page.locator(sel.composer).first();
  await editor.waitFor({ state: 'visible', timeout: 60000 });
  return editor;
}
async function messageCount(page) {
  return page.locator(sel.assistantMessage).count();
}
async function sendMessage(page, message, branchName) {
  const editor = await waitForComposer(page);
  if (cfg.dryRun) {
    log(branchName, `DRY RUN: 전송 생략 — ${message.slice(0, 100)}`);
    return false;
  }
  await editor.fill(message);
  const send = page.locator(sel.sendButton).first();
  await send.waitFor({ state: 'visible', timeout: 10000 });
  await send.click();
  return true;
}
async function awaitReply(page, previousCount, branchName) {
  const deadline = Date.now() + cfg.responseTimeoutMs;
  let lastText = '';
  let stableSince = 0;
  let sawGenerating = false;
  while (!stopping && Date.now() < deadline) {
    await sleep(cfg.pollMs);
    const stopVisible = await page.locator(sel.stopButton).first().isVisible().catch(() => false);
    if (stopVisible) { sawGenerating = true; stableSince = 0; continue; }
    const count = await messageCount(page);
    if (count <= previousCount) continue;
    const current = (await page.locator(sel.assistantMessage).last().innerText().catch(() => '')).trim();
    if (!current) continue;
    if (current !== lastText) { lastText = current; stableSince = Date.now(); continue; }
    if (stableSince && Date.now() - stableSince >= cfg.stableMs) {
      log(branchName, `응답 완료 추정 (생성 버튼 관측: ${sawGenerating}, ${current.length}자)`);
      return current;
    }
  }
  throw Error(`${branchName}: 응답 완료를 확인하지 못했습니다. 중복 전송 방지를 위해 해당 브랜치를 일시 정지합니다.`);
}
async function createProjectChat(page, branch) {
  await page.goto(branch.projectUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const newChat = page.locator(sel.newChat).first();
  await newChat.waitFor({ state: 'visible', timeout: 30000 });
  await newChat.click();
  await waitForComposer(page);
  log(branch.name, '프로젝트 내 새 채팅 열기 완료');
}
async function runBranch(context, branch) {
  configured(branch);
  const record = state[branch.name] ||= { url: null, messages: 0, paused: false };
  if (record.paused) { log(branch.name, '일시 정지 상태 — 건너뜀'); return; }
  const page = await context.newPage();
  try {
    const rollover = !record.url || record.messages >= cfg.maxMessagesPerChat;
    if (rollover) {
      await createProjectChat(page, branch);
      record.messages = 0;
    } else {
      await page.goto(record.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await waitForComposer(page);
    }
    const message = rollover
      ? (record.url ? branch.rolloverMessage : branch.initialMessage)
      : branch.followupMessage;
    const before = await messageCount(page);
    if (await sendMessage(page, message, branch.name)) {
      // Persist URL immediately after navigation so interruptions can be diagnosed.
      record.url = page.url();
      save();
      await awaitReply(page, before, branch.name);
      record.url = page.url();
      record.messages++;
      record.lastSuccess = new Date().toISOString();
    }
    save();
  } catch (err) {
    record.paused = true;
    record.error = String(err.message || err);
    save();
    log(branch.name, `일시 정지: ${record.error}`);
  } finally {
    await page.close();
  }
}

if (!Array.isArray(cfg.branches) || cfg.branches.length !== 4) throw Error('branches에 네 개의 세션을 설정하세요.');
const context = await chromium.launchPersistentContext(path.resolve(root, cfg.browser.userDataDir), {
  headless: cfg.browser.headless === true,
  viewport: { width: 1360, height: 900 }
});
try {
  for (let cycle = 1; cycle <= cfg.maxCycles && !stopping; cycle++) {
    console.log(`=== 순환 ${cycle}/${cfg.maxCycles} ===`);
    for (const branch of cfg.branches) {
      if (stopping) break;
      await runBranch(context, branch);
      await sleep(cfg.betweenBranchesMs);
    }
  }
} finally {
  save();
  await context.close();
}
