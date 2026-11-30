const invoke = window.__TAURI__?.core?.invoke;
const $ = (id) => document.getElementById(id);
let cfg = null;
let busy = false;
const setError = (message) => {
  $('error').hidden = !message;
  $('error').textContent = message || '';
};
const setBusy = (value) => {
  busy = value;
  ['loginBtn', 'startBtn', 'stopBtn', 'saveBtn'].forEach(id => { $(id).disabled = value; });
};
function drawConfig(c) {
  cfg = c;
  $('projectUrl').value = c.branches?.[0]?.projectUrl?.includes('REPLACE_ME') ? '' : (c.branches?.[0]?.projectUrl || '');
  $('maxMessages').value = c.maxMessagesPerChat ?? 0;
  $('maxTurns').value = c.maxTurnsPerBranch ?? 12;
  $('autoSend').checked = !c.dryRun;
  $('followupMessage').value = c.branches?.[0]?.followupMessage || '';
}
function getConfigFromForm() {
  const value = structuredClone(cfg);
  const projectUrl = $('projectUrl').value.trim();
  if (!/^https:\/\/chatgpt\.com\/g\/[^\s]+/.test(projectUrl)) throw Error('ChatGPT 프로젝트 URL을 입력하세요.');
  const maxMessagesPerChat = Number($('maxMessages').value);
  const maxTurnsPerBranch = Number($('maxTurns').value);
  if (!Number.isInteger(maxMessagesPerChat) || (maxMessagesPerChat !== 0 && maxMessagesPerChat < 2)) throw Error('메시지 기준 교체는 0 또는 2 이상이어야 합니다.');
  if (!Number.isInteger(maxTurnsPerBranch) || maxTurnsPerBranch < 0) throw Error('반복 횟수는 0 이상 정수여야 합니다.');
  value.maxMessagesPerChat = maxMessagesPerChat;
  value.maxTurnsPerBranch = maxTurnsPerBranch;
  value.dryRun = !$('autoSend').checked;
  value.branches.forEach((branch) => {
    branch.projectUrl = projectUrl;
    branch.followupMessage = $('followupMessage').value.trim();
  });
  if (!value.branches[0].followupMessage) throw Error('공통 후속 지시문을 입력하세요.');
  return value;
}
async function save() {
  const next = getConfigFromForm();
  await invoke('save_config', { config: next });
  cfg = next;
  $('saveHint').textContent = '저장되었습니다. 앱을 닫아도 설정이 유지됩니다.';
}
async function attempt(callback) {
  if (!invoke) { setError('Tauri 앱 안에서 실행해야 합니다.'); return; }
  setError('');
  setBusy(true);
  try { await callback(); } catch (error) { setError(String(error)); }
  finally { setBusy(false); await refreshStatus(); }
}
async function refreshStatus() {
  if (!invoke) return;
  try {
    const status = await invoke('get_status');
    const running = !!status.running;
    $('statusPill').classList.toggle('live', running);
    $('statusText').textContent = running ? '실행 중' : '정지됨';
    $('startBtn').disabled = busy || running;
    $('loginBtn').disabled = busy || running;
    $('stopBtn').disabled = busy || !running;
    $('saveBtn').disabled = busy || running;
    const cards = $('branches');
    cards.replaceChildren();
    for (let i = 0; i < 4; i++) {
      const name = `브랜치${i + 1}`;
      const rec = status.sessions?.[name] || {};
      const card = document.createElement('article');
      card.className = `branch${rec.paused ? ' paused' : ''}`;
      const top = document.createElement('div');
      top.className = 'branchTop';
      const title = document.createElement('strong'); title.className = 'branchName'; title.textContent = name;
      const badge = document.createElement('span'); badge.className = 'branchBadge'; badge.textContent = rec.paused ? '중단됨' : running ? '관리 중' : '대기';
      top.append(title,badge);
      const meta = document.createElement('div'); meta.className = 'branchMeta';
      const lines = [`진행: ${rec.phase || '시작 전'}`, `전송 횟수: ${rec.messages || 0}`, rec.pending ? '이전 요청 확인 필요' : '요청 대기'];
      lines.forEach((line) => { const el=document.createElement('div');el.textContent=line;meta.appendChild(el); });
      if (rec.error) {const el=document.createElement('div');el.textContent = rec.error;meta.appendChild(el);}
      card.append(top,meta); cards.appendChild(card);
    }
    $('log').textContent = status.log || '아직 실행 기록이 없습니다.';
  } catch(error) { setError(String(error)); }
}
$('saveBtn').addEventListener('click', () => attempt(save));
$('startBtn').addEventListener('click', () => attempt(async () => { await save(); await invoke('start_automation',{login:false}); }));
$('loginBtn').addEventListener('click', () => attempt(async () => { await invoke('start_automation',{login:true}); }));
$('stopBtn').addEventListener('click', () => attempt(async () => { await invoke('stop_automation'); }));
(async () => {
  if (!invoke) { setError('이 화면은 Tauri 데스크톱 앱에서만 제어할 수 있습니다.'); return; }
  try { drawConfig(await invoke('load_config')); await refreshStatus(); setInterval(refreshStatus, 1500); }
  catch(error) { setError(String(error)); }
})();