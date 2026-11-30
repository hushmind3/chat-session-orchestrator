# Chat Session Orchestrator 💻

맥에서 **같은 ChatGPT 프로젝트 안의 브랜치1~브랜치4 채팅을 동시에 관리**하는 로컬 Playwright 매크로입니다. 별도 LLM API가 필요 없습니다.

## 실행 동작

1. 네 브랜치 각각 프로젝트의 전용 **새 채팅** 버튼으로 시작합니다. 전역 새 채팅 버튼은 누르지 않습니다.
2. 첫 메시지는 `브랜치1` 등 **역할 이름만** 전송하고 답변을 기다립니다.
3. 이어서 공통 지시문/최신 GitHub 커밋/HANDOFF.md 기반 **작업 인계 메시지**를 전송하고 답변을 기다립니다.
4. 그 뒤 완료를 감지할 때마다 후속 점검·수정 지시를 전송합니다. **네 브랜치는 각각 독립된 탭에서 동시에 실행**됩니다.
5. 설정된 채팅당 메시지 수에 도달하면 해당 프로젝트에서 새 채팅을 만들어 2단계 인계를 반복합니다.
6. 세션 URL, 진행 단계와 메시지 수를 로컬에 저장합니다. 전송 중 중단 또는 오류 시 해당 세션을 멈춰 **중복 전송을 방지**합니다.

## macOS 설치

Node.js 20 이상을 설치한 다음:

```bash
git clone https://github.com/hushmind3/chat-session-orchestrator.git
cd chat-session-orchestrator
npm install
npx playwright install chromium
cp config.example.json config.json
```

`config.json`에서 네 항목의 `projectUrl`을 **본인이 쓰는 ChatGPT 프로젝트 URL**로 변경하세요. 동일 프로젝트면 네 항목의 주소가 같아도 됩니다. 같은 파일의 `selectors.projectNewChat`은 반드시 **프로젝트 전용 새 채팅 버튼만** 가리켜야 합니다. 웹 UI에 맞춰 직접 검증해야 합니다.

첫 로그인 (별도 브라우저 프로필에 저장):

```bash
npm start -- --login
```

브라우저에서 로그인한 다음 터미널에서 Enter를 누르세요.

```bash
npm start
```

최초에는 `dryRun: true`라 전송하지 않습니다. 실제 자동화를 시작하려면 `config.json`의 `dryRun`을 `false`로 바꾸세요. `maxTurnsPerBranch: 0`은 계속 실행, 양수는 브랜치당 전송할 메시지 수입니다. `maxMessagesPerChat`은 새 채팅으로 넘어갈 기준입니다. `Ctrl+C`로 종료합니다.

## 현재 검증 범위

`npm run check`와 `npm test`로 로직을 검사합니다. `npm run test:e2e`는 실제 Chromium 브라우저를 열되 **로컬 모의 ChatGPT 프로젝트 페이지**를 조작하여 네 브랜치 전송·인계·새 채팅을 확인합니다.

**실제 ChatGPT 웹 UI에서의 로그인, 새 채팅 버튼, 완료 감지, 프로젝트 소속 여부는 아직 직접 검증하지 못했습니다.** ChatGPT 웹 UI는 변경될 수 있어 선택자 수정이 필요할 수 있습니다. 이 저장소는 비공식 자동화 프로그램이며 공식 ChatGPT API가 아닙니다.

## 안전/상태

- `state/session-state.json`은 현재 진행 중인 세션 상태입니다. `pending`이나 `paused`가 남은 브랜치는 자동 재전송하지 않습니다. 브라우저에서 마지막 메시지와 결과를 직접 확인한 다음 상태를 처리해야 합니다.
- 인증 프로필 `.playwright-profile/`, 상태 폴더 `state/`, 개인 설정 `config.json`은 Git에서 제외됩니다. 공개 저장소에 업로드하지 마세요.
- GitHub 작업 인계 문서 및 실제 코드 수정·커밋은 **채팅 세션 속 AI가 수행하도록 지시**합니다. 매크로 자체가 저장소를 수정하거나 CI를 실행하는 것은 아닙니다.
- 모델 사용량 제한이나 로그인 문제는 우회하지 않습니다. 해당 세션에서 문제가 발생하면 자동화를 멈추고 사용자가 확인해야 합니다.