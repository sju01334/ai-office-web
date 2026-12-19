/* AI 비서실 웹 앱
 * - Google 로그인 → 세션 토큰은 sessionStorage 에만 저장
 * - 탭1 비서실 지시: 대상 선택 → 1회 질문 → 25초 폴링 → 화면에 띄우면 즉시 /ack
 * - 탭2 에이전트 채팅방: 28초마다 feed 동기화, 3인 말풍선, 정리/되돌리기는 화면에서만
 */
(function () {
  "use strict";

  var DEFAULT_CONFIG = {
    GOOGLE_CLIENT_ID: "",
    RELAY_BASE_URL: "",
    DEV_MODE: false,
    OFFICE_POLL_MS: 25000,
    CHAT_POLL_MS: 28000,
    MEETING_TURN_OPTIONS: [4, 6, 8],
    DEFAULT_MEETING_TURNS: 4
  };

  var cfg = Object.assign({}, DEFAULT_CONFIG, window.AI_OFFICE_CONFIG || {});
  var SESSION_KEY = "aiOffice.session";
  var TURNS_KEY = "aiOffice.turns";
  var HIDDEN_KEY = "aiOffice.hidden";
  var REPLY_LIMIT = 30;

  var LABEL = { pickle: "피클AI", muse: "메타 뮤즈" };
  var EMOJI = { pickle: "🥒", muse: "🎩" };
  var CHAT_EMPTY =
    '<p class="empty">아직 대화가 없어요.<br />아래에서 첫 메시지를 보내 보세요.</p>';

  function $(id) {
    return document.getElementById(id);
  }

  function normalizeTurns(value) {
    var options = cfg.MEETING_TURN_OPTIONS || [4, 6, 8];
    return options.indexOf(value) >= 0 ? value : cfg.DEFAULT_MEETING_TURNS;
  }

  function readHidden() {
    try {
      return JSON.parse(sessionStorage.getItem(HIDDEN_KEY) || "[]");
    } catch (error) {
      return [];
    }
  }

  var state = {
    session: sessionStorage.getItem(SESSION_KEY) || "",
    email: "",
    tab: "office",
    target: "web",
    mode: "single",
    turns: normalizeTurns(Number(sessionStorage.getItem(TURNS_KEY)) || cfg.DEFAULT_MEETING_TURNS),
    items: new Map(),
    room: null,
    hidden: new Set(readHidden()),
    seenReplies: new Set(),
    replyCards: [],
    sending: false,
    loadingFeed: false,
    timers: { office: null, chat: null },
    toastTimer: null
  };

  /* ------------------------------------------------------------------ */
  /* 공통 유틸                                                          */
  /* ------------------------------------------------------------------ */
  function ApiError(status, code, message) {
    this.status = status;
    this.code = code;
    this.message = message;
  }

  function baseUrl() {
    return String(cfg.RELAY_BASE_URL || "").replace(/\/+$/, "");
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function clock() {
    return new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function clockOf(value) {
    if (!value) return "";
    var parsed = new Date(value);
    if (isNaN(parsed.getTime())) return "";
    return parsed.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function speakerOf(source) {
    return source === "pickle" ? "pickle" : "muse";
  }

  function stripMeetingHeader(text) {
    return String(text || "").replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*/, "");
  }

  async function readMessage(response) {
    try {
      var body = await response.json();
      if (body && body.detail) {
        if (typeof body.detail === "string") return body.detail;
        return body.detail.message || body.detail.error || "";
      }
    } catch (error) {
      /* JSON 이 아니면 무시 */
    }
    return "";
  }

  function setConn(online) {
    var dot = $("connDot");
    if (!dot) return;
    dot.classList.toggle("online", online === true);
    dot.classList.toggle("offline", online === false);
  }

  function toast(message) {
    var node = $("toast");
    if (!node) return;
    node.textContent = message;
    node.classList.remove("hidden");
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () {
      node.classList.add("hidden");
    }, 3200);
  }

  /* ------------------------------------------------------------------ */
  /* API                                                                */
  /* ------------------------------------------------------------------ */
  async function api(path, options) {
    var opts = options || {};
    var headers = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (state.session) headers.Authorization = "Bearer " + state.session;

    var response;
    try {
      response = await fetch(baseUrl() + path, {
        method: opts.method || "GET",
        headers: headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: "no-store"
      });
    } catch (error) {
      setConn(false);
      throw new ApiError(0, "network", "서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
    }
    setConn(true);

    if (response.status === 401) {
      // 세션이 끊기면 즉시 로그인 화면으로 되돌린다.
      logout("세션이 만료됐어요. 다시 로그인해 주세요.", true);
      throw new ApiError(401, "unauthorized", "로그인이 필요해요.");
    }
    if (!response.ok) {
      var detail = await readMessage(response);
      if (response.status === 429) {
        var retry = response.headers.get("Retry-After");
        throw new ApiError(429, "rate_limited", "요청이 너무 많아요. " + (retry ? retry + "초 " : "") + "뒤에 다시 시도해 주세요.");
      }
      throw new ApiError(response.status, "http_error", detail || "요청을 처리하지 못했어요.");
    }
    if (response.status === 204) return null;
    return response.json();
  }

  /* ------------------------------------------------------------------ */
  /* 로그인                                                             */
  /* ------------------------------------------------------------------ */
  function showLoginError(message) {
    var node = $("loginError");
    if (!node) return;
    node.textContent = message;
    node.classList.toggle("hidden", !message);
  }

  function setLoginBusy(busy) {
    var button = $("devLoginBtn");
    if (button) button.disabled = busy;
    var slot = $("gsiButton");
    if (slot) slot.style.opacity = busy ? "0.5" : "1";
  }

  function startLogin() {
    showLoginError("");
    if (cfg.DEV_MODE) $("devLoginBtn").classList.remove("hidden");

    if (!cfg.GOOGLE_CLIENT_ID || cfg.GOOGLE_CLIENT_ID.indexOf("REPLACE_WITH") === 0) {
      showLoginError("config.js 의 GOOGLE_CLIENT_ID 를 먼저 채워 주세요.");
      return;
    }
    if (!baseUrl() && location.protocol === "file:") {
      showLoginError("config.js 의 RELAY_BASE_URL 을 채우거나 dev_server.py 로 열어 주세요.");
      return;
    }

    var attempts = 0;
    (function boot() {
      attempts += 1;
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.initialize({
          client_id: cfg.GOOGLE_CLIENT_ID,
          callback: handleCredential,
          ux_mode: "popup",
          auto_select: false,
          cancel_on_tap_outside: true
        });
        window.google.accounts.id.renderButton($("gsiButton"), {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "signin_with",
          shape: "pill",
          logo_alignment: "left",
          width: 260,
          locale: "ko"
        });
        return;
      }
      if (attempts < 24) {
        window.setTimeout(boot, 250);
      } else {
        showLoginError("Google 로그인 스크립트를 불러오지 못했어요. 새로고침 해 주세요.");
      }
    })();
  }

  async function handleCredential(response) {
    if (!response || !response.credential) return;
    setLoginBusy(true);
    showLoginError("");
    try {
      var data = await api("/api/auth/google", {
        method: "POST",
        body: { id_token: response.credential }
      });
      saveSession(data.session_token, data.email);
      enterApp();
    } catch (error) {
      if (error.status === 403) {
        showLoginError("허용되지 않은 계정이에요. 서버의 ALLOWED_EMAILS 를 확인해 주세요.");
      } else if (error.status === 503) {
        showLoginError("서버에 GOOGLE_CLIENT_ID 가 설정되지 않았어요.");
      } else {
        showLoginError(error.message || "로그인에 실패했어요.");
      }
    } finally {
      setLoginBusy(false);
    }
  }

  async function devLogin() {
    setLoginBusy(true);
    showLoginError("");
    try {
      var data = await api("/api/auth/dev", { method: "POST", body: {} });
      saveSession(data.session_token, data.email || "dev@local");
      enterApp();
    } catch (error) {
      showLoginError(error.message || "개발 로그인에 실패했어요.");
    } finally {
      setLoginBusy(false);
    }
  }

  function saveSession(token, email) {
    state.session = token || "";
    state.email = email || "";
    sessionStorage.setItem(SESSION_KEY, state.session);
  }

  function logout(message, keepState) {
    state.session = "";
    state.email = "";
    sessionStorage.removeItem(SESSION_KEY);
    stopTimers();
    if (!keepState) {
      state.items.clear();
      state.hidden.clear();
      state.replyCards = [];
      state.seenReplies.clear();
      persistHidden();
      renderChat();
      renderReplies();
    }
    $("appScreen").classList.add("hidden");
    $("loginScreen").classList.remove("hidden");
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (error) {
        /* 무시 */
      }
    }
    if (message) showLoginError(message);
  }

  async function resumeSession() {
    try {
      var me = await api("/api/auth/me");
      state.email = me.email || state.email;
      enterApp();
    } catch (error) {
      logout(error.message || "다시 로그인해 주세요.");
    }
  }

  function enterApp() {
    $("loginScreen").classList.add("hidden");
    $("appScreen").classList.remove("hidden");
    $("userEmail").textContent = state.email || "";
    showLoginError("");
    setTab(state.tab || "office", true);
    setMode("single");
    renderTurns();
    loadOfficeHistory();
    syncFeed({ force: true });
    startTimers();
  }

  /* ------------------------------------------------------------------ */
  /* 탭                                                                 */
  /* ------------------------------------------------------------------ */
  function setTab(name, silent) {
    state.tab = name === "chat" ? "chat" : "office";
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (tab) {
      var active = tab.dataset.tab === state.tab;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    $("tab-office").classList.toggle("is-active", state.tab === "office");
    $("tab-chat").classList.toggle("is-active", state.tab === "chat");

    if (silent) return;
    if (state.tab === "office") {
      pollOffice();
    } else {
      syncFeed({ force: true });
      scrollToBottom();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 탭 1: 비서실 지시                                                  */
  /* ------------------------------------------------------------------ */
  function toCard(item) {
    return {
      id: item.id,
      speaker: speakerOf(item.source),
      question: item.meeting_id && item.topic ? item.topic : stripMeetingHeader(item.message),
      answer: item.reply || "",
      at: item.replied_at || item.created_at,
      meeting: item.meeting_id ? { turn: item.turn_index, max: item.max_turns } : null,
      acked: Boolean(item.acked)
    };
  }

  function renderReplies() {
    var list = $("replyList");
    var empty = $("replyEmpty");
    if (!list) return;
    if (!state.replyCards.length) {
      list.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");
    list.innerHTML = state.replyCards
      .map(function (card) {
        var badge = card.meeting
          ? '<span class="badge">회의 ' + card.meeting.turn + "/" + card.meeting.max + "</span>"
          : "";
        return (
          '<article class="reply-card" data-id="' + esc(card.id) + '">' +
          '<div class="reply-head">' +
          '<span class="who ' + card.speaker + '">' + LABEL[card.speaker] + "</span>" +
          badge +
          '<span class="when">' + clockOf(card.at) + "</span>" +
          "</div>" +
          '<p class="reply-q">Q. ' + esc(card.question) + "</p>" +
          '<p class="reply-a">' + esc(card.answer) + "</p>" +
          "</article>"
        );
      })
      .join("");
  }

  async function loadOfficeHistory() {
    $("officeStatus").textContent = "불러오는 중…";
    try {
      var data = await api("/api/muse-chat/replies?limit=20");
      state.replyCards = data.items.map(toCard);
      data.items.forEach(function (item) {
        state.seenReplies.add(item.id);
      });
      renderReplies();
      var unacked = data.items.filter(function (item) {
        return !item.acked;
      });
      if (unacked.length) {
        await ackReplies(unacked.map(function (item) {
          return item.id;
        }));
      }
      $("officeStatus").textContent = "마지막 확인 " + clock();
    } catch (error) {
      $("officeStatus").textContent = error.status === 429 ? "잠시 후 다시 확인" : "불러오지 못했어요";
    }
  }

  async function pollOffice() {
    if (state.tab !== "office" || document.hidden) return;
    $("officeStatus").textContent = "확인 중…";
    try {
      var data = await api("/api/muse-chat/replies?unacked_only=true&limit=20");
      var fresh = data.items.filter(function (item) {
        return !state.seenReplies.has(item.id);
      });
      if (fresh.length) {
        fresh.forEach(function (item) {
          state.seenReplies.add(item.id);
          state.replyCards.unshift(toCard(item));
        });
        state.replyCards = state.replyCards.slice(0, REPLY_LIMIT);
        renderReplies();
        await ackReplies(fresh.map(function (item) {
          return item.id;
        }));
        toast(fresh.length === 1 ? "새 답변이 도착했어요" : "새 답변 " + fresh.length + "건이 도착했어요");
      }
      $("officeStatus").textContent = "마지막 확인 " + clock();
    } catch (error) {
      $("officeStatus").textContent = error.status === 429 ? "잠시 후 다시 확인" : "확인하지 못했어요";
    }
  }

  async function ackReplies(ids) {
    if (!ids || !ids.length) return;
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { ids: ids } });
    } catch (error) {
      /* ack 실패는 다음 폴링에서 다시 시도된다 */
    }
  }

  async function sendOffice() {
    var input = $("officeInput");
    var text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    var button = $("officeSend");
    button.disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: { message: text, source: state.target, meeting_turns: 1 }
      });
      input.value = "";
      toast(state.target === "pickle" ? "피클AI에게 보냈어요" : "메타 뮤즈에게 보냈어요");
      $("officeStatus").textContent = "답변을 기다리는 중…";
    } catch (error) {
      toast(error.message || "보내지 못했어요");
    } finally {
      button.disabled = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 탭 2: 에이전트 채팅방                                              */
  /* ------------------------------------------------------------------ */
  function compareItems(a, b) {
    var byTime = String(a.created_at || "").localeCompare(String(b.created_at || ""));
    if (byTime !== 0) return byTime;
    return (a.turn_index || 0) - (b.turn_index || 0);
  }

  function userBubble(text, meta) {
    return (
      '<div class="msg me">' +
      '<div class="bubble-wrap">' +
      '<div class="bubble user">' + esc(text) + "</div>" +
      '<span class="meta">' + meta + "</span>" +
      "</div>" +
      '<div class="avatar me" aria-hidden="true">나</div>' +
      "</div>"
    );
  }

  function aiBubble(speaker, text, meta) {
    return (
      '<div class="msg ' + speaker + '">' +
      '<div class="avatar ' + speaker + '" aria-hidden="true">' + EMOJI[speaker] + "</div>" +
      '<div class="bubble-wrap">' +
      '<span class="name-tag">' + LABEL[speaker] + "</span>" +
      '<div class="bubble ' + speaker + '">' + esc(text) + "</div>" +
      '<span class="meta">' + meta + "</span>" +
      "</div>" +
      "</div>"
    );
  }

  function typingRow(speaker) {
    return (
      '<div class="msg ' + speaker + '">' +
      '<div class="avatar ' + speaker + '" aria-hidden="true">' + EMOJI[speaker] + "</div>" +
      '<div class="bubble-wrap">' +
      '<span class="name-tag">' + LABEL[speaker] + "</span>" +
      '<div class="typing" aria-label="' + LABEL[speaker] + '가 답변을 준비 중"><span></span><span></span><span></span></div>' +
      '<span class="meta">다음 답변을 기다려요</span>' +
      "</div>" +
      "</div>"
    );
  }

  function renderItem(item) {
    var meeting = Boolean(item.meeting_id);
    var max = item.max_turns || 1;
    var turn = item.turn_index || 1;
    var speaker = speakerOf(item.source);
    var html = "";

    if (meeting && turn > 1) {
      // 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접는다.
      var stateText = item.status === "done" ? "전달 완료" : "전달 중";
      html +=
        '<div class="relay-badge">🤝 회의 ' + turn + "/" + max + " · " +
        '<span class="relay-target">' + LABEL[speaker] + "</span>에게 " + stateText + "</div>";
    } else {
      var question = meeting ? item.topic || stripMeetingHeader(item.message) : item.message;
      var meta = clockOf(item.created_at) + (meeting ? '<span class="badge">회의 1/' + max + "</span>" : "");
      html += userBubble(question, meta);
    }

    if (item.reply) {
      var replyMeta = clockOf(item.replied_at);
      if (meeting) replyMeta += '<span class="badge">회의 ' + turn + "/" + max + "</span>";
      html += aiBubble(speaker, item.reply, replyMeta);
    } else if (item.status === "pending") {
      html += typingRow(speaker);
    }
    return html;
  }

  var ROOMS = ["공모전", "영상제작", "요가SNS", "부업", "기타"];

  function roomOf(item) {
    var text = String(item.topic || item.message || "");
    for (var i = 0; i < ROOMS.length; i++) {
      if (text.indexOf("[" + ROOMS[i] + "]") >= 0) return ROOMS[i];
    }
    return "기타";
  }

  function renderRooms(items) {
    var groups = {};
    ROOMS.forEach(function (r) { groups[r] = []; });
    items.forEach(function (item) { groups[roomOf(item)].push(item); });
    var html = '<div class="room-list">';
    ROOMS.forEach(function (r) {
      var list = groups[r];
      var last = list.length ? list[list.length - 1] : null;
      var preview = last ? String(last.reply || last.topic || last.message || "").slice(0, 60) : "아직 대화가 없어요";
      html +=
        '<button type="button" class="room-card" data-room="' + r + '">' +
        '<span class="room-name">' + r + '</span>' +
        '<span class="room-count">' + list.length + '건</span>' +
        '<span class="room-preview">' + esc(preview) + '</span>' +
        "</button>";
    });
    html += "</div>";
    return html;
  }

  function renderChat() {
    var log = $("chatLog");
    if (!log) return;
    var nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
    var all = Array.from(state.items.values())
      .filter(function (item) {
        return !state.hidden.has(item.id);
      })
      .sort(compareItems);
    if (!state.room) {
      log.innerHTML = renderRooms(all);
      var restore0 = $("restoreChat");
      if (restore0) restore0.disabled = state.hidden.size === 0;
      return;
    }
    var items = all.filter(function (item) { return roomOf(item) === state.room; });

    var parts = [];
    parts.push(
      '<div class="room-head"><button type="button" class="btn ghost tiny" data-action="back">← 방 목록</button>' +
      '<strong>' + esc(state.room) + "</strong></div>"
    );
    if (state.hidden.size) {
      parts.push(
        '<div class="cleared-banner">정리한 메시지 ' + state.hidden.size +
        '건 <button type="button" data-action="restore">되돌리기</button></div>'
      );
    }
    items.forEach(function (item) {
      parts.push(renderItem(item));
    });

    log.innerHTML = parts.length ? parts.join("") : CHAT_EMPTY;
    var restore = $("restoreChat");
    if (restore) restore.disabled = state.hidden.size === 0;
    if (nearBottom) scrollToBottom();
  }

  function scrollToBottom() {
    var log = $("chatLog");
    if (!log) return;
    log.scrollTop = log.scrollHeight;
  }

  async function syncFeed(options) {
    var opts = options || {};
    if (!opts.force && (state.tab !== "chat" || document.hidden)) return;
    if (state.loadingFeed) return;
    state.loadingFeed = true;
    try {
      var data = await api("/api/agent-chat/feed?limit=100");
      var live = new Set();
      data.items.forEach(function (item) {
        live.add(item.id);
        state.items.set(item.id, item);
      });
      Array.from(state.items.keys()).forEach(function (id) {
        if (!live.has(id)) state.items.delete(id);
      });
      renderChat();
      $("chatStatus").textContent = "동기화 " + clock();
    } catch (error) {
      $("chatStatus").textContent = error.status === 429 ? "잠시 후 동기화" : "동기화 실패";
    } finally {
      state.loadingFeed = false;
    }
  }

  async function sendChat() {
    var input = $("chatInput");
    var text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    if (state.sending) return;
    state.sending = true;
    $("chatSend").disabled = true;
    var meeting = state.mode === "meeting";
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: {
          message: text,
          source: meeting ? "web" : "pickle",
          meeting_turns: meeting ? state.turns : 1
        }
      });
      input.value = "";
      autosize(input);
      toast(meeting ? "자동 회의 " + state.turns + "턴을 시작했어요" : "피클AI에게 보냈어요");
      await syncFeed({ force: true });
      scrollToBottom();
    } catch (error) {
      toast(error.message || "보내지 못했어요");
    } finally {
      state.sending = false;
      $("chatSend").disabled = false;
    }
  }

  function clearChat() {
    if (!state.items.size) {
      toast("정리할 메시지가 없어요");
      return;
    }
    state.items.forEach(function (_item, id) {
      state.hidden.add(id);
    });
    persistHidden();
    renderChat();
    toast("화면에서만 정리했어요. 서버 기록은 그대로예요.");
  }

  function restoreChat() {
    state.hidden.clear();
    persistHidden();
    renderChat();
    scrollToBottom();
    toast("정리한 메시지를 되돌렸어요");
  }

  function persistHidden() {
    try {
      sessionStorage.setItem(HIDDEN_KEY, JSON.stringify(Array.from(state.hidden)));
    } catch (error) {
      /* 저장 실패는 무시 */
    }
  }

  /* ------------------------------------------------------------------ */
  /* 입력창 모드                                                        */
  /* ------------------------------------------------------------------ */
  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    $("modeSingle").classList.toggle("is-active", state.mode === "single");
    $("modeMeeting").classList.toggle("is-active", state.mode === "meeting");
    $("modeSingle").setAttribute("aria-pressed", String(state.mode === "single"));
    $("modeMeeting").setAttribute("aria-pressed", String(state.mode === "meeting"));
    $("meetingPills").classList.toggle("hidden", state.mode !== "meeting");
    updateComposerHints();
  }

  function setTurns(turns) {
    state.turns = normalizeTurns(Number(turns));
    sessionStorage.setItem(TURNS_KEY, String(state.turns));
    renderTurns();
  }

  function renderTurns() {
    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (pill) {
      var active = Number(pill.dataset.turns) === state.turns;
      pill.classList.toggle("is-active", active);
      pill.setAttribute("aria-pressed", String(active));
    });
    updateComposerHints();
  }

  function updateComposerHints() {
    var hint = $("composerHint");
    var target = $("composerTarget");
    var input = $("chatInput");
    if (!hint || !target || !input) return;

    if (state.mode === "meeting") {
      hint.textContent = "자동 회의 " + state.turns + "턴 · 뮤즈(기획) → 피클(실행) 순서로 이어져요.";
      input.placeholder = "회의 주제를 한 줄로 적어 주세요. (" + state.turns + "턴)";
      target.textContent = "대상: 메타 뮤즈 → 피클AI";
    } else {
      hint.textContent = "한 번 묻고 답을 받아요.";
      input.placeholder = "피클AI에게 한 번 물어보세요.";
      target.textContent = "대상: 피클AI";
    }
  }

  function updateTarget(target) {
    state.target = target === "pickle" ? "pickle" : "web";
    Array.prototype.forEach.call(document.querySelectorAll("#targetPicker .segment"), function (segment) {
      var active = segment.dataset.target === state.target;
      segment.classList.toggle("is-active", active);
      segment.setAttribute("aria-pressed", String(active));
    });
    $("officeInput").placeholder =
      state.target === "pickle"
        ? "피클AI에게 한 번 묻고 답을 받아요."
        : "메타 뮤즈에게 한 번 묻고 답을 받아요.";
  }

  /* ------------------------------------------------------------------ */
  /* 타이머                                                             */
  /* ------------------------------------------------------------------ */
  function startTimers() {
    stopTimers();
    state.timers.office = window.setInterval(pollOffice, Number(cfg.OFFICE_POLL_MS) || 25000);
    state.timers.chat = window.setInterval(function () {
      syncFeed();
    }, Number(cfg.CHAT_POLL_MS) || 28000);
  }

  function stopTimers() {
    if (state.timers.office) window.clearInterval(state.timers.office);
    if (state.timers.chat) window.clearInterval(state.timers.chat);
    state.timers.office = null;
    state.timers.chat = null;
  }

  function autosize(element) {
    element.style.height = "auto";
    element.style.height = Math.min(element.scrollHeight, 132) + "px";
  }

  /* ------------------------------------------------------------------ */
  /* 이벤트 연결                                                        */
  /* ------------------------------------------------------------------ */
  function bindEvents() {
    $("logoutBtn").addEventListener("click", function () {
      logout("");
    });
    $("devLoginBtn").addEventListener("click", devLogin);

    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (tab) {
      tab.addEventListener("click", function () {
        setTab(tab.dataset.tab);
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll("#targetPicker .segment"), function (segment) {
      segment.addEventListener("click", function () {
        updateTarget(segment.dataset.target);
      });
    });

    $("officeSend").addEventListener("click", sendOffice);
    $("officeInput").addEventListener("keydown", function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        sendOffice();
      }
    });

    $("modeSingle").addEventListener("click", function () {
      setMode("single");
    });
    $("modeMeeting").addEventListener("click", function () {
      setMode("meeting");
    });

    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (pill) {
      pill.addEventListener("click", function () {
        setTurns(pill.dataset.turns);
      });
    });

    $("chatSend").addEventListener("click", sendChat);
    $("chatInput").addEventListener("input", function (event) {
      autosize(event.target);
    });
    $("chatInput").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendChat();
      }
    });

    $("clearChat").addEventListener("click", clearChat);
    $("restoreChat").addEventListener("click", restoreChat);

    $("chatLog").addEventListener("click", function (event) {
      var trigger = event.target.closest("[data-action='restore']");
      if (trigger) restoreChat();
      var back = event.target.closest("[data-action='back']");
      if (back) { state.room = null; renderChat(); }
      var card = event.target.closest("[data-room]");
      if (card) { state.room = card.dataset.room; renderChat(); scrollToBottom(); }
    });

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) return;
      if (state.tab === "office") pollOffice();
      else syncFeed({ force: true });
    });
  }

  /* ------------------------------------------------------------------ */
  /* 시작                                                               */
  /* ------------------------------------------------------------------ */
  document.addEventListener("DOMContentLoaded", function () {
    bindEvents();
    updateTarget("web");
    setMode("single");
    renderTurns();
    if (state.session) {
      resumeSession();
    } else {
      startLogin();
    }
  });
})();
