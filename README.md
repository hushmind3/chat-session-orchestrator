# Chat Session Orchestrator

맥에서 **ChatGPT 프로젝트 내 4개 작업 세션을 번갈아 관리**하는 Playwright 기반 로컬 자동화 도구입니다. 별도 LLM API 호출은 하지 않습니다.

## 구현된 흐름

- 브랜치1 → 브랜치2 → 브랜치3 → 브랜치4 순차 실행
- 각 브랜치의 마지막 대화 URL과 메시지 수를 로컬 JSON에 저장
- ChatGPT 응답 영역의 텍스트 안정화와 생성 중지 버튼을 이용해 답변 완료 **추정**
- 기존 채팅에서 후속 지시문 자동 전송
- 지정 메시지 수를 넘기면 **같은 프로젝트**에서 새 채팅을 열고 GitHub 인계 문서 확인 지시
- 타임아웃·UI 오류 발생 시 **해당 브랜치만 정지**, 잘못된 중복 전송 방지
- `dryRun: true` 기본값으로 실제 전송 없이 초기 작동 확인

## 설치 (macOS)

Node.js 20 이상이 필요합니다.

```bash
git clone https://github.com/hushmind3/chat-session-orchestrator.git
cd chat-session-orchestrator
npm install
npx playwright install chromium
cp config.example.json config.json
npm start
```

처음 실행 전 `config.json`의 **각 projectUrl**을 실제 ChatGPT 프로젝트 주소로 교체하세요. 프로젝트가 같다면 네 항목 모두 같은 주소여도 됩니다. Chromium 창에서 직접 로그인한 후 다시 실행하면 로그인 상태가 `.playwright-profile/`에 저장됩니다. 모든 동작은 사용자의 컴퓨터에서 이루어집니다.

`dryRun: false`로 변경해야 자동 전송합니다. `maxCycles`는 4개 브랜치 전체를 도는 횟수이고, `maxMessagesPerChat`은 새 채팅 교체 기준입니다. 비상 정지는 Ctrl+C입니다.

**주의:** ChatGPT의 웹 UI는 변경될 수 있습니다. `selectors`는 현재 널리 쓰이는 표식을 기준으로 한 초기 설정이며, 실제 계정 화면에서 검증·조정해야 합니다. 답변 완료는 텍스트 안정화를 통한 추정으로, 내용이 완전히 검증됐다는 뜻이 아닙니다. 계정 한도·오류 메시지가 표시되면 자동 복구하지 않으며 수동 점검이 필요합니다. 새 채팅 버튼의 동작도 현재 UI에 맞춰 조정할 수 있습니다.

## 권장 공통 작업 인계

각 프로젝트의 공통 지시문에서 코딩 세션에 다음을 요구하세요.

1. 최신 GitHub 커밋과 `HANDOFF.md`를 확인
2. 하드코딩·컴포넌트 경계·프론트엔드 화면·테스트·CI 검사
3. 작업 변경을 커밋하고 미완료 항목과 다음 단계 기록

브랜치 이름은 ChatGPT 채팅의 **역할 이름**이며, 별도의 Git 브랜치를 자동 생성하지 않습니다.

## 개발 현황

**초기 구현입니다.** GitHub 인계 문서는 LLM 세션이 작성하도록 지시할 뿐 이 프로그램이 GitHub에 직접 커밋하지는 않습니다. ChatGPT 실제 화면에서의 E2E 검증은 아직 완료되지 않았습니다.
