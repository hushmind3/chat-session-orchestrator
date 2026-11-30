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

## macOS 데스크톱 앱 (Tauri 2)

이 저장소는 **Tauri 2 기반 GUI**와 기존 Playwright 엔진을 함께 제공합니다. 자동화 로직은 별도의 Node.js sidecar 프로세스로 실행되고, 로그인 세션과 설정은 맥의 앱 데이터 폴더에 저장됩니다.

**설치 파일:** [GitHub Releases](https://github.com/hushmind3/chat-session-orchestrator/releases)에서 최신 Apple Silicon용 `.dmg`를 다운로드하세요. Apple Silicon(M1 이상)용 앱입니다. 최초 인증서 없는 앱의 경우 macOS의 실행 허가가 필요할 수 있습니다. 앱에는 Node 실행기, Playwright 라이브러리, Chromium이 포함되도록 CI에서 빌드합니다. 사용자가 npm이나 Rust를 설치할 필요가 없는 배포 방식입니다.

앱을 연 다음 프로젝트 URL을 입력하고 설정 저장 → **로그인 창** → 브라우저 로그인 → **중지** → **시작** 순서로 진행합니다. 기본적으로 **자동 전송은 꺼져 있습니다.** 실제 전송하려면 자동 전송을 직접 켜고 저장해야 합니다. 창에는 네 세션의 실행 상태, 중단 이유, 실행 로그가 보입니다.

**개발용:** 로컬에서 Tauri 앱을 실행하려면 Rust와 Node를 설치하고 sidecar 및 브라우저 리소스를 준비한 뒤 `npm run desktop`을 실행해야 합니다. 일반 설치자는 Actions에서 제공하는 DMG를 사용합니다.

**검증 상태:** Node 자동화 단위 테스트와 모의 Chromium E2E 테스트를 통과한 상태입니다. macOS Tauri 번들 빌드는 별도 GitHub Actions 작업으로 검증합니다. 실제 ChatGPT 서비스 화면은 자동 테스트 대상이 아니며 웹 UI 변경 시 선택자 조정이 필요할 수 있습니다.
## macOS에서 "앱이 손상되어 열 수 없습니다" 메시지가 나오는 경우

이 공개 빌드는 Apple Developer ID로 서명하거나 Apple 공증을 받은 앱이 아닙니다. v0.3.1부터 앱 번들에 ad-hoc 서명을 하고 CI에서 서명/DMG 무결성을 검증하지만, **ad-hoc 서명만으로 Gatekeeper의 경고가 없어지지는 않습니다.**

본인이 이 저장소에서 받은 파일임을 알고 신뢰한다면, DMG를 열어 앱을 **응용 프로그램** 폴더에 복사한 다음 시스템 설정 → 개인정보 보호 및 보안 → **그래도 열기**를 우선 시도하세요. 해당 선택지가 없고, 다운로드한 앱을 실행하기로 직접 결정했다면 **해당 앱에만** quarantine 태그를 해제할 수 있습니다.

```bash
xattr -dr com.apple.quarantine "/Applications/Chat Session Orchestrator.app"
```

해당 앱 번들이 아직 /Applications에 없다면 먼저 이동해야 합니다. 이 방법은 운영체제의 다운로드 출처 검사를 우회하므로, 다른 앱이나 디렉터리 전체에 적용하지 마세요. 이 명령으로도 실행되지 않으면 실제 번들·아키텍처·권한 오류를 별도로 조사해야 합니다.

Apple의 경고 없이 배포하려면 Apple Developer ID 서명과 공증을 해야 합니다. 이 저장소에는 그 인증서나 공증 자격 증명이 설정되어 있지 않습니다.
