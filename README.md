# Chat Session Orchestrator — ChatGPT 프로젝트 웹 채팅 매크로

이 앱은 DOMINION 코드나 저장소를 직접 조작하지 않습니다. **ChatGPT 웹의 한 프로젝트** 안에서 브랜치1~4 채팅을 조작하고, 각 채팅의 응답이 끝날 때 다음 지시문을 전송합니다.

## v0.3.2 흐름

1. Tauri 앱은 로그인된 Google Chrome에 연결해 ChatGPT를 조작합니다. 첫 연결에서 Chrome이 원격 디버깅 허용을 물으면 한 번 허용해야 합니다.
2. 프로젝트 URL을 넣고 설정을 저장합니다. 기본 모드는 자동 전송 꺼짐입니다.
3. 자동 전송을 켜고 시작하면 프로젝트의 기존 대화 제목에서 브랜치 이름을 먼저 찾아 이어갑니다. 찾지 못한 브랜치에만 프로젝트 전용 새 채팅을 엽니다.
4. 각 채팅은 브랜치 이름을 전송하고, 공통 지시문과 진행 인계 메시지를 보낸 뒤 응답 완료를 감시하면서 후속 지시를 보냅니다.
5. **ChatGPT 대화 길이 한도가 표시되면**, 해당 채팅의 대화 메뉴에서 **프로젝트에서 제거**를 선택한 뒤 같은 프로젝트에서 새 채팅을 만들고 같은 브랜치 이름으로 시작합니다. *삭제* 버튼은 사용하지 않습니다.
6. 새 채팅에서 브랜치 이름을 보낸 다음 GitHub 최신 커밋, HANDOFF.md 및 프로젝트 지침을 확인하도록 인계 메시지를 보냅니다.
7. 채팅별 URL·진행 상태를 로컬 파일에 저장합니다. 전송 전 네트워크/화면 오류는 지수 간격으로 재시도하고, 전송 여부가 불확실하거나 길이 한도 대화를 안전하게 교체하지 못하면 중복 전송을 막기 위해 해당 브랜치를 멈춥니다.

## 설치

[GitHub Releases](https://github.com/hushmind3/chat-session-orchestrator/releases)에서 최신 Apple Silicon용 DMG를 설치하세요. Tauri GUI가 포함됩니다. 인증이나 사용 상태를 공개 저장소에 저장하지 않습니다.

**설정:** 프로젝트 주소는 `https://chatgpt.com/g/g-p-.../project` 형태입니다. `maxMessagesPerChat: 0`은 메시지 횟수가 아니라 대화 길이 한도에 도달했을 때만 교체한다는 뜻입니다. 초기 자동 전송은 꺼져 있습니다.

**매우 중요:** 프로젝트 내 ‘프로젝트에서 제거’ 메뉴와 ChatGPT의 길이 한도 안내 UI는 계정·언어·웹 업데이트에 따라 달라질 수 있습니다. 선택자는 `config.json`에서 조정할 수 있고, **실제 로그인된 ChatGPT UI에서 끝까지 자동 실행 검증한 상태는 아닙니다.** Playwright 모의 사이트 테스트는 실제 사이트 호환을 보증하지 않습니다.

공식 개발자 서명·공증이 없어 macOS Gatekeeper 경고가 발생할 수 있습니다. 신뢰한 파일만 실행하세요.

### 개발

```bash
npm install
npx playwright install chromium
cp config.example.json config.json
npm test
npm run test:e2e
npm start -- --login
```

macOS에서는 Chrome 원격 디버깅이 켜져 있으면 로그인된 Chrome에 연결합니다. Chrome 144 이상은 `chrome://inspect/#remote-debugging`에서 원격 디버깅을 켠 뒤 앱을 시작하세요. 앱은 Chrome의 현재 `DevToolsActivePort` 값을 자동으로 읽어 Chrome이 재시작되어 주소가 바뀌어도 다시 연결합니다. 네 브랜치의 첫 페이지 로드는 순서대로 시작해 동시 요청으로 보안 확인이 뜨는 일을 줄입니다.

자동화가 실행되는 동안 macOS idle sleep을 막습니다(화면은 잠들 수 있음). 앱을 종료하거나 Mac을 재부팅하면 자동화도 멈춥니다. 재부팅 뒤 계속 돌리려면 앱을 다시 실행하고 시작해야 합니다. 전원 종료, 네트워크 단절, ChatGPT 로그인 만료, 사이트 UI 변경까지 앱이 우회해 24시간 무중단을 보장하지는 않습니다.

직접 코드 검사와 CI 실행은 채팅 속 AI가 공통 지시문에 따라 수행합니다. 이 매크로가 GitHub 저장소를 직접 변경하지는 않습니다.

## 앱 내부 자동 업데이트 (v0.3.3부터)

새 버전 `latest.json`이 GitHub Releases에 올라오면 앱 시작 시 자동 확인합니다.
자동화 세션이 **정지 상태일 때**에는 새 릴리즈의 서명을 검증하고 자동 다운로드·설치·재시작합니다.
세션이 실행 중이면 중단 없이 알림만 표시하고, 중지 후 설치하도록 합니다.
설정 화면의 **업데이트 확인**으로 수동 확인할 수도 있습니다.

**최초 전환:** v0.3.2 및 이전 버전은 인앱 업데이터가 없으므로 v0.3.3을 1회 DMG로 설치해야 합니다.

**릴리즈 서명 초기 설정 (저장소 관리자 1회):** Tauri Updater는 서명 없는 업데이트를 설치하지 않습니다. 다음 과정을 수행해야 이후 릴리즈부터 자동 적용됩니다.

1. `Settings → Secrets and variables → Actions → New repository secret`에서 이름을 `TAURI_SIGNING_PRIVATE_KEY`로 설정하고, 별도로 전달받은 `tauri-updater.key` 파일의 **내용 전체**를 Secret 값에 등록합니다.
2. `tauri-updater.key` 원본을 안전하게 보관합니다. **공개 저장소에 커밋하지 않습니다.** 이 개인키를 잃으면 기존 앱이 새 업데이트를 검증할 수 없습니다.
3. 이후 각 릴리즈 빌드는 `*.app.tar.gz`, `*.sig`, `latest.json`을 GitHub Releases에 함께 올립니다. `latest.json`과 서명이 없으면 인앱 자동 설치는 작동하지 않습니다.
4. 버전은 `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`을 함께 올려야 합니다. 처음 서명키 등록 후에는 **새 버전으로** 릴리즈해야 이전 설치본에서 업데이트가 감지됩니다.

이 기능의 서명은 Apple Developer ID/공증과 별개입니다. Apple 공증 없이 맥에서 처음 설치할 때는 Gatekeeper의 실행 승인이 필요할 수 있습니다.
