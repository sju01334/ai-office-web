/* AI 비서실 웹 설정
 *
 * 여기에는 공개 값만 넣습니다.
 * RELAY_SHARED_KEY 같은 비밀 키는 절대 이 파일에 넣지 마세요.
 * (이 파일은 GitHub Pages 에 그대로 공개됩니다.)
 */
window.AI_OFFICE_CONFIG = {
  // Google Cloud Console > 사용자 인증 정보 > OAuth 2.0 웹 클라이언트 ID
  GOOGLE_CLIENT_ID: "339393073614-26p54ghekcj94sp5kq3l87hld7tps1lr.apps.googleusercontent.com",

  // Render 에 올린 중계 서버 주소 (끝에 / 없이)
  RELAY_BASE_URL: "https://ai-office-relay-vz4k.onrender.com",

  // 로컬 미리보기(dev_server.py)에서만 true 로 바뀝니다. 배포본은 false.
  DEV_MODE: false,

  OFFICE_POLL_MS: 25000,
  CHAT_POLL_MS: 28000,
  MEETING_TURN_OPTIONS: [4, 6, 8],
  DEFAULT_MEETING_TURNS: 4
};
