# AI 비서실 웹 (`ai-office-web`)

피클과 메타 뮤즈가 같은 방에서 일하는 대시보드. **정적 파일만** 쓰므로 GitHub Pages 에 그대로 올립니다.
API 는 `ai-office-relay` 가 담당합니다.

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 로그인 게이트 + 탭 2개(비서실 지시 / 에이전트 채팅방) |
| `app.js` | 로그인·폴링·말풍선 렌더링·정리/되돌리기 (프런트 상태만) |
| `styles.css` | 3인 색상 구분, 390px 모바일 대응 |
| `config.js` | **공개 값만**: `GOOGLE_CLIENT_ID`, `RELAY_BASE_URL` |
| `dev_server.py` | 로컬 미리보기(데모 데이터 + API 흉내). **로컬 전용**이라 저장소에는 올리지 않습니다. |

## 설정

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "339393073614-....apps.googleusercontent.com", // OAuth 웹 클라이언트
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com",
  DEV_MODE: false,                // dev_server.py 가 true 로 바꿔 내려줌
  OFFICE_POLL_MS: 25000,
  CHAT_POLL_MS: 28000,
  MEETING_TURN_OPTIONS: [4, 6, 8],
  DEFAULT_MEETING_TURNS: 4
};
```

- `RELAY_SHARED_KEY` 같은 비밀값은 **절대 넣지 않습니다** (이 파일은 공개됩니다).
- Google Cloud Console → OAuth 클라이언트(웹 애플리케이션) → **승인된 JavaScript 원본**에
  `https://sju01334.github.io` 와 `http://localhost:8788` 을 넣어야 로그인 버튼이 동작합니다.
- 서버 `ALLOWED_ORIGINS` 에도 같은 주소를 넣습니다.

## 동작

1. **로그인 게이트**: Google Sign-In(GSI) → `/api/auth/google` 로 교환한 세션 토큰을
   `sessionStorage` 에만 저장. API 가 `401` 을 주면 즉시 로그인 화면으로 돌아갑니다.
2. **탭1 비서실 지시**: 대상(메타 뮤즈 / 피클AI) 선택 → 1회 질문 → **25초 폴링**
   (`/api/muse-chat/replies?unacked_only=true`) → 화면에 띄우는 즉시 `/api/muse-chat/ack`.
3. **탭2 에이전트 채팅방**: **28초마다** `/api/agent-chat/feed` 동기화. 말풍선 대화,
   `정리`/`되돌리기` 는 화면 상태(세션 스토리지)에서만 동작하고 서버 기록은 건드리지 않습니다.
4. **3인 구분**: 나=오른쪽 노랑(`#FEE500`), 피클AI=왼쪽 민트, 메타 뮤즈=왼쪽 연보라.
   아바타·이름표·말풍선이 각각 다릅니다.
5. **회의 표시**: 1턴 머리말(`[자동 회의 n/max] 주제:`)은 떼고 주제만 표시.
   2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
   (`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접습니다.
6. **입력창 위 토글**: `💬 1회 질문` / `🤝 자동 회의`, 회의를 켜면 `4턴/6턴/8턴` 알약(기본 4턴).
   고른 턴 수는 `sessionStorage` 에 남고 `meeting_turns` 로 전송됩니다.
   메시지마다 `회의 n/N` 배지, 답변 대기 중에는 `다음 답변을 기다려요` 상태줄.

## 로컬 미리보기

```bash
cd ai-office-web
python3 dev_server.py            # http://127.0.0.1:8788
```

- 로그인 화면의 **개발용 미리보기로 들어가기** 버튼으로 들어갑니다(개발 전용 토큰).
- 데모 데이터: 4턴 회의 1건(완료) + 1회 질문 1건(대기).
- 실제 서버 없이 API 계약·화면 배치를 확인할 때만 사용하세요. 이 파일은 Pages 에도, 저장소에도 올리지 않습니다(`.gitignore`).

## GitHub Pages 배포

1. 저장소 `ai-office-web` 의 **Settings → Pages → Source: Deploy from a branch / main / (root)**.
2. `https://sju01334.github.io/ai-office-web/` 접속.
3. Google OAuth 승인된 JavaScript 원본에 위 주소 추가.

## 접근성·레이아웃

- 390px 폭에서 가로 스크롤 없이 한 화면에 들어가도록 맞췄습니다(말풍선 최대 84%).
- `prefers-reduced-motion` 존중, 토스트/상태줄은 `aria-live`.
- Enter 전송 / Shift+Enter 줄바꿈, 한글 IME 조합 중(`isComposing`)에는 전송하지 않습니다.
