/*
 * js06_quiz.js
 * - Đồng bộ chữ ký với js02_srs.js, js03_data_sync.js, js05_lobby_progress.js
 * - startFolder hỗ trợ cả (folderPath, { mode, onlyDue }) lẫn (folderPath, decks[], { onlyDue })
 * - Xuất thêm alias startFolderDue, startFiltered, startCards, startCustom cho js05
 * - Truyền { nowSec, allDecks, loadedCardsMap } vào computeDeckStatsFromMeta để đếm hạn ôn nhất quán
 * - Trộn chéo ưu tiên theo cây thư mục (up, down): cùng thư mục -> thư mục con -> cha & anh em -> thư mục khác (C/)
 *   + Cho phép crossCount tối đa 0–50 thẻ (khớp index.html & js01_config_storage.js)
 *   + Duyệt từng tầng, chỉ xuống tầng tiếp theo khi chưa đủ crossCount; trong từng tầng ưu tiên thẻ có due nhỏ nhất
 *   + Hỗ trợ excludeKeys để nạp thêm thẻ ôn chéo live không bao giờ bị trùng
 *   + Dự phòng đọc groupPath / folder / đường dẫn từ deck.id, so sánh cleanDeckKey tránh lấy nhầm thẻ cùng bài
 * - Cập nhật live khi đóng #settings-modal (hoặc khi nhận sự kiện app:settings-updated ngoài modal):
 *   + Nạp thêm / cắt bớt thẻ ôn chéo ở phần chưa làm (> state.index) theo crossCount mới (0–50)
 *   + Đồng bộ sessionSize và quizMode cho các câu còn lại mà không làm mất/đổi câu đang hiển thị
 * - Hiện đúng nấc phụ SRS (vd: Lv1 1/2 -> Lv1 2/2) qua formatLevelBadge / getLevelLabel
 * - Fix autoPlayDelayMs (0-10000ms) & autoNextDelayMs khi mở modal / chuyển thẻ nhanh
 * - Fix chặn trùng thẻ khi card.deckId rỗng, race condition state.loading, mặc định shuffleOptions
 * - Gắn nút/badge mở bảng Hướng dẫn lên/xuống Level SRS (2 nhánh Đúng + Sai lùi 2 nấc, đọc trực tiếp từ App.srs)
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});
  const OPTION_KEYS = ["A", "B", "C", "D"];
  const HOLD_ZOOM_MS = 260;
  const HOLD_NOTE_MS = 360;
  const SRS_GUIDE_LEVELS = [0, 1, 2, 3, 5, 6, 8, 9, 10];
  const SRS_GUIDE_MODAL_ID = "srs-guide-modal";

  const state = {
    initialized: false, active: false, modeTitle: "", origin: null,
    queue: [], index: 0, answered: false, lastResult: null,
    currentOptions: [], stats: { correct: 0, wrong: 0, wrongItems: [] },
    poolCards: [], autoNextTimer: null, autoPlayTimer: null,
    holdTimer: null, holdStart: null, zoomActive: false,
    optHoldTimer: null, optHoldBtn: null, optHoldStart: null,
    optHoldTriggered: false, suppressOptClickUntil: 0, loading: false,
    sessionId: 0, liveSyncSeq: 0, lastAppliedSettings: null,
    settingsDirtyWhileOpen: false, settingsEventBound: false,
    liveSettingsTimer: null,
  };

  /* ==================== ADAPTER TƯƠNG THÍCH js01 / js02 / js03 / js05 ==================== */

  function getUtils() { return App.utils || null; }
  function getUi() { return App.ui || null; }
  function getSrs() { return App.srs || null; }

  function getSettings() {
    const st = App.storage && typeof App.storage.getState === "function" ? App.storage.getState() : null;
    return (st && st.settings) || {};
  }

  function clampNum(val, min, max) {
    const u = getUtils();
    if (u && typeof u.clamp === "function") return u.clamp(val, min, max);
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
  }

  function resolveCrossLimit(mode, settings) {
    if (mode !== "smart") return 0;
    const raw = settings ? settings.crossCount : undefined;
    if (raw === undefined || raw === null || raw === "") return 4;
    const n = Number(raw);
    if (!Number.isFinite(n)) return 4;
    return Math.round(clampNum(n, 0, 50));
  }

  function snapshotLiveSettings(settings) {
    const s = settings || getSettings();
    const rawCross = s.crossCount;
    const crossCount = rawCross === undefined || rawCross === null || rawCross === ""
      ? 4
      : Math.round(clampNum(Number.isFinite(Number(rawCross)) ? Number(rawCross) : 4, 0, 50));
    const size = s.sessionSize === undefined || s.sessionSize === null || s.sessionSize === ""
      ? "20"
      : String(s.sessionSize);
    const mode = s.quizMode || "ja_to_vi";
    return {
      crossCount,
      sessionSize: size,
      quizMode: mode,
      shuffleOptions: s.shuffleOptions !== false,
    };
  }

  function normalizeTextKey(str) {
    const u = getUtils();
    if (u && typeof u.normalizeKeyText === "function") return u.normalizeKeyText(str);
    return String(str || "").normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
  }

  function normalizeFolderPath(p) {
    const u = getUtils();
    if (u && typeof u.normalizePath === "function") return u.normalizePath(p || "");
    return String(p || "").normalize("NFC").trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
  }

  function getNowSec() {
    const u = getUtils();
    return u && typeof u.nowSec === "function" ? u.nowSec() : Math.floor(Date.now() / 1000);
  }

  function escHtml(str) {
    const ui = getUi();
    if (ui && typeof ui.escapeHtml === "function") return ui.escapeHtml(str);
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function showToast(msg, type) {
    const ui = getUi();
    if (ui && typeof ui.toast === "function") ui.toast(msg, type);
  }

  function getTopOpenModal() {
    const ui = getUi();
    if (ui && typeof ui.getTopOpenModal === "function") return ui.getTopOpenModal();
    const open = document.querySelectorAll(".modal:not(.hidden)");
    return open.length > 0 ? open[open.length - 1] : null;
  }

  function openModalById(id) {
    const ui = getUi();
    if (ui && typeof ui.openModal === "function") { ui.openModal(id); return; }
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove("hidden");
    document.body.classList.add("modal-open");
  }

  function closeModalById(id) {
    const ui = getUi();
    if (ui && typeof ui.closeModal === "function") { ui.closeModal(id); return; }
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add("hidden");
    if (!document.querySelector(".modal:not(.hidden)")) document.body.classList.remove("modal-open");
  }

  function cleanDeckKey(raw) {
    if (App.data && typeof App.data.cleanDeckKey === "function") return App.data.cleanDeckKey(raw);
    const u = getUtils();
    if (u && typeof u.cleanDeckKey === "function") return u.cleanDeckKey(raw);
    return String(raw || "")
      .normalize("NFC").trim().replace(/\\/g, "/").replace(/^\.\/+/, "")
      .replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "").replace(/^data\//i, "")
      .replace(/\.json$/i, "").replace(/^\/+|\/+$/g, "");
  }

  function getCardUniqueKey(deckId, card) {
    if (!card) return "";
    const ck = cleanDeckKey(deckId || card.deckId);
    if (!ck) return "";
    if (card.key != null && String(card.key) !== "") return ck + "::" + String(card.key);
    if (card.index != null) return ck + "::idx:" + card.index;
    return "";
  }

  function getDeckFolderPath(deck) {
    if (!deck) return "";
    if (typeof deck.groupPath === "string") return normalizeFolderPath(deck.groupPath);
    if (typeof deck.folder === "string") return normalizeFolderPath(deck.folder);
    const ck = cleanDeckKey(deck.id || "");
    const slashIdx = ck.lastIndexOf("/");
    return slashIdx >= 0 ? normalizeFolderPath(ck.slice(0, slashIdx)) : "";
  }

  function getFolderDistance(targetFolder, candFolder) {
    const tParts = targetFolder ? targetFolder.split("/").filter(Boolean) : [];
    const cParts = candFolder ? candFolder.split("/").filter(Boolean) : [];
    let common = 0;
    const minLen = Math.min(tParts.length, cParts.length);
    while (common < minLen && tParts[common] === cParts[common]) {
      common += 1;
    }
    return {
      up: tParts.length - common,
      down: cParts.length - common,
    };
  }

  function isDueCard(p, nowSec) {
    if (!p) return false;
    const s = getSrs();
    if (s && typeof s.isDue === "function") return Boolean(s.isDue(p, nowSec));
    if (s && typeof s.isCardDue === "function") return Boolean(s.isCardDue(p, nowSec));
    return Number(p.lv) >= 1 && Number(p.due) > 0 && Number(p.due) <= nowSec;
  }

  function formatLevelText(p) {
    const safe = p || { lv: 0, rep: 0 };
    const s = getSrs();
    if (s && typeof s.formatLevelBadge === "function") return s.formatLevelBadge(safe);
    if (s && typeof s.getLevelLabel === "function") return s.getLevelLabel(safe);
    return "Lv" + (Number(safe.lv) || 0);
  }

  function formatIntervalText(days) {
    const s = getSrs();
    if (s && typeof s.formatIntervalShort === "function") return s.formatIntervalShort(days);
    const d = Number(days) || 0;
    if (d <= 0) return "ngay";
    if (d < 1) return Math.max(1, Math.round(d * 24)) + "g";
    return d + " ngày";
  }

  function getStatsOptions(nowSec) {
    const allDecks = App.data ? App.data.getAllDecks() : [];
    const loadedCardsMap = App.lobby && typeof App.lobby.getLoadedCardsMap === "function"
      ? App.lobby.getLoadedCardsMap() : undefined;
    return { nowSec, allDecks, loadedCardsMap };
  }

  function computeDeckStats(deck, progByDeck, statsOpts) {
    const s = getSrs();
    if (!s || typeof s.computeDeckStatsFromMeta !== "function") return { due: 0, total: 0, tracked: 0 };
    return s.computeDeckStatsFromMeta(deck, progByDeck, statsOpts);
  }

  function getEls() {
    return {
      screen: document.getElementById("screen-quiz"),
      playArea: document.getElementById("quiz-play-area"),
      summaryArea: document.getElementById("quiz-summary"),
      btnBack: document.getElementById("btn-quiz-back"),
      btnEdit: document.getElementById("btn-quiz-edit"),
      btnSrsGuide: document.getElementById("btn-quiz-srs-guide"),
      btnSettings: document.getElementById("btn-quiz-settings"),
      btnSpeak: document.getElementById("btn-quiz-speak"),
      titleEl: document.getElementById("quiz-deck-title"),
      counterEl: document.getElementById("quiz-counter"),
      progressFill: document.getElementById("quiz-progress-fill"),
      badgeCross: document.getElementById("quiz-cross-badge"),
      badgeLevel: document.getElementById("quiz-lv-badge"),
      qMain: document.getElementById("quiz-q-main"),
      qSub: document.getElementById("quiz-q-sub"),
      optionsWrap: document.getElementById("quiz-options"),
      banner: document.getElementById("quiz-result-banner"),
      bannerStatus: document.getElementById("quiz-banner-status"),
      bannerSrs: document.getElementById("quiz-banner-srs"),
      bannerDetail: document.getElementById("quiz-banner-detail"),
      btnBannerEdit: document.getElementById("btn-quiz-banner-edit"),
      btnBannerNext: document.getElementById("btn-quiz-next"),
      zoomOverlay: document.getElementById("quiz-zoom-overlay"),
      zoomMain: document.getElementById("quiz-zoom-main"),
      zoomSub: document.getElementById("quiz-zoom-sub"),
      sumTitle: document.getElementById("quiz-sum-title"),
      sumAccuracy: document.getElementById("quiz-sum-accuracy"),
      sumCorrect: document.getElementById("quiz-sum-correct"),
      sumWrong: document.getElementById("quiz-sum-wrong"),
      sumWrongList: document.getElementById("quiz-sum-wrong-list"),
      btnRetryWrong: document.getElementById("btn-quiz-retry-wrong"),
      btnContinue: document.getElementById("btn-quiz-continue"),
      btnDone: document.getElementById("btn-quiz-done"),
    };
  }

  /* ==================== HƯỚNG DẪN LÊN / XUỐNG LEVEL SRS ==================== */

  function buildSrsGuideRows() {
    const s = getSrs();
    if (!s || typeof s.applyAnswer !== "function") return [];

    const steps = Array.isArray(s.STEPS) && s.STEPS.length > 0
      ? s.STEPS
      : SRS_GUIDE_LEVELS.reduce((acc, lv) => {
          if (lv === 0 || lv === 10) acc.push({ lv, rep: 0 });
          else { acc.push({ lv, rep: 1 }); acc.push({ lv, rep: 2 }); }
          return acc;
        }, []);

    const rows = [];
    steps.forEach((step) => {
      const lv = Number(step.lv) || 0;
      const rep = Number(step.rep) || 0;
      const baseClean = {
        lv, rep, due: 0, interval: 0, ease: 2.5,
        hard: false, lapses: 0, okCount: 0, wrongCount: 0,
      };
      const baseWrongHist = {
        lv, rep, due: 0, interval: 0, ease: 2.5,
        hard: lv < 3, lapses: 1, okCount: 0, wrongCount: 1,
      };

      let okCleanRes = null, okWrongRes = null, failRes = null;
      try {
        okCleanRes = s.applyAnswer({ ...baseClean }, true);
        if (lv > 0) okWrongRes = s.applyAnswer({ ...baseWrongHist }, true);
        failRes = s.applyAnswer({ ...baseClean }, false);
      } catch (_) { return; }

      const okCleanEntry = okCleanRes && okCleanRes.entry && typeof okCleanRes.entry === "object" ? okCleanRes.entry : okCleanRes;
      const okWrongEntry = okWrongRes && okWrongRes.entry && typeof okWrongRes.entry === "object" ? okWrongRes.entry : okWrongRes;
      const failEntry = failRes && failRes.entry && typeof failRes.entry === "object" ? failRes.entry : failRes;
      if (!okCleanEntry || !failEntry) return;

      rows.push({
        lv,
        rep,
        curLabel: formatLevelText(baseClean),
        okCleanLabel: (okCleanRes && okCleanRes.nextLabel) || formatLevelText(okCleanEntry),
        okCleanInterval: (okCleanRes && (okCleanRes.intervalShort || okCleanRes.intervalText)) || formatIntervalText(okCleanEntry.interval),
        okWrongLabel: okWrongEntry ? ((okWrongRes && okWrongRes.nextLabel) || formatLevelText(okWrongEntry)) : "",
        okWrongInterval: okWrongEntry ? ((okWrongRes && (okWrongRes.intervalShort || okWrongRes.intervalText)) || formatIntervalText(okWrongEntry.interval)) : "",
        failLabel: (failRes && failRes.nextLabel) || formatLevelText(failEntry),
        failInterval: (failRes && (failRes.intervalShort || failRes.intervalText)) || formatIntervalText(failEntry.interval),
      });
    });
    return rows;
  }

  function renderFallbackSrsGuideBody(container) {
    const rows = buildSrsGuideRows();
    const curItem = state.active ? state.queue[state.index] : null;
    const curProg = curItem && App.data ? App.data.getCardProgress(curItem.deckId, curItem.card) : null;
    const curLabel = curProg ? formatLevelText(curProg) : "";
    const curHasWrong = Boolean(curProg && (Number(curProg.wrongCount) > 0 || Number(curProg.lapses) > 0));

    let html =
      '<div class="field-hint" style="margin-bottom:8px;line-height:1.5;">' +
      "Bảng dưới được <b>tính trực tiếp từ logic SRS hiện tại</b> (tách rõ 2 nhánh khi đúng và lùi 2 nấc khi sai)." +
      "</div>";

    if (rows.length === 0) {
      html += '<div class="empty-box">Chưa đọc được bảng luật từ <code>App.srs</code>. Kiểm tra file <code>js02_srs.js</code>.</div>';
    } else {
      html +=
        '<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:0.82rem;">' +
        '<thead><tr style="border-bottom:1px solid #33333c;color:#a1a1aa;text-align:left;">' +
        '<th style="padding:7px 6px;">Mức hiện tại</th>' +
        '<th style="padding:7px 6px;color:#4ade80;">ĐÚNG (chưa từng sai)</th>' +
        '<th style="padding:7px 6px;color:#fbbf24;">ĐÚNG (đã từng sai)</th>' +
        '<th style="padding:7px 6px;color:#f87171;">SAI (lùi 2 nấc)</th></tr></thead><tbody>';

      rows.forEach((r) => {
        const isCurrent = Boolean(curLabel && r.curLabel === curLabel);
        const curTag = !isCurrent
          ? ""
          : curProg && Number(curProg.lv) > 0
          ? ' <span style="font-size:0.7rem;color:#7dd3fc;">(' + (curHasWrong ? "đang học • Nhánh 2" : "đang học • Nhánh 1") + ")</span>"
          : ' <span style="font-size:0.7rem;color:#7dd3fc;">(đang học)</span>';
        const lv10Suffix = r.lv === 10 ? " (+2n/lần)" : "";
        const okWrongCell = r.okWrongLabel
          ? '<td style="padding:7px 6px;color:#fde68a;">→ <b>' + escHtml(r.okWrongLabel) + '</b><div style="font-size:0.72rem;color:#a1a1aa;">Sau ' + escHtml(r.okWrongInterval) + lv10Suffix + "</div></td>"
          : '<td style="padding:7px 6px;color:#71717a;">—<div style="font-size:0.72rem;">(chỉ thẻ mới)</div></td>';

        html +=
          '<tr style="border-bottom:1px solid #26262e;' + (isCurrent ? "background:rgba(56,189,248,0.12);" : "") + '">' +
          '<td style="padding:7px 6px;white-space:nowrap;"><span class="lv-badge lv-' + r.lv + '">' + escHtml(r.curLabel) + "</span>" + curTag + "</td>" +
          '<td style="padding:7px 6px;color:#bbf7d0;">→ <b>' + escHtml(r.okCleanLabel) + '</b><div style="font-size:0.72rem;color:#a1a1aa;">Sau ' + escHtml(r.okCleanInterval) + lv10Suffix + "</div></td>" +
          okWrongCell +
          '<td style="padding:7px 6px;color:#fecaca;">→ <b>' + escHtml(r.failLabel) + '</b><div style="font-size:0.72rem;color:#a1a1aa;">Sau ' + escHtml(r.failInterval) + "</div></td></tr>";
      });
      html += "</tbody></table></div>";
    }

    html +=
      '<div style="margin-top:12px;padding:10px 12px;border-radius:12px;border:1px solid #2e2e36;background:#141418;font-size:0.78rem;color:#d4d4d8;line-height:1.55;">' +
      "<div>• <b>Đúng (Nhánh 1 — chưa từng sai):</b> từ <code>Lv0</code> nhảy thẳng <code>Lv2 2/2</code>; các bậc sau nhảy lên bậc chính kế tiếp ở bước <code>2/2</code> (tới <code>Lv10</code> thì cộng +2 ngày mỗi lần đúng).</div>" +
      "<div>• <b>Đúng (Nhánh 2 — đã từng sai ≥ 1 lần):</b> đi tuần tự từng bước <code>1/2 → 2/2</code> rồi mới sang bậc kế tiếp.</div>" +
      "<div>• <b>Trả lời sai:</b> bị lùi 2 nấc (giữ sàn tối thiểu <code>Lv1 1/2</code>) và đẩy về cuối vòng để hỏi lại.</div>" +
      "<div>• <b>Ấn giữ câu hỏi:</b> phóng to chữ để xem rõ Kanji / Kana.</div>" +
      "<div>• <b>Ấn giữ đáp án có dấu •••:</b> mở rộng / thu gọn ghi chú.</div>" +
      "<div>• <b>Phím tắt (PC):</b> <code>1–4</code> chọn • <code>Enter/Space</code> tiếp • <code>R</code> nghe • <code>E</code> sửa • <code>?</code> hướng dẫn • <code>Esc</code> đóng/thoát.</div></div>";

    container.innerHTML = html;
  }

  function ensureFallbackSrsGuideModal() {
    let modal = document.getElementById(SRS_GUIDE_MODAL_ID);
    if (modal) return modal;

    modal = document.createElement("div");
    modal.id = SRS_GUIDE_MODAL_ID;
    modal.className = "modal hidden";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "srs-guide-title");
    modal.innerHTML =
      '<div class="modal-backdrop" data-close-srs-guide="1"></div>' +
      '<div class="modal-dialog modal-lg">' +
      '<div class="modal-header"><div class="modal-title-wrap">' +
      '<h2 id="srs-guide-title">Cách lên / xuống Level (SRS)</h2>' +
      '<span class="modal-meta">Tự động đọc trực tiếp từ bộ quy tắc SRS hiện hành</span></div>' +
      '<button type="button" class="btn-modal-close" data-close-srs-guide="1" aria-label="Đóng">&times;</button></div>' +
      '<div class="modal-body" id="srs-guide-body"></div>' +
      '<div class="modal-footer"><button type="button" class="btn btn-primary" data-close-srs-guide="1">Đã hiểu</button></div></div>';

    modal.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-close-srs-guide]")) closeModalById(SRS_GUIDE_MODAL_ID);
    });
    document.body.appendChild(modal);
    return modal;
  }

  function openSrsGuide() {
    pauseTimers();
    if (App.srsGuide && typeof App.srsGuide.open === "function") {
      App.srsGuide.open();
      return;
    }
    const existing = document.getElementById(SRS_GUIDE_MODAL_ID);
    if (existing) {
      const body = existing.querySelector("#srs-guide-body");
      if (body && !existing.getAttribute("data-managed-by")) renderFallbackSrsGuideBody(body);
      openModalById(SRS_GUIDE_MODAL_ID);
      return;
    }
    const modal = ensureFallbackSrsGuideModal();
    const body = modal.querySelector("#srs-guide-body");
    if (body) renderFallbackSrsGuideBody(body);
    openModalById(SRS_GUIDE_MODAL_ID);
  }

  /* ==================== TIỆN ÍCH & TIMER ==================== */

  function shuffleArray(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  function insertRandomly(arr, newItems) {
    newItems.forEach((it) => {
      const pos = Math.floor(Math.random() * (arr.length + 1));
      arr.splice(pos, 0, it);
    });
  }

  function trimFromEnd(arr, predicate, removeCount) {
    let removed = 0;
    for (let i = arr.length - 1; i >= 0 && removed < removeCount; i--) {
      if (predicate(arr[i])) {
        arr.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  }

  function clearAutoNext() {
    if (state.autoNextTimer) { clearTimeout(state.autoNextTimer); state.autoNextTimer = null; }
  }

  function clearAutoPlay() {
    if (state.autoPlayTimer) { clearTimeout(state.autoPlayTimer); state.autoPlayTimer = null; }
  }

  function pauseTimers() {
    clearAutoNext();
    clearAutoPlay();
    cancelOptionHold();
    hideZoomOverlay();
  }

  function scheduleAutoPlay(forceJapanese) {
    clearAutoPlay();
    const settings = getSettings();
    if (!settings.autoPlayAudio) return;

    const parsedDelay = Number(settings.autoPlayDelayMs);
    const delay = Math.round(clampNum(Number.isFinite(parsedDelay) ? parsedDelay : 0, 0, 10000));
    if (delay <= 0) {
      if (state.active && !getTopOpenModal()) speakCurrentPrompt(forceJapanese);
      return;
    }

    const expectedIdx = state.index;
    const expectedItem = state.queue[state.index];
    const expectedAnswered = state.answered;

    state.autoPlayTimer = setTimeout(() => {
      state.autoPlayTimer = null;
      if (!state.active) return;
      if (state.index !== expectedIdx || state.queue[state.index] !== expectedItem) return;
      if (state.answered !== expectedAnswered) return;
      if (getTopOpenModal()) return;
      speakCurrentPrompt(forceJapanese);
    }, delay);
  }

  function clearHoldTimer() {
    if (state.holdTimer) { clearTimeout(state.holdTimer); state.holdTimer = null; }
    state.holdStart = null;
  }

  function cancelOptionHold() {
    if (state.optHoldTimer) { clearTimeout(state.optHoldTimer); state.optHoldTimer = null; }
    if (state.optHoldBtn) { state.optHoldBtn.classList.remove("holding"); state.optHoldBtn = null; }
    state.optHoldStart = null;
    if (state.optHoldTriggered) {
      state.suppressOptClickUntil = Date.now() + 450;
      state.optHoldTriggered = false;
    }
  }

  function hideZoomOverlay() {
    clearHoldTimer();
    if (!state.zoomActive) return;
    state.zoomActive = false;
    const els = getEls();
    if (els.zoomOverlay) els.zoomOverlay.classList.add("hidden");
  }

  function showZoomOverlay(mainText, subText) {
    const els = getEls();
    if (!els.zoomOverlay) return;
    clearAutoNext();
    state.zoomActive = true;
    if (els.zoomMain) els.zoomMain.textContent = mainText || "";
    if (els.zoomSub) {
      els.zoomSub.textContent = subText || "";
      els.zoomSub.classList.toggle("hidden", !subText);
    }
    els.zoomOverlay.classList.remove("hidden");
  }

  function resolveSessionLimit(totalAvailable, overrideSize) {
    const size = overrideSize !== undefined ? String(overrideSize) : (getSettings().sessionSize || "20");
    if (size === "all") return totalAvailable;
    return Math.min(totalAvailable, Math.max(1, parseInt(size, 10) || 20));
  }

  function pickDirection(overrideMode) {
    const mode = overrideMode || getSettings().quizMode || "ja_to_vi";
    if (mode === "vi_to_ja") return "vi_to_ja";
    if (mode === "mixed") return Math.random() < 0.5 ? "ja_to_vi" : "vi_to_ja";
    return "ja_to_vi";
  }

  function buildPoolFromLoadedDecks(primaryCards) {
    const pool = primaryCards.slice();
    if (pool.length < 12 && App.data) {
      App.data.getAllDecks().forEach((d) => {
        const cached = Array.isArray(d.cards) && d.cards.length > 0
          ? d.cards
          : (typeof App.data.getCachedDeckCards === "function" ? App.data.getCachedDeckCards(d.id) : null);
        if (Array.isArray(cached) && cached.length > 0) pool.push.apply(pool, cached);
      });
    }
    return pool;
  }

  function ensureDistractorPool(basePool) {
    if (basePool.length >= 6 || !App.data) return Promise.resolve(basePool);
    const fallbackDeck = App.data.getAllDecks().find((d) => d.count >= 12);
    if (!fallbackDeck) return Promise.resolve(basePool);
    return App.data.loadDeckCards(fallbackDeck.id, false)
      .then((cards) => basePool.concat(cards || []))
      .catch(() => basePool);
  }

  function buildOptions(item) {
    const dir = item.direction;
    const targetCard = item.card;
    const targetCk = cleanDeckKey(item.deckId || targetCard.deckId);

    const toOption = (card, isCorrect) => dir === "vi_to_ja"
      ? { text: card.displayMain || card.front, sub: card.displaySub || "", isCorrect, refCard: card }
      : { text: card.back, sub: "", isCorrect, refCard: card };

    const correctOpt = toOption(targetCard, true);
    const usedKeys = new Set();
    const keyOf = (opt) => normalizeTextKey(opt.text + "|" + opt.sub);
    usedKeys.add(keyOf(correctOpt));

    const distractors = [];
    const candidates = shuffleArray(state.poolCards);
    for (let i = 0; i < candidates.length && distractors.length < 3; i++) {
      const c = candidates[i];
      if (!c || c === targetCard) continue;
      if (cleanDeckKey(c.deckId) === targetCk && targetCard.key !== undefined && c.key === targetCard.key) continue;
      const opt = toOption(c, false);
      const k = keyOf(opt);
      if (!opt.text || usedKeys.has(k)) continue;
      usedKeys.add(k);
      distractors.push(opt);
    }

    while (distractors.length < 3) {
      distractors.push({ text: "—", sub: "", isCorrect: false, refCard: null });
    }
    return shuffleArray([correctOpt].concat(distractors));
  }

  /*
   * Ưu tiên ôn chéo theo khoảng cách cây thư mục (up, down):
   * - Đang ở A/    : cùng A (0,0) -> con A/B (0,1) -> cháu A/B/B1 (0,2) -> gốc data/ (1,0) -> thư mục khác C/ (1,1)
   * - Đang ở A/B/  : cùng A/B (0,0) -> con A/B/* (0,1) -> cha A/ (1,0) -> anh em A/B2 (1,1) -> con anh em (1,2) -> gốc data/ (2,0) -> C/ (2,1)
   * Duyệt tuần tự từng tầng: hết thẻ đến hạn ở tầng trên mà chưa đủ limit mới xuống tầng sau.
   */
  function loadCrossDeckDueCards(excludeDeckId, limit, nowSec, excludeKeys) {
    if (limit <= 0 || !App.data) return Promise.resolve([]);
    const excludeCk = cleanDeckKey(excludeDeckId);
    const targetDeck = App.data.getDeckById(excludeDeckId);
    const targetFolder = targetDeck
      ? getDeckFolderPath(targetDeck)
      : getDeckFolderPath({ id: excludeDeckId });
    const progByDeck = (App.storage && App.storage.getState().progress) || {};
    const statsOpts = getStatsOptions(nowSec);

    const tierMap = new Map();
    statsOpts.allDecks
      .filter((d) => cleanDeckKey(d.id) !== excludeCk)
      .forEach((d) => {
        const stats = computeDeckStats(d, progByDeck, statsOpts);
        if (!stats || stats.due <= 0) return;
        const candFolder = getDeckFolderPath(d);
        const dist = getFolderDistance(targetFolder, candFolder);
        const tierKey = dist.up + ":" + dist.down;
        if (!tierMap.has(tierKey)) {
          tierMap.set(tierKey, { up: dist.up, down: dist.down, items: [] });
        }
        tierMap.get(tierKey).items.push({ deck: d, dueCount: stats.due });
      });

    const tiers = Array.from(tierMap.values()).sort((a, b) =>
      a.up !== b.up ? a.up - b.up : a.down - b.down
    );
    if (tiers.length === 0) return Promise.resolve([]);

    const collected = [];
    const seenCards = new Set(excludeKeys || []);

    function processTier(tierIdx) {
      if (collected.length >= limit || tierIdx >= tiers.length) {
        return Promise.resolve(collected.slice(0, limit));
      }
      const tier = tiers[tierIdx];
      tier.items.sort((a, b) => b.dueCount - a.dueCount);
      const deckIds = tier.items.map((x) => x.deck.id);

      return App.data
        .loadMultipleDecks(deckIds, false)
        .then((results) => {
          const tierDue = [];
          (results || []).forEach((res) => {
            if (!res) return;
            const resCk = cleanDeckKey(res.deckId);
            if (!resCk || resCk === excludeCk) return;
            const deck = App.data.getDeckById(res.deckId);
            const deckName = deck ? deck.name : res.deckId;
            (res.cards || []).forEach((card) => {
              if (!card) return;
              const cardUniqueKey = getCardUniqueKey(res.deckId, card);
              if (cardUniqueKey && seenCards.has(cardUniqueKey)) return;

              const p = App.data.getCardProgress(res.deckId, card);
              if (isDueCard(p, nowSec)) {
                if (cardUniqueKey) seenCards.add(cardUniqueKey);
                tierDue.push({
                  deckId: res.deckId,
                  deckName,
                  card,
                  due: Number(p.due) || 0,
                  isCrossDeck: true,
                });
              }
            });
          });

          // Trong từng tầng riêng biệt, ưu tiên thẻ quá hạn lâu nhất (due nhỏ nhất)
          tierDue.sort((a, b) => a.due - b.due);
          const need = limit - collected.length;
          if (need > 0 && tierDue.length > 0) {
            collected.push.apply(collected, tierDue.slice(0, need));
          }
          return processTier(tierIdx + 1);
        })
        .catch(() => processTier(tierIdx + 1));
    }

    return processTier(0);
  }

  function flushSyncIfDirty() {
    if (!App.storage || !App.data) return;
    const st = App.storage.getState();
    const hasDirty = Object.keys(st.dirtyDecks || {}).some((k) => st.dirtyDecks[k]);
    if (hasDirty && App.storage.getEffectiveSyncUrl()) App.data.syncNow({ full: false }).catch(() => {});
  }

  function launchSession(items, poolCards, title, origin, settingsSnap) {
    if (!items || items.length === 0) {
      showToast("Không có thẻ nào phù hợp để ôn tập.", "info");
      return Promise.resolve();
    }
    const appliedSnap = settingsSnap || snapshotLiveSettings(getSettings());
    return ensureDistractorPool(poolCards).then((fullPool) => {
      state.sessionId += 1;
      state.liveSyncSeq += 1;
      state.active = true;
      state.modeTitle = title || "Ôn tập";
      state.origin = origin || null;
      state.lastAppliedSettings = Object.assign({}, appliedSnap);
      state.settingsDirtyWhileOpen = false;
      state.poolCards = fullPool;
      state.queue = items.map((it) => ({
        deckId: it.deckId,
        deckName: it.deckName || it.deckId,
        card: it.card,
        isCrossDeck: Boolean(it.isCrossDeck),
        direction: pickDirection(appliedSnap.quizMode),
        isRetry: false,
      }));
      state.index = 0;
      state.answered = false;
      state.lastResult = null;
      state.stats = { correct: 0, wrong: 0, wrongItems: [] };

      const els = getEls();
      if (els.playArea) els.playArea.classList.remove("hidden");
      if (els.summaryArea) els.summaryArea.classList.add("hidden");
      const ui = getUi();
      if (ui && typeof ui.showScreen === "function") ui.showScreen("screen-quiz");
      renderCurrentQuestion();
    });
  }

  /* ==================== CẬP NHẬT LIVE KHI ĐỔI CÀI ĐẶT ==================== */

  function pickModeExtras(unseenItems, mode, shuffleNew, isFallback, nowSec) {
    const due = [], fresh = [], learned = [];
    unseenItems.forEach((it) => {
      const p = App.data.getCardProgress(it.deckId, it.card);
      if (p.lv <= 0) fresh.push(it);
      else if (isDueCard(p, nowSec)) due.push(Object.assign({ due: p.due }, it));
      else learned.push(Object.assign({ due: p.due }, it));
    });
    due.sort((a, b) => a.due - b.due);
    learned.sort((a, b) => a.due - b.due);
    const freshList = shuffleNew ? shuffleArray(fresh) : fresh;

    if (mode === "due") return due;
    if (mode === "new") return freshList;
    if (mode === "all") return due.concat(freshList, learned);
    const smartList = due.concat(freshList);
    if (smartList.length > 0) return smartList;
    return isFallback ? learned : [];
  }

  function applyLiveSettingsUpdate(prevSnap, nextSnap) {
    if (!state.active || state.loading || !state.origin) {
      state.lastAppliedSettings = Object.assign({}, nextSnap);
      return;
    }
    const els = getEls();
    if (els.summaryArea && !els.summaryArea.classList.contains("hidden")) {
      state.lastAppliedSettings = Object.assign({}, nextSnap);
      return;
    }

    const crossChanged = prevSnap.crossCount !== nextSnap.crossCount;
    const sizeChanged = prevSnap.sessionSize !== nextSnap.sessionSize;
    const modeChanged = prevSnap.quizMode !== nextSnap.quizMode;
    if (!crossChanged && !sizeChanged && !modeChanged) return;

    state.lastAppliedSettings = Object.assign({}, nextSnap);

    if (modeChanged) {
      for (let i = state.index + 1; i < state.queue.length; i++) {
        state.queue[i].direction = pickDirection(nextSnap.quizMode);
      }
    }

    const origin = state.origin;
    const mode = origin.mode || "smart";
    const doCross = origin.type === "deck" && mode === "smart" && crossChanged;
    const doSize = sizeChanged;

    if (!doCross && !doSize) {
      if (modeChanged) showToast("Đã đổi chiều câu hỏi cho các thẻ còn lại.", "info");
      return;
    }

    const seq = ++state.liveSyncSeq;
    const expectedSessionId = state.sessionId;
    const nowSec = getNowSec();

    let primaryPromise = Promise.resolve(null);
    if (doSize && App.data) {
      if (origin.type === "deck") {
        primaryPromise = App.data.loadDeckCards(origin.deckId, false)
          .then((cards) => {
            const deck = App.data.getDeckById(origin.deckId);
            const deckName = deck ? deck.name : origin.deckId;
            return (cards || []).map((card) => ({ deckId: origin.deckId, deckName, card }));
          })
          .catch(() => null);
      } else if (origin.type === "folder") {
        const deckIds = Array.isArray(origin.deckIds) && origin.deckIds.length > 0
          ? origin.deckIds
          : (App.data.getDecksInFolderTree(origin.folderPath) || []).map((d) => d.id);
        primaryPromise = App.data.loadMultipleDecks(deckIds, false)
          .then((results) => {
            const list = [];
            (results || []).forEach((res) => {
              const deck = App.data.getDeckById(res.deckId);
              const deckName = deck ? deck.name : res.deckId;
              (res.cards || []).forEach((card) => list.push({ deckId: res.deckId, deckName, card }));
            });
            return list;
          })
          .catch(() => null);
      } else if (origin.type === "global") {
        const progByDeck = (App.storage && App.storage.getState().progress) || {};
        const statsOpts = getStatsOptions(nowSec);
        const dueDecks = statsOpts.allDecks.filter((d) => computeDeckStats(d, progByDeck, statsOpts).due > 0);
        primaryPromise = dueDecks.length === 0
          ? Promise.resolve([])
          : App.data.loadMultipleDecks(dueDecks.map((d) => d.id), false)
              .then((results) => {
                const list = [];
                (results || []).forEach((res) => {
                  const deck = App.data.getDeckById(res.deckId);
                  const deckName = deck ? deck.name : res.deckId;
                  (res.cards || []).forEach((card) => list.push({ deckId: res.deckId, deckName, card }));
                });
                return list;
              })
              .catch(() => null);
      } else if (origin.type === "custom") {
        primaryPromise = Promise.resolve(Array.isArray(origin.items) ? origin.items.slice() : []);
      }
    }

    let crossPromise = Promise.resolve(null);
    if (doCross) {
      const headNow = state.queue.slice(0, state.index + 1);
      const tailNow = state.queue.slice(state.index + 1);
      const doneCrossNow = headNow.filter((it) => it.isCrossDeck && !it.isRetry).length;
      const tailCrossNow = tailNow.filter((it) => it.isCrossDeck && !it.isRetry).length;
      const targetTailCrossNow = Math.max(0, nextSnap.crossCount - doneCrossNow);
      const needCrossNow = targetTailCrossNow - tailCrossNow;
      if (needCrossNow > 0) {
        const excludeCrossKeys = new Set();
        state.queue.forEach((it) => {
          if (!it || !it.isCrossDeck) return;
          const k = getCardUniqueKey(it.deckId, it.card);
          if (k) excludeCrossKeys.add(k);
        });
        crossPromise = loadCrossDeckDueCards(origin.deckId, needCrossNow, nowSec, excludeCrossKeys)
          .catch(() => []);
      } else {
        crossPromise = Promise.resolve([]);
      }
    }

    Promise.all([primaryPromise, crossPromise]).then(([primaryItems, fetchedCross]) => {
      if (seq !== state.liveSyncSeq || state.sessionId !== expectedSessionId || !state.active) return;
      const curEls = getEls();
      if (curEls.summaryArea && !curEls.summaryArea.classList.contains("hidden")) return;

      const head = state.queue.slice(0, state.index + 1);
      const tail = state.queue.slice(state.index + 1);
      const nonRetryTail = tail.filter((it) => !it.isRetry);
      const tailRetry = tail.filter((it) => it.isRetry);

      const queuedPrimaryKeys = new Set();
      const queuedPrimaryRefs = new Set();
      const queuedCrossKeys = new Set();
      const queuedCrossRefs = new Set();

      head.concat(tail).forEach((it) => {
        if (!it || !it.card) return;
        const k = getCardUniqueKey(it.deckId, it.card);
        if (it.isCrossDeck) {
          queuedCrossRefs.add(it.card);
          if (k) queuedCrossKeys.add(k);
        } else {
          queuedPrimaryRefs.add(it.card);
          if (k) queuedPrimaryKeys.add(k);
        }
      });

      const newPoolCards = [];
      let deckDelta = 0;
      let crossDelta = 0;
      let crossRequestedAdd = 0;
      let crossShortfall = false;

      if (doSize && Array.isArray(primaryItems)) {
        const donePrimary = head.filter((it) => !it.isCrossDeck && !it.isRetry).length;
        const curTailPrimaryCount = nonRetryTail.filter((it) => !it.isCrossDeck).length;

        const unseen = primaryItems.filter((it) => {
          if (!it || !it.card) return false;
          const k = getCardUniqueKey(it.deckId, it.card);
          return !queuedPrimaryRefs.has(it.card) && (!k || !queuedPrimaryKeys.has(k));
        });

        let extras = [];
        if (origin.type === "global") {
          extras = unseen
            .map((it) => {
              const p = App.data.getCardProgress(it.deckId, it.card);
              return isDueCard(p, nowSec) ? Object.assign({ due: p.due }, it) : null;
            })
            .filter(Boolean)
            .sort((a, b) => a.due - b.due);
        } else if (origin.type === "custom") {
          extras = nextSnap.shuffleOptions ? shuffleArray(unseen) : unseen;
        } else {
          extras = pickModeExtras(unseen, mode, nextSnap.shuffleOptions, Boolean(origin.isReviewFallback), nowSec);
        }

        const totalAvailable = donePrimary + curTailPrimaryCount + extras.length;
        const targetTotal = resolveSessionLimit(totalAvailable, nextSnap.sessionSize);
        const targetTailPrimary = Math.max(0, targetTotal - donePrimary);

        if (curTailPrimaryCount > targetTailPrimary) {
          const removed = trimFromEnd(nonRetryTail, (it) => !it.isCrossDeck, curTailPrimaryCount - targetTailPrimary);
          deckDelta = -removed;
        } else if (curTailPrimaryCount < targetTailPrimary) {
          const addSlice = extras.slice(0, targetTailPrimary - curTailPrimaryCount);
          const newItems = addSlice.map((it) => {
            newPoolCards.push(it.card);
            return {
              deckId: it.deckId,
              deckName: it.deckName || it.deckId,
              card: it.card,
              isCrossDeck: Boolean(it.isCrossDeck),
              direction: pickDirection(nextSnap.quizMode),
              isRetry: false,
            };
          });
          insertRandomly(nonRetryTail, newItems);
          deckDelta = newItems.length;
        }
      }

      if (doCross) {
        const doneCross = head.filter((it) => it.isCrossDeck && !it.isRetry).length;
        const curTailCrossCount = nonRetryTail.filter((it) => it.isCrossDeck).length;
        const targetTailCross = Math.max(0, nextSnap.crossCount - doneCross);

        if (curTailCrossCount > targetTailCross) {
          const removed = trimFromEnd(nonRetryTail, (it) => it.isCrossDeck, curTailCrossCount - targetTailCross);
          crossDelta = -removed;
        } else if (curTailCrossCount < targetTailCross) {
          const need = targetTailCross - curTailCrossCount;
          crossRequestedAdd = need;
          const usable = (fetchedCross || []).filter((it) => {
            if (!it || !it.card) return false;
            const k = getCardUniqueKey(it.deckId, it.card);
            return !queuedCrossRefs.has(it.card) && (!k || !queuedCrossKeys.has(k));
          }).slice(0, need);

          if (usable.length < need) crossShortfall = true;

          const newCrossItems = usable.map((it) => {
            newPoolCards.push(it.card);
            return {
              deckId: it.deckId,
              deckName: it.deckName || it.deckId,
              card: it.card,
              isCrossDeck: true,
              direction: pickDirection(nextSnap.quizMode),
              isRetry: false,
            };
          });
          insertRandomly(nonRetryTail, newCrossItems);
          crossDelta = newCrossItems.length;
        }
      }

      state.queue = head.concat(nonRetryTail, tailRetry);
      newPoolCards.forEach((c) => {
        if (c && !state.poolCards.includes(c)) state.poolCards.push(c);
      });
      updateCounterAndProgress(curEls);

      const parts = [];
      if (deckDelta !== 0) parts.push((deckDelta > 0 ? "+" : "") + deckDelta + " thẻ bài");
      if (crossDelta !== 0) {
        parts.push((crossDelta > 0 ? "+" : "") + crossDelta + " ôn chéo" + (crossShortfall ? " (hết thẻ đến hạn bài khác)" : ""));
      }
      if (parts.length > 0) {
        showToast("Đã cập nhật vòng học (" + parts.join(", ") + ") • tổng " + state.queue.length + " thẻ", "info");
      } else if (crossRequestedAdd > 0 && crossDelta === 0) {
        showToast("Không còn thẻ đến hạn ở bài khác để trộn thêm.", "info");
      } else if (modeChanged) {
        showToast("Đã đổi chiều câu hỏi cho các thẻ còn lại.", "info");
      }
    });
  }

  /* ==================== KHỞI TẠO PHIÊN HỌC ==================== */

  function startDeck(deckId, opts) {
    const options = opts && typeof opts === "object" ? opts : {};
    const mode = options.mode || (options.onlyDue ? "due" : "smart");
    const deck = App.data ? App.data.getDeckById(deckId) : null;
    if (!deck) { showToast("Không tìm thấy bài học.", "error"); return; }
    if (state.loading) return;
    state.loading = true;

    const nowSec = getNowSec();
    const settings = getSettings();
    const settingsSnap = snapshotLiveSettings(settings);
    const shuffleNew = settingsSnap.shuffleOptions;
    const crossLimit = resolveCrossLimit(mode, settings);

    Promise.all([
      App.data.loadDeckCards(deck.id, false),
      loadCrossDeckDueCards(deck.id, crossLimit, nowSec),
    ])
      .then(([cards, crossItems]) => {
        if (!cards || cards.length === 0) { showToast("Bài học này chưa có thẻ nào.", "info"); return null; }

        const due = [], fresh = [], learnedNotDue = [];
        cards.forEach((card) => {
          const p = App.data.getCardProgress(deck.id, card);
          if (p.lv <= 0) fresh.push({ deckId: deck.id, deckName: deck.name, card, due: 0 });
          else if (isDueCard(p, nowSec)) due.push({ deckId: deck.id, deckName: deck.name, card, due: p.due });
          else learnedNotDue.push({ deckId: deck.id, deckName: deck.name, card, due: p.due });
        });

        due.sort((a, b) => a.due - b.due);
        learnedNotDue.sort((a, b) => a.due - b.due);
        const freshList = shuffleNew ? shuffleArray(fresh) : fresh;

        let chosen = [], title = deck.name, isReviewFallback = false;
        if (mode === "due") { chosen = due; title = deck.name + " • Đến hạn"; }
        else if (mode === "new") { chosen = freshList; title = deck.name + " • Từ mới"; }
        else if (mode === "all") { chosen = due.concat(freshList, learnedNotDue); title = deck.name + " • Toàn bài"; }
        else {
          chosen = due.concat(freshList);
          if (chosen.length === 0) {
            chosen = learnedNotDue;
            title = deck.name + " • Ôn củng cố";
            isReviewFallback = true;
          }
        }

        chosen = chosen.slice(0, resolveSessionLimit(chosen.length, settingsSnap.sessionSize));
        if (crossItems.length > 0 && mode === "smart") chosen = shuffleArray(chosen.concat(crossItems));

        const pool = buildPoolFromLoadedDecks(cards.concat(crossItems.map((it) => it.card)));
        return launchSession(
          chosen, pool, title,
          { type: "deck", deckId: deck.id, mode, isReviewFallback },
          settingsSnap
        );
      })
      .catch((err) => showToast("Lỗi tải bài học: " + (err.message || err), "error"))
      .finally(() => { state.loading = false; });
  }

  // Hỗ trợ cả startFolder(path, { mode, onlyDue }) lẫn startFolder(path, decks[], { onlyDue }) từ js05
  function startFolder(folderPath, optsOrDecks, extraOpts) {
    let explicitDecks = null, options = {};
    if (Array.isArray(optsOrDecks)) {
      explicitDecks = optsOrDecks;
      options = extraOpts && typeof extraOpts === "object" ? extraOpts : {};
    } else if (optsOrDecks && typeof optsOrDecks === "object") {
      options = optsOrDecks;
    }

    const mode = options.mode || (options.onlyDue ? "due" : "smart");
    const decks = explicitDecks && explicitDecks.length > 0
      ? explicitDecks
      : (App.data ? App.data.getDecksInFolderTree(folderPath) : []);
    if (decks.length === 0) { showToast("Thư mục này chưa có bài học nào.", "info"); return; }
    if (state.loading) return;
    state.loading = true;

    const nowSec = getNowSec();
    const settingsSnap = snapshotLiveSettings(getSettings());
    const shuffleNew = settingsSnap.shuffleOptions;

    App.data.loadMultipleDecks(decks.map((d) => d.id), false)
      .then((results) => {
        const due = [], fresh = [], learnedNotDue = [], allCards = [];
        results.forEach((res) => {
          const deck = App.data.getDeckById(res.deckId);
          const deckName = deck ? deck.name : res.deckId;
          (res.cards || []).forEach((card) => {
            allCards.push(card);
            const p = App.data.getCardProgress(res.deckId, card);
            if (p.lv <= 0) fresh.push({ deckId: res.deckId, deckName, card, due: 0 });
            else if (isDueCard(p, nowSec)) due.push({ deckId: res.deckId, deckName, card, due: p.due });
            else learnedNotDue.push({ deckId: res.deckId, deckName, card, due: p.due });
          });
        });

        due.sort((a, b) => a.due - b.due);
        learnedNotDue.sort((a, b) => a.due - b.due);
        const freshList = shuffleNew ? shuffleArray(fresh) : fresh;

        let chosen = mode === "due" ? due : due.concat(freshList);
        let isReviewFallback = false;
        if (chosen.length === 0 && mode !== "due") {
          chosen = learnedNotDue;
          isReviewFallback = true;
        }
        chosen = chosen.slice(0, resolveSessionLimit(chosen.length, settingsSnap.sessionSize));
        const label = folderPath || "Thư viện";

        return launchSession(
          chosen, allCards,
          mode === "due" ? label + " • Đến hạn" : "Thư mục: " + label,
          { type: "folder", folderPath, mode, deckIds: decks.map((d) => d.id), isReviewFallback },
          settingsSnap
        );
      })
      .catch((err) => showToast("Lỗi tải thư mục: " + (err.message || err), "error"))
      .finally(() => { state.loading = false; });
  }

  function startGlobalDue() {
    const nowSec = getNowSec();
    const settingsSnap = snapshotLiveSettings(getSettings());
    const progByDeck = (App.storage && App.storage.getState().progress) || {};
    const statsOpts = getStatsOptions(nowSec);
    const dueDecks = statsOpts.allDecks.filter((d) => computeDeckStats(d, progByDeck, statsOpts).due > 0);
    if (dueDecks.length === 0) { showToast("Hiện không có từ nào đến hạn ôn.", "info"); return; }
    if (state.loading) return;
    state.loading = true;

    App.data.loadMultipleDecks(dueDecks.map((d) => d.id), false)
      .then((results) => {
        const due = [], allCards = [];
        results.forEach((res) => {
          const deck = App.data.getDeckById(res.deckId);
          const deckName = deck ? deck.name : res.deckId;
          (res.cards || []).forEach((card) => {
            allCards.push(card);
            const p = App.data.getCardProgress(res.deckId, card);
            if (isDueCard(p, nowSec)) due.push({ deckId: res.deckId, deckName, card, due: p.due });
          });
        });
        due.sort((a, b) => a.due - b.due);
        return launchSession(
          due.slice(0, resolveSessionLimit(due.length, settingsSnap.sessionSize)),
          buildPoolFromLoadedDecks(allCards),
          "Tất cả từ đến hạn", { type: "global" },
          settingsSnap
        );
      })
      .catch((err) => showToast("Lỗi tải từ đến hạn: " + (err.message || err), "error"))
      .finally(() => { state.loading = false; });
  }

  function startCustomItems(items, titleOrOpts) {
    const title = typeof titleOrOpts === "string"
      ? titleOrOpts : (titleOrOpts && titleOrOpts.title) || "Ôn tùy chọn";
    const normalized = (items || []).filter((it) => it && it.card).map((it) => {
      const deckId = it.deckId || it.card.deckId || "";
      const deck = deckId && App.data ? App.data.getDeckById(deckId) : null;
      return { deckId, deckName: it.deckName || (deck ? deck.name : deckId), card: it.card, isCrossDeck: Boolean(it.isCrossDeck) };
    });
    if (normalized.length === 0) { showToast("Danh sách đang trống.", "info"); return; }

    const settingsSnap = snapshotLiveSettings(getSettings());
    const pool = buildPoolFromLoadedDecks(normalized.map((it) => it.card));
    const list = settingsSnap.shuffleOptions ? shuffleArray(normalized) : normalized.slice();
    launchSession(
      list.slice(0, resolveSessionLimit(list.length, settingsSnap.sessionSize)),
      pool, title, { type: "custom", items: normalized, title },
      settingsSnap
    );
  }

  /* ==================== HIỂN THỊ CÂU HỎI & XỬ LÝ TRẢ LỜI ==================== */

  function getQuestionTextAndLang(item) {
    if (item.direction === "vi_to_ja") {
      return { main: item.card.back, sub: "", speakText: item.card.back, lang: "vi-VN" };
    }
    return {
      main: item.card.displayMain || item.card.front,
      sub: item.card.displaySub || "",
      speakText: item.card.speechText || item.card.displayMain || item.card.front,
      lang: "ja-JP",
    };
  }

  function speakCurrentPrompt(forceJapanese) {
    const item = state.queue[state.index];
    if (!item || !App.audio || typeof App.audio.speak !== "function") return;
    const els = getEls();
    if (forceJapanese || state.answered) {
      App.audio.speak(item.card.speechText || item.card.displayMain || item.card.front, { lang: "ja-JP", button: els.btnSpeak, silentFail: true });
      return;
    }
    const q = getQuestionTextAndLang(item);
    App.audio.speak(q.speakText, { lang: q.lang, button: els.btnSpeak, silentFail: true });
  }

  function splitOptionLines(rawText) {
    const raw = String(rawText || "").replace(/\r\n?/g, "\n");
    const idx = raw.indexOf("\n");
    if (idx === -1) return null;
    const line1 = raw.slice(0, idx).trim();
    const rest = raw.slice(idx + 1).replace(/^\n+/, "").trim();
    return line1 && rest ? { line1, rest } : null;
  }

  function getOptionParts(opt) {
    const text = String((opt && opt.text) || "");
    const sub = String((opt && opt.sub) || "").trim();
    const split = splitOptionLines(text);
    if (sub && split) return { main: split.line1, note: split.rest + "\n" + sub, hasNote: true };
    if (sub) return { main: text.trim(), note: sub, hasNote: true };
    if (split) return { main: split.line1, note: split.rest, hasNote: true };
    return { main: text, note: "", hasNote: false };
  }

  function renderOptionBodyHtml(opt, idx) {
    const keyLabel = OPTION_KEYS[idx] || String(idx + 1);
    const parts = getOptionParts(opt);
    if (parts.hasNote) {
      return (
        '<span class="quiz-opt-key">' + keyLabel + "</span>" +
        '<span class="quiz-opt-body"><span class="opt-head-row">' +
        '<span class="quiz-opt-main">' + escHtml(parts.main) + "</span>" +
        '<span class="option-note-badge" aria-hidden="true">•••</span></span>' +
        '<span class="quiz-opt-sub opt-line-note">' + escHtml(parts.note) + "</span></span>"
      );
    }
    return (
      '<span class="quiz-opt-key">' + keyLabel + "</span>" +
      '<span class="quiz-opt-body"><span class="quiz-opt-main">' + escHtml(parts.main) + "</span></span>"
    );
  }

  function renderOptionsHtml() {
    return state.currentOptions.map((opt, idx) => {
      const parts = getOptionParts(opt);
      return '<button type="button" class="quiz-opt' + (parts.hasNote ? " has-note" : "") + '" data-opt-idx="' + idx + '">' + renderOptionBodyHtml(opt, idx) + "</button>";
    }).join("");
  }

  function renderQuestionTextOnly() {
    const els = getEls();
    const item = state.queue[state.index];
    if (!item) return;
    const q = getQuestionTextAndLang(item);
    if (els.qMain) els.qMain.textContent = q.main;
    if (els.qSub) { els.qSub.textContent = q.sub; els.qSub.classList.toggle("hidden", !q.sub); }
    if (els.bannerDetail) { els.bannerDetail.textContent = ""; els.bannerDetail.classList.add("hidden"); }
  }

  function updateCounterAndProgress(els) {
    if (els.counterEl) els.counterEl.textContent = state.index + 1 + " / " + state.queue.length;
    if (els.progressFill) els.progressFill.style.width = Math.round((state.index / Math.max(1, state.queue.length)) * 100) + "%";
  }

  function renderCurrentQuestion() {
    clearAutoNext();
    clearAutoPlay();
    cancelOptionHold();
    state.suppressOptClickUntil = 0;
    hideZoomOverlay();

    if (state.index >= state.queue.length) { showSummary(); return; }

    const els = getEls();
    const item = state.queue[state.index];
    const prog = App.data.getCardProgress(item.deckId, item.card);

    state.answered = false;
    state.lastResult = null;
    state.currentOptions = buildOptions(item);

    if (els.titleEl) els.titleEl.textContent = state.modeTitle;
    updateCounterAndProgress(els);

    if (els.badgeCross) {
      els.badgeCross.classList.toggle("hidden", !item.isCrossDeck);
      els.badgeCross.textContent = item.isCrossDeck ? "Ôn chéo • " + item.deckName : "";
    }
    if (els.badgeLevel) {
      els.badgeLevel.textContent = formatLevelText(prog);
      els.badgeLevel.className = "lv-badge lv-" + (prog.lv || 0);
      els.badgeLevel.title = "Chạm để xem cách lên / xuống Level SRS";
    }
    if (els.banner) { els.banner.classList.add("hidden"); els.banner.classList.remove("is-correct", "is-wrong"); }
    if (els.bannerStatus) { els.bannerStatus.textContent = ""; els.bannerStatus.classList.add("hidden"); }
    if (els.bannerDetail) { els.bannerDetail.textContent = ""; els.bannerDetail.classList.add("hidden"); }
    if (els.btnBannerEdit) els.btnBannerEdit.classList.add("hidden");

    renderQuestionTextOnly();
    if (els.optionsWrap) els.optionsWrap.innerHTML = renderOptionsHtml();
    scheduleAutoPlay(false);
  }

  function selectOption(optIdx) {
    const els = getEls();
    const item = state.queue[state.index];
    if (!item) return;

    if (state.answered) {
      const chosen = state.currentOptions[optIdx];
      if (chosen && chosen.isCorrect) nextQuestion();
      return;
    }

    const chosen = state.currentOptions[optIdx];
    if (!chosen) return;

    const s = getSrs();
    if (!s || typeof s.applyAnswer !== "function") {
      showToast("Lỗi SRS: thiếu hàm applyAnswer trong js02_srs.js", "error");
      return;
    }

    clearAutoPlay();
    if (App.audio && typeof App.audio.unlockAudio === "function") App.audio.unlockAudio();

    const isCorrect = Boolean(chosen.isCorrect);
    const correctIdx = state.currentOptions.findIndex((o) => o.isCorrect);
    const prevProg = App.data.getCardProgress(item.deckId, item.card);
    const applyRes = s.applyAnswer(prevProg, isCorrect);
    const nextProg = applyRes && applyRes.entry && typeof applyRes.entry === "object" ? applyRes.entry : applyRes;
    App.data.setCardProgress(item.deckId, item.card, nextProg);

    state.answered = true;
    state.lastResult = { isCorrect, chosenIdx: optIdx, correctIdx, prevProg, nextProg };

    if (isCorrect) {
      state.stats.correct += 1;
    } else {
      state.stats.wrong += 1;
      const itemCk = cleanDeckKey(item.deckId);
      const alreadyInWrong = state.stats.wrongItems.some((w) => cleanDeckKey(w.deckId) === itemCk && w.card.key === item.card.key);
      if (!alreadyInWrong) state.stats.wrongItems.push({ deckId: item.deckId, deckName: item.deckName, card: item.card });
      state.queue.push({ deckId: item.deckId, deckName: item.deckName, card: item.card, isCrossDeck: Boolean(item.isCrossDeck), direction: item.direction, isRetry: true });
      updateCounterAndProgress(els);
    }

    if (els.badgeLevel) {
      els.badgeLevel.textContent = formatLevelText(nextProg);
      els.badgeLevel.className = "lv-badge lv-" + (nextProg.lv || 0);
      els.badgeLevel.title = "Chạm để xem cách lên / xuống Level SRS";
    }
    if (els.optionsWrap) {
      Array.from(els.optionsWrap.querySelectorAll(".quiz-opt")).forEach((btn, i) => {
        btn.classList.add("is-answered");
        if (i === correctIdx) { btn.classList.add("is-correct"); btn.setAttribute("title", "Chạm để sang thẻ tiếp theo"); }
        else if (i === optIdx && !isCorrect) btn.classList.add("is-wrong");
        else btn.classList.add("is-dim");
      });
    }
    if (els.banner) {
      els.banner.classList.remove("hidden", "is-correct", "is-wrong");
      els.banner.classList.add(isCorrect ? "is-correct" : "is-wrong");
    }
    if (els.bannerStatus) { els.bannerStatus.textContent = ""; els.bannerStatus.classList.add("hidden"); }
    if (els.bannerDetail) { els.bannerDetail.textContent = ""; els.bannerDetail.classList.add("hidden"); }
    if (els.btnBannerEdit) els.btnBannerEdit.classList.add("hidden");
    if (els.bannerSrs) {
      const prevLabel = (applyRes && applyRes.prevLabel) || formatLevelText(prevProg);
      const nextLabel = (applyRes && applyRes.nextLabel) || formatLevelText(nextProg);
      const intervalLabel = (applyRes && (applyRes.intervalShort || applyRes.intervalText)) || formatIntervalText(nextProg.interval);
      const transitionText = prevLabel + " → " + nextLabel + " • Sau " + intervalLabel;
      els.bannerSrs.textContent = isCorrect ? transitionText : transitionText + " • Cuối vòng";
    }
    renderQuestionTextOnly();

    const settings = getSettings();
    if (settings.autoPlayAudio && item.direction === "vi_to_ja") speakCurrentPrompt(true);

    if (isCorrect && settings.autoNext) {
      clearAutoNext();
      const rawNext = settings.autoNextDelayMs;
      const parsedNext = rawNext === undefined || rawNext === null || rawNext === "" ? 900 : Number(rawNext);
      const delay = clampNum(Number.isFinite(parsedNext) ? parsedNext : 900, 300, 4000);
      const expectedIdx = state.index;
      const expectedItem = state.queue[state.index];

      state.autoNextTimer = setTimeout(() => {
        state.autoNextTimer = null;
        if (state.active && state.answered && state.index === expectedIdx && state.queue[state.index] === expectedItem && !state.zoomActive && !getTopOpenModal()) {
          nextQuestion();
        }
      }, delay);
    }
  }

  function nextQuestion() {
    clearAutoNext(); clearAutoPlay(); hideZoomOverlay();
    if (!state.active || !state.answered) return;
    state.index += 1;
    renderCurrentQuestion();
  }

  function showSummary() {
    clearAutoNext(); clearAutoPlay(); cancelOptionHold(); hideZoomOverlay(); flushSyncIfDirty();
    const els = getEls();
    const total = state.stats.correct + state.stats.wrong;
    const acc = total > 0 ? Math.round((state.stats.correct / total) * 100) : 0;

    if (els.progressFill) els.progressFill.style.width = "100%";
    if (els.banner) els.banner.classList.add("hidden");
    if (els.playArea) els.playArea.classList.add("hidden");
    if (els.summaryArea) els.summaryArea.classList.remove("hidden");
    if (els.sumTitle) els.sumTitle.textContent = "Hoàn thành: " + state.modeTitle;
    if (els.sumAccuracy) els.sumAccuracy.textContent = acc + "%";
    if (els.sumCorrect) els.sumCorrect.textContent = String(state.stats.correct);
    if (els.sumWrong) els.sumWrong.textContent = String(state.stats.wrong);

    if (els.btnRetryWrong) {
      els.btnRetryWrong.classList.toggle("hidden", state.stats.wrongItems.length === 0);
      els.btnRetryWrong.textContent = "Học lại từ sai (" + state.stats.wrongItems.length + ")";
    }
    if (els.sumWrongList) {
      if (state.stats.wrongItems.length === 0) {
        els.sumWrongList.innerHTML = '<div class="empty-box">Tuyệt vời — không sai từ nào trong phiên này!</div>';
      } else {
        els.sumWrongList.innerHTML = state.stats.wrongItems.map((it, idx) =>
          '<div class="sum-wrong-item" data-wrong-idx="' + idx + '">' +
          '<div class="sum-wrong-text"><strong>' + escHtml(it.card.displayMain || it.card.front) + "</strong>" +
          (it.card.displaySub ? " <span>" + escHtml(it.card.displaySub) + "</span>" : "") +
          '<div class="sum-wrong-meaning">' + escHtml(it.card.back) + "</div></div>" +
          '<div class="sum-wrong-actions">' +
          '<button type="button" class="btn-icon" data-sum-action="speak" data-wrong-idx="' + idx + '" aria-label="Nghe">🔊</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-sum-action="edit" data-wrong-idx="' + idx + '">Sửa</button></div></div>'
        ).join("");
      }
    }
  }

  function exitQuiz() {
    pauseTimers();
    if (state.liveSettingsTimer) { clearTimeout(state.liveSettingsTimer); state.liveSettingsTimer = null; }
    state.liveSyncSeq += 1;
    if (App.audio && typeof App.audio.stop === "function") App.audio.stop();
    flushSyncIfDirty();
    state.active = false;
    const ui = getUi();
    if (ui && typeof ui.showScreen === "function") ui.showScreen("screen-lobby");
    if (App.lobby && typeof App.lobby.render === "function") App.lobby.render();
  }

  function openEditCurrentCard() {
    const item = state.queue[state.index];
    if (!item || !App.edit || typeof App.edit.openEditModal !== "function") return;
    pauseTimers();
    App.edit.openEditModal(item.deckId, item.card, () => {
      renderQuestionTextOnly();
      const els = getEls();
      const correctIdx = state.currentOptions.findIndex((o) => o.isCorrect);
      if (correctIdx >= 0) {
        const opt = state.currentOptions[correctIdx];
        if (item.direction === "vi_to_ja") {
          opt.text = item.card.displayMain || item.card.front;
          opt.sub = item.card.displaySub || "";
        } else {
          opt.text = item.card.back;
          opt.sub = "";
        }
        if (els.optionsWrap) {
          const optBtn = els.optionsWrap.querySelector('[data-opt-idx="' + correctIdx + '"]');
          if (optBtn) {
            const parts = getOptionParts(opt);
            optBtn.classList.toggle("has-note", parts.hasNote);
            if (!parts.hasNote) optBtn.classList.remove("note-expanded");
            optBtn.innerHTML = renderOptionBodyHtml(opt, correctIdx);
          }
        }
      }
    });
  }

  function continueSession() {
    const o = state.origin;
    if (!o) { exitQuiz(); return; }
    if (o.type === "deck") startDeck(o.deckId, { mode: o.mode || "smart" });
    else if (o.type === "folder") {
      const decks = Array.isArray(o.deckIds) && o.deckIds.length > 0 && App.data
        ? o.deckIds.map((id) => App.data.getDeckById(id)).filter(Boolean)
        : null;
      if (decks && decks.length > 0) startFolder(o.folderPath, decks, { mode: o.mode || "smart" });
      else startFolder(o.folderPath, { mode: o.mode || "smart" });
    }
    else if (o.type === "global") startGlobalDue();
    else if (o.type === "custom") startCustomItems(o.items, o.title);
    else exitQuiz();
  }

  /* ==================== ẤN GIỮ PHÓNG TO & PHÍM TẮT ==================== */

  function bindHoldZoom(targetEl, getZoomTexts) {
    if (!targetEl) return;
    const startHold = (ev) => {
      if (ev.pointerType === "mouse" && ev.button !== 0) return;
      clearHoldTimer();
      state.holdStart = { x: ev.clientX || 0, y: ev.clientY || 0 };
      state.holdTimer = setTimeout(() => {
        const texts = getZoomTexts();
        if (texts && (texts.main || texts.sub)) showZoomOverlay(texts.main, texts.sub);
      }, HOLD_ZOOM_MS);
    };
    const moveHold = (ev) => {
      if (!state.holdStart) return;
      if (Math.abs((ev.clientX || 0) - state.holdStart.x) > 14 || Math.abs((ev.clientY || 0) - state.holdStart.y) > 14) clearHoldTimer();
    };
    targetEl.addEventListener("pointerdown", startHold);
    targetEl.addEventListener("pointermove", moveHold);
    targetEl.addEventListener("pointerup", hideZoomOverlay);
    targetEl.addEventListener("pointercancel", hideZoomOverlay);
    targetEl.addEventListener("pointerleave", hideZoomOverlay);
    targetEl.addEventListener("contextmenu", (ev) => { if (state.zoomActive || state.holdTimer) ev.preventDefault(); });
  }

  function handleKeydown(ev) {
    const key = ev.key;
    const guideModal = document.getElementById(SRS_GUIDE_MODAL_ID);
    const guideOpen = guideModal && !guideModal.classList.contains("hidden");
    if (key === "Escape" && guideOpen && getTopOpenModal() === guideModal) {
      ev.preventDefault();
      closeModalById(SRS_GUIDE_MODAL_ID);
      return;
    }

    if (!state.active || getTopOpenModal()) return;
    const tag = (ev.target && ev.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (key === "1" || key === "2" || key === "3" || key === "4") { ev.preventDefault(); selectOption(parseInt(key, 10) - 1); return; }
    if ((key === "Enter" || key === " ") && state.answered) { ev.preventDefault(); nextQuestion(); return; }
    if (key === "r" || key === "R") { ev.preventDefault(); clearAutoPlay(); speakCurrentPrompt(false); return; }
    if (key === "e" || key === "E") { ev.preventDefault(); openEditCurrentCard(); return; }
    if (key === "?") { ev.preventDefault(); openSrsGuide(); return; }
    if (key === "Escape") { ev.preventDefault(); if (state.zoomActive) hideZoomOverlay(); else exitQuiz(); }
  }

  function bindSettingsSyncObserver() {
    const modal = document.getElementById("settings-modal");
    if (modal && modal.dataset.quizSettingsObserved !== "1") {
      modal.dataset.quizSettingsObserved = "1";
      let wasOpen = !modal.classList.contains("hidden");
      const obs = new MutationObserver(() => {
        const isOpen = !modal.classList.contains("hidden");
        if (isOpen && !wasOpen) {
          pauseTimers();
          state.settingsDirtyWhileOpen = false;
        } else if (!isOpen && wasOpen) {
          const nextSnap = snapshotLiveSettings(getSettings());
          const prevSnap = state.lastAppliedSettings || nextSnap;
          state.settingsDirtyWhileOpen = false;
          if (state.active) {
            applyLiveSettingsUpdate(prevSnap, nextSnap);
          } else {
            state.lastAppliedSettings = nextSnap;
          }
        }
        wasOpen = isOpen;
      });
      obs.observe(modal, { attributes: true, attributeFilter: ["class"] });
    }

    if (!state.settingsEventBound) {
      state.settingsEventBound = true;
      window.addEventListener("app:settings-updated", (ev) => {
        const settingsModal = document.getElementById("settings-modal");
        const modalOpen = settingsModal && !settingsModal.classList.contains("hidden");
        if (modalOpen) {
          state.settingsDirtyWhileOpen = true;
          return;
        }
        if (!state.active) {
          state.lastAppliedSettings = snapshotLiveSettings((ev && ev.detail) || getSettings());
          return;
        }
        if (state.liveSettingsTimer) clearTimeout(state.liveSettingsTimer);
        state.liveSettingsTimer = setTimeout(() => {
          state.liveSettingsTimer = null;
          const nextSnap = snapshotLiveSettings(getSettings());
          const prevSnap = state.lastAppliedSettings || nextSnap;
          applyLiveSettingsUpdate(prevSnap, nextSnap);
        }, 120);
      });
    }
  }

  function bindEvents() {
    const els = getEls();
    if (!els.screen) return;

    if (els.btnBack) els.btnBack.addEventListener("click", exitQuiz);
    if (els.btnDone) els.btnDone.addEventListener("click", exitQuiz);
    if (els.btnEdit) els.btnEdit.addEventListener("click", openEditCurrentCard);
    if (els.btnSrsGuide) els.btnSrsGuide.addEventListener("click", openSrsGuide);
    if (els.badgeLevel) {
      els.badgeLevel.style.cursor = "pointer";
      els.badgeLevel.setAttribute("role", "button");
      els.badgeLevel.setAttribute("tabindex", "0");
      els.badgeLevel.title = "Chạm để xem cách lên / xuống Level SRS";
      els.badgeLevel.addEventListener("click", openSrsGuide);
      els.badgeLevel.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openSrsGuide(); }
      });
    }
    if (els.btnSettings) {
      els.btnSettings.addEventListener("click", () => { pauseTimers(); openModalById("settings-modal"); });
    }
    if (els.btnBannerEdit) els.btnBannerEdit.addEventListener("click", openEditCurrentCard);
    if (els.btnBannerNext) els.btnBannerNext.addEventListener("click", nextQuestion);
    if (els.btnSpeak) {
      els.btnSpeak.addEventListener("click", () => {
        clearAutoPlay();
        if (App.audio && typeof App.audio.unlockAudio === "function") App.audio.unlockAudio();
        speakCurrentPrompt(false);
      });
    }
    if (els.optionsWrap) {
      els.optionsWrap.addEventListener("pointerdown", (ev) => {
        if (ev.pointerType === "mouse" && ev.button !== 0) return;
        const btn = ev.target.closest(".quiz-opt.has-note");
        if (!btn) return;
        cancelOptionHold();
        state.optHoldBtn = btn;
        state.optHoldStart = { x: ev.clientX || 0, y: ev.clientY || 0 };
        state.optHoldTriggered = false;
        btn.classList.add("holding");

        state.optHoldTimer = setTimeout(() => {
          clearAutoNext();
          btn.classList.remove("holding");
          btn.classList.toggle("note-expanded");
          state.optHoldTriggered = true;
          state.suppressOptClickUntil = Date.now() + 450;
          state.optHoldTimer = null;
          state.optHoldBtn = null;
          state.optHoldStart = null;
        }, HOLD_NOTE_MS);
      });
      els.optionsWrap.addEventListener("pointermove", (ev) => {
        if (!state.optHoldBtn || !state.optHoldStart) return;
        if (Math.hypot((ev.clientX || 0) - state.optHoldStart.x, (ev.clientY || 0) - state.optHoldStart.y) > 10) cancelOptionHold();
      });
      els.optionsWrap.addEventListener("pointerup", cancelOptionHold);
      els.optionsWrap.addEventListener("pointercancel", cancelOptionHold);
      els.optionsWrap.addEventListener("pointerleave", cancelOptionHold);
      els.optionsWrap.addEventListener("contextmenu", (ev) => {
        if (state.optHoldBtn || state.optHoldTriggered || Date.now() < state.suppressOptClickUntil) ev.preventDefault();
      });
      els.optionsWrap.addEventListener("click", (ev) => {
        if (Date.now() < state.suppressOptClickUntil) { ev.preventDefault(); ev.stopPropagation(); return; }
        const btn = ev.target.closest(".quiz-opt");
        if (btn) selectOption(Number(btn.getAttribute("data-opt-idx")));
      });
    }
    if (els.btnRetryWrong) {
      els.btnRetryWrong.addEventListener("click", () => {
        if (state.stats.wrongItems.length === 0) return;
        startCustomItems(state.stats.wrongItems.slice(), "Ôn lại từ sai (" + state.stats.wrongItems.length + ")");
      });
    }
    if (els.btnContinue) els.btnContinue.addEventListener("click", continueSession);
    if (els.sumWrongList) {
      els.sumWrongList.addEventListener("click", (ev) => {
        const btn = ev.target.closest("[data-sum-action]");
        if (!btn) return;
        const it = state.stats.wrongItems[Number(btn.getAttribute("data-wrong-idx"))];
        if (!it) return;
        const act = btn.getAttribute("data-sum-action");
        if (act === "speak") {
          if (App.audio && typeof App.audio.unlockAudio === "function") App.audio.unlockAudio();
          if (App.audio && typeof App.audio.speak === "function") {
            App.audio.speak(it.card.speechText || it.card.displayMain || it.card.front, { lang: "ja-JP", button: btn });
          }
        } else if (act === "edit" && App.edit && typeof App.edit.openEditModal === "function") {
          App.edit.openEditModal(it.deckId, it.card, () => showSummary());
        }
      });
    }

    bindHoldZoom(els.qSub, () => {
      const item = state.queue[state.index];
      return item ? { main: item.card.displaySub || "", sub: item.card.displayMain || "" } : null;
    });
    bindHoldZoom(els.qMain, () => {
      const item = state.queue[state.index];
      if (!item) return null;
      const q = getQuestionTextAndLang(item);
      return { main: q.main, sub: q.sub };
    });

    bindSettingsSyncObserver();

    document.addEventListener("click", (ev) => {
      if (!ev.target.closest("[data-open-srs-guide]")) return;
      ev.preventDefault();
      openSrsGuide();
    });
    window.addEventListener("pointerup", hideZoomOverlay);
    window.addEventListener("keydown", handleKeydown);
  }

  function init() {
    if (state.initialized) return;
    state.initialized = true;
    bindEvents();
  }

  App.quiz = {
    init,
    startDeck,
    startFolder,
    startFolderDue: (folderPath, decks) => startFolder(folderPath, decks, { mode: "due", onlyDue: true }),
    startGlobalDue,
    startCustomItems,
    startFiltered: startCustomItems,
    startCards: startCustomItems,
    startCustom: startCustomItems,
    openSrsGuide,
    exit: exitQuiz,
    pauseTimers,
    isActive: () => state.active,
  };
})();
