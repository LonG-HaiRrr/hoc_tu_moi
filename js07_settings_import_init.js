/*
 * js07_settings_import_init.js
 * - Khởi động toàn bộ ứng dụng & tự động đồng bộ an toàn (startup / online / visibilitychange)
 * - Giữ đúng tỷ lệ favicon 1:1 (logo.png -> fallback logo_trangchu.png)
 * - Điều khiển #settings-modal và #import-modal
 * - Ép giới hạn min="0", max="50", step="1" cho thanh trộn ôn chéo (#set-cross-count) và nghe cả input + change
 * - Gắn fallback mở #settings-modal và #import-modal cho nút ngoài sảnh (#btn-open-settings, #btn-open-import)
 * - Bọc try/catch từng init() trong bootstrap để lỗi 1 module không làm liệt nút khác
 * - Bọc an toàn gọi App.lobby.updateSyncBadge / App.progress.refresh / App.srs.emptyEntry
 * - Cách ly hoàn toàn tiến độ khi bấm "Học thử" (kèm đồng bộ trường kana/kanji/cardKey)
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});
  const utils = App.utils;
  const ui = App.ui;

  const COLLAPSE_NOTES_KEY = "ll_ui_collapse_notes";
  const PREVIEW_LIMIT = 50;
  const TRIAL_PREFIX = "__trial__/";
  const DEFAULT_FILE_LABEL = "Chưa chọn file (.json, .txt, .csv, .tsv)";

  const _trialProgress = new Map();
  const importState = {
    userPickedDelimiter: false,
    loadedFileIsJson: false,
  };

  function stripBom(raw) {
    return String(raw === null || raw === undefined ? "" : raw).replace(
      /^\uFEFF/,
      ""
    );
  }

  function makeEmptySrsEntry() {
    if (App.srs) {
      if (typeof App.srs.emptyEntry === "function") return App.srs.emptyEntry();
      if (typeof App.srs.makeEmptyEntry === "function") {
        return App.srs.makeEmptyEntry();
      }
    }
    return {
      lv: 0,
      rep: 0,
      interval: 0,
      due: 0,
      lastRev: 0,
      ease: 2.5,
      hard: false,
      lapses: 0,
      okCount: 0,
      wrongCount: 0,
    };
  }

  function safeSrsEntry(entry) {
    if (App.srs && typeof App.srs.safeEntry === "function") {
      return App.srs.safeEntry(entry);
    }
    if (App.normalize && typeof App.normalize.normalizeCardEntry === "function") {
      return App.normalize.normalizeCardEntry(entry) || makeEmptySrsEntry();
    }
    return makeEmptySrsEntry();
  }

  function refreshProgressUi() {
    if (!App.progress) return;
    if (typeof App.progress.render === "function") {
      App.progress.render();
    } else if (typeof App.progress.refresh === "function") {
      App.progress.refresh();
    }
  }

  function updateHeaderSyncBadge() {
    if (App.lobby && typeof App.lobby.updateSyncBadge === "function") {
      App.lobby.updateSyncBadge();
    }
    const st = App.storage.getState();
    const effUrl = App.storage.getEffectiveSyncUrl();
    const dots = document.querySelectorAll(".sync-dot");
    let cls = "dot-offline";
    if (effUrl) {
      if (st.lastSyncStatus === "syncing") cls = "dot-syncing";
      else if (st.lastSyncStatus === "error") cls = "dot-error";
      else if (st.lastSyncStatus === "ok") cls = "dot-ok";
      else cls = "dot-ok";
    }
    dots.forEach((dot) => {
      dot.classList.remove("dot-ok", "dot-error", "dot-syncing", "dot-offline");
      dot.classList.add(cls);
    });
  }

  function formatAutoPlayDelay(ms) {
    const n = Math.round(utils.clamp(ms || 0, 0, 10000));
    if (n <= 0) return "0s";
    const sec = n / 1000;
    if (Number.isInteger(sec)) return sec + "s";
    return (n % 100 === 0 ? sec.toFixed(1) : sec.toFixed(2)) + "s";
  }

  function setSelectSafe(selectEl, value, fallback) {
    if (!selectEl) return;
    const wanted = String(value || fallback || "");
    const ok = Array.from(selectEl.options).some((opt) => opt.value === wanted);
    selectEl.value = ok ? wanted : fallback;
  }

  function enforceCrossCountBounds(inputEl) {
    if (!inputEl) return;
    inputEl.min = "0";
    inputEl.max = "50";
    inputEl.step = "1";
  }

  /* ==================== TÙY CHỌN GIAO DIỆN & FAVICON ==================== */

  function readCollapseNotesPref() {
    try {
      return window.localStorage.getItem(COLLAPSE_NOTES_KEY) !== "0";
    } catch (_err) {
      return true;
    }
  }

  function applyCollapseNotesPref(isOn) {
    const quizScreen = document.getElementById("screen-quiz");
    const chk = document.getElementById("ui-collapse-notes");
    if (quizScreen) {
      quizScreen.classList.toggle("collapse-meanings", Boolean(isOn));
    }
    if (chk) chk.checked = Boolean(isOn);
  }

  function initSquareFavicon() {
    const iconLink = document.getElementById("app-favicon");
    const touchLink = document.getElementById("app-touch-icon");
    if (!iconLink) return;

    function toSquareDataUrl(img) {
      try {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        if (!w || !h) return null;
        const size = 128;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        const scale = Math.min(size / w, size / h);
        const dw = w * scale;
        const dh = h * scale;
        ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
        return canvas.toDataURL("image/png");
      } catch (_err) {
        return null;
      }
    }

    function tryLoad(src, onFail) {
      const img = new Image();
      img.onload = function () {
        if (touchLink) touchLink.setAttribute("href", src);
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        if (w && h && w === h) {
          iconLink.setAttribute("href", src);
          return;
        }
        const sq = toSquareDataUrl(img);
        iconLink.setAttribute("href", sq || src);
      };
      img.onerror = function () {
        if (onFail) onFail();
      };
      img.src = src;
    }

    tryLoad("logo.png", function () {
      tryLoad((App.CFG && App.CFG.LOGO_PATH) || "logo_trangchu.png");
    });
  }

  /* ==================== CÁCH LY DỮ LIỆU KHI "HỌC THỬ" ==================== */

  function installTrialProgressGuard() {
    if (!App.data || App.data._trialGuardInstalled) return;
    App.data._trialGuardInstalled = true;

    const origGet = App.data.getCardProgress;
    const origSet = App.data.setCardProgress;
    const origSaveEdit = App.data.applyAndSaveEdit;
    const origRevertEdit = App.data.revertEdit;

    App.data.getCardProgress = function (deckId, cardOrKey) {
      if (String(deckId || "").startsWith(TRIAL_PREFIX)) {
        const key =
          typeof cardOrKey === "string"
            ? cardOrKey
            : cardOrKey && cardOrKey.key
            ? cardOrKey.key
            : "";
        const map = _trialProgress.get(deckId);
        if (!key || !map || !map[key]) return makeEmptySrsEntry();
        return safeSrsEntry(map[key]);
      }
      return origGet.call(this, deckId, cardOrKey);
    };

    App.data.setCardProgress = function (deckId, cardOrKey, entry) {
      if (String(deckId || "").startsWith(TRIAL_PREFIX)) {
        const key =
          typeof cardOrKey === "string"
            ? cardOrKey
            : cardOrKey && cardOrKey.key
            ? cardOrKey.key
            : "";
        if (!key) return makeEmptySrsEntry();
        let map = _trialProgress.get(deckId);
        if (!map) {
          map = {};
          _trialProgress.set(deckId, map);
        }
        const clean =
          App.normalize.normalizeCardEntry(entry) || makeEmptySrsEntry();
        map[key] = clean;
        return clean;
      }
      return origSet.apply(this, arguments);
    };

    App.data.applyAndSaveEdit = function (deckId, card, newFront, newBack) {
      if (String(deckId || "").startsWith(TRIAL_PREFIX)) {
        const f = utils.normalizeText(newFront);
        const b = utils.normalizeText(newBack);
        if (!f || !b) {
          throw new Error("Cả mặt trước và mặt sau đều không được để trống.");
        }
        const lines = f
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        card.front = f;
        card.back = b;
        card.displayMain = lines[0] || f;
        card.displaySub = lines.slice(1).join(" • ");
        card.kana = card.displayMain;
        card.kanji = card.displaySub;
        card.speechText = card.displayMain || f;
        card.isEdited = true;
        return Promise.resolve({ rec: null, synced: false, trial: true });
      }
      return origSaveEdit.apply(this, arguments);
    };

    App.data.revertEdit = function (deckId, card) {
      if (String(deckId || "").startsWith(TRIAL_PREFIX)) {
        const origF = String(card.origFront || "");
        const lines = origF
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        card.front = origF;
        card.back = String(card.origBack || "");
        card.displayMain = lines[0] || origF;
        card.displaySub = lines.slice(1).join(" • ");
        card.kana = card.displayMain;
        card.kanji = card.displaySub;
        card.speechText = card.displayMain || origF;
        card.isEdited = false;
        return Promise.resolve({ synced: false, trial: true });
      }
      return origRevertEdit.apply(this, arguments);
    };
  }

  /* ==================== PHÂN TÍCH DỮ LIỆU NHẬP ==================== */

  function parseJsonDeckCards(rawText) {
    const parsed = JSON.parse(stripBom(rawText));
    let list = null;
    if (Array.isArray(parsed)) {
      list = parsed;
    } else if (parsed && typeof parsed === "object") {
      const keys = ["cards", "items", "words", "data", "flashcards"];
      for (let i = 0; i < keys.length; i++) {
        if (Array.isArray(parsed[keys[i]])) {
          list = parsed[keys[i]];
          break;
        }
      }
    }
    if (!Array.isArray(list)) return [];

    const out = [];
    list.forEach((item) => {
      if (Array.isArray(item)) {
        const f = utils.normalizeText(item[0] || "");
        const b = utils.normalizeText(item[1] || "");
        if (f && b) out.push({ front: f, back: b });
        return;
      }
      if (!item || typeof item !== "object") return;

      let f = "";
      let b = "";
      const extraKanji = utils.normalizeText(item.kanji || "");

      if ("hira_kata" in item) {
        const hira = utils.normalizeText(item.hira_kata || "");
        f = extraKanji ? (hira ? hira + "\n" + extraKanji : extraKanji) : hira;
        b = utils.normalizeText(
          item.meaning || item.definition || item.back || ""
        );
      } else if (
        "hiragana" in item ||
        ("kanji" in item &&
          !("front" in item || "term" in item || "word" in item || "jp" in item))
      ) {
        const hira = utils.normalizeText(item.hiragana || "");
        f = extraKanji ? (hira ? hira + "\n" + extraKanji : extraKanji) : hira;
        b = utils.normalizeText(
          item.meaning || item.definition || item.back || ""
        );
      } else if ("front" in item || "back" in item) {
        f = utils.normalizeText(item.front || "");
        b = utils.normalizeText(item.back || "");
        if (extraKanji && f && !f.includes("\n")) f = f + "\n" + extraKanji;
      } else if ("term" in item || "definition" in item) {
        f = utils.normalizeText(item.term || "");
        b = utils.normalizeText(item.definition || "");
        if (extraKanji && f && !f.includes("\n")) f = f + "\n" + extraKanji;
      } else if ("word" in item || "meaning" in item) {
        f = utils.normalizeText(item.word || "");
        b = utils.normalizeText(item.meaning || "");
        if (extraKanji && f && !f.includes("\n")) f = f + "\n" + extraKanji;
      } else if ("question" in item || "answer" in item) {
        f = utils.normalizeText(item.question || "");
        b = utils.normalizeText(item.answer || "");
      } else if ("q" in item || "a" in item) {
        f = utils.normalizeText(item.q || "");
        b = utils.normalizeText(item.a || "");
      } else if ("jp" in item || "vi" in item) {
        f = utils.normalizeText(item.jp || "");
        b = utils.normalizeText(item.vi || "");
        if (extraKanji && f && !f.includes("\n")) f = f + "\n" + extraKanji;
      } else {
        const skipKeys = [
          "id",
          "key",
          "card_key",
          "note",
          "tag",
          "example",
          "hint",
        ];
        const strKeys = Object.keys(item).filter(
          (k) => !skipKeys.includes(k) && typeof item[k] === "string"
        );
        if (strKeys.length >= 2) {
          f = utils.normalizeText(item[strKeys[0]]);
          b = utils.normalizeText(item[strKeys[1]]);
        }
      }

      if (f && b) out.push({ front: f, back: b });
    });
    return out;
  }

  function unescapeCustomDelimiter(raw) {
    return String(raw || "")
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t");
  }

  function parseDelimitedCards(text, cardSep, termSep) {
    if (!termSep) return [];
    const cleanText = stripBom(text);
    const chunks = cardSep ? cleanText.split(cardSep) : cleanText.split("\n");
    const out = [];
    chunks.forEach((rawChunk) => {
      if (!rawChunk || !rawChunk.trim()) return;
      const chunk =
        termSep === "\t" ? rawChunk.replace(/^\n+|\n+$/g, "") : rawChunk.trim();
      const idx = chunk.indexOf(termSep);
      if (idx <= 0) return;
      const front = utils.normalizeText(chunk.slice(0, idx));
      const back = utils.normalizeText(chunk.slice(idx + termSep.length));
      if (front && back) out.push({ front, back });
    });
    return out;
  }

  function parseKnowtText(text) {
    const lines = stripBom(text).split("\n");
    const out = [];
    lines.forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;

      let sep = "";
      if (rawLine.includes("\t")) sep = "\t";
      else if (line.includes(";;")) sep = ";;";
      else if (line.includes("::")) sep = "::";
      else if (line.includes(" | ")) sep = " | ";
      else if (line.includes("++")) sep = "++";
      else if (line.includes("|")) sep = "|";

      if (!sep) return;
      const src = sep === "\t" ? rawLine : line;
      const idx = src.indexOf(sep);
      if (idx <= 0) return;
      const front = utils.normalizeText(src.slice(0, idx));
      const back = utils.normalizeText(src.slice(idx + sep.length));
      if (front && back) out.push({ front, back });
    });
    return out;
  }

  function parseImportText(rawText, modeOrOpts) {
    const text = stripBom(rawText)
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n");
    const trimmed = text.trim();
    if (!trimmed) return { cards: [], detected: "empty", error: "" };

    if (modeOrOpts && typeof modeOrOpts === "object") {
      const forceJson = Boolean(modeOrOpts.forceJson);
      if (forceJson || trimmed.startsWith("[") || trimmed.startsWith("{")) {
        try {
          const jsonCards = parseJsonDeckCards(trimmed);
          if (jsonCards.length > 0) {
            return { cards: jsonCards, detected: "JSON", error: "" };
          }
          if (forceJson) {
            return {
              cards: [],
              detected: "JSON",
              error: "File JSON không có thẻ hợp lệ.",
            };
          }
        } catch (_err) {
          if (forceJson) {
            return {
              cards: [],
              detected: "JSON lỗi cú pháp",
              error: "File JSON lỗi cú pháp.",
            };
          }
        }
      }

      if (modeOrOpts.missingTerm) {
        return {
          cards: [],
          detected: "custom",
          error: 'Nhập ký tự vào ô "Khác" ở mục Giữa từ và định nghĩa.',
        };
      }
      if (modeOrOpts.missingCard) {
        return {
          cards: [],
          detected: "custom",
          error: 'Nhập ký tự vào ô "Khác" ở mục Giữa các thẻ.',
        };
      }

      const cards = parseDelimitedCards(
        text,
        modeOrOpts.cardSep,
        modeOrOpts.termSep
      );
      return { cards, detected: "custom", error: "" };
    }

    const formatMode = modeOrOpts || "auto";
    if (formatMode === "json") {
      try {
        return {
          cards: parseJsonDeckCards(trimmed),
          detected: "JSON",
          error: "",
        };
      } catch (_err) {
        return {
          cards: [],
          detected: "JSON lỗi cú pháp",
          error: "JSON lỗi cú pháp.",
        };
      }
    }

    if (formatMode === "quizlet") {
      if (trimmed.includes("**")) {
        return {
          cards: parseDelimitedCards(trimmed, "**", "++"),
          detected: "Quizlet (++ / **)",
          error: "",
        };
      }
      return {
        cards: parseDelimitedCards(trimmed, "\n", "++"),
        detected: "Quizlet (++ / xuống dòng)",
        error: "",
      };
    }

    if (formatMode === "knowt") {
      return {
        cards: parseKnowtText(text),
        detected: "Knowt (Tab / ký hiệu)",
        error: "",
      };
    }

    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const jsonCards = parseJsonDeckCards(trimmed);
        if (jsonCards.length > 0) {
          return { cards: jsonCards, detected: "JSON", error: "" };
        }
      } catch (_err) {
        // Tiếp tục thử định dạng văn bản
      }
    }
    if (trimmed.includes("++") && trimmed.includes("**")) {
      return {
        cards: parseDelimitedCards(trimmed, "**", "++"),
        detected: "Quizlet (++ / **)",
        error: "",
      };
    }
    const nonEmptyLines = trimmed.split("\n").filter((l) => l.trim().length > 0);
    const tabLineCount = nonEmptyLines.filter((l) => l.includes("\t")).length;
    if (
      tabLineCount > 0 &&
      tabLineCount >= Math.ceil(nonEmptyLines.length * 0.5)
    ) {
      return {
        cards: parseKnowtText(text),
        detected: "Knowt (Tab)",
        error: "",
      };
    }
    if (trimmed.includes("++")) {
      return {
        cards: parseDelimitedCards(trimmed, "\n", "++"),
        detected: "Quizlet (++ / xuống dòng)",
        error: "",
      };
    }
    return { cards: parseKnowtText(text), detected: "Knowt / Tab", error: "" };
  }

  /* ==================== CÀI ĐẶT (#settings-modal) ==================== */

  function getSettingsEls() {
    return {
      modal: document.getElementById("settings-modal"),
      btnClose: document.getElementById("btn-close-settings"),
      btnDone: document.getElementById("btn-settings-done"),
      quizMode: document.getElementById("set-quiz-mode"),
      sessionSize: document.getElementById("set-session-size"),
      collapseNotes: document.getElementById("ui-collapse-notes"),
      crossCount: document.getElementById("set-cross-count"),
      crossCountVal: document.getElementById("set-cross-count-val"),
      shuffleOptions: document.getElementById("set-shuffle-options"),
      autoPlay: document.getElementById("set-auto-play"),
      autoPlayDelay: document.getElementById("set-auto-play-delay"),
      autoPlayDelayVal: document.getElementById("set-auto-play-delay-val"),
      autoNext: document.getElementById("set-auto-next"),
      autoNextDelay: document.getElementById("set-auto-next-delay"),
      autoNextDelayVal: document.getElementById("set-auto-next-delay-val"),
      ttsRate: document.getElementById("set-tts-rate"),
      ttsRateVal: document.getElementById("set-tts-rate-val"),
      ttsEngine: document.getElementById("set-tts-engine"),
      btnTestTts: document.getElementById("btn-test-tts"),
      fsQMain: document.getElementById("set-fs-q-main"),
      fsQMainVal: document.getElementById("set-fs-q-main-val"),
      fsQSub: document.getElementById("set-fs-q-sub"),
      fsQSubVal: document.getElementById("set-fs-q-sub-val"),
      fsOptMain: document.getElementById("set-fs-opt-main"),
      fsOptMainVal: document.getElementById("set-fs-opt-main-val"),
      fsMeanNote: document.getElementById("set-fs-mean-note"),
      fsMeanNoteVal: document.getElementById("set-fs-mean-note-val"),
      fontQMain: document.getElementById("set-font-q-main"),
      fontQSub: document.getElementById("set-font-q-sub"),
      boldQMain: document.getElementById("set-bold-q-main"),
      boldQSub: document.getElementById("set-bold-q-sub"),
      btnResetFonts: document.getElementById("btn-reset-fonts"),
      syncUrl: document.getElementById("set-sync-url"),
      syncToken: document.getElementById("set-sync-token"),
      autoSync: document.getElementById("set-auto-sync"),
      syncStatusText: document.getElementById("set-sync-status-text"),
      btnSyncSave: document.getElementById("btn-sync-save"),
      btnSyncPing: document.getElementById("btn-sync-ping"),
      btnSyncPull: document.getElementById("btn-sync-pull"),
      btnSyncPush: document.getElementById("btn-sync-push"),
      btnExportBackup: document.getElementById("btn-export-backup"),
      btnImportBackup: document.getElementById("btn-trigger-backup-import"),
      inputBackupFile: document.getElementById("input-backup-file"),
      btnResetProgress: document.getElementById("btn-reset-progress"),
    };
  }

  function updateSyncStatusInModal() {
    updateHeaderSyncBadge();
    const els = getSettingsEls();
    if (!els.syncStatusText) return;
    const st = App.storage.getState();
    const effUrl = App.storage.getEffectiveSyncUrl();

    if (!effUrl) {
      els.syncStatusText.textContent = "Chưa có URL đồng bộ.";
      return;
    }
    const urlInfo =
      typeof App.storage.getEffectiveSyncUrlInfo === "function"
        ? App.storage.getEffectiveSyncUrlInfo()
        : { url: effUrl, source: "default" };
    const modeNote =
      urlInfo.source === "default" ? "URL mặc định từ cấu hình" : "URL riêng";
    const statusMap = {
      idle: "Sẵn sàng",
      syncing: "Đang đồng bộ...",
      ok: "Hoạt động tốt (" + ui.formatRelativeTime(st.lastSyncAt) + ")",
      error: "Lỗi: " + (st.lastSyncError || "Không rõ"),
    };
    const dirtyCount = Object.keys(st.dirtyDecks || {}).filter(
      (k) => st.dirtyDecks[k]
    ).length;
    els.syncStatusText.textContent =
      modeNote +
      " • " +
      (statusMap[st.lastSyncStatus] || "Sẵn sàng") +
      (dirtyCount > 0 ? " • " + dirtyCount + " bài chưa đẩy" : "");
  }

  function populateSettingsForm() {
    const els = getSettingsEls();
    if (!els.modal) return;
    const s = App.storage.getState().settings;

    if (els.quizMode) els.quizMode.value = s.quizMode;
    if (els.sessionSize) els.sessionSize.value = s.sessionSize;
    if (els.collapseNotes) els.collapseNotes.checked = readCollapseNotesPref();

    const safeCross = Math.round(
      utils.clamp(
        s.crossCount === undefined || s.crossCount === null || s.crossCount === ""
          ? 4
          : s.crossCount,
        0,
        50
      )
    );
    if (els.crossCount) {
      enforceCrossCountBounds(els.crossCount);
      els.crossCount.value = String(safeCross);
    }
    if (els.crossCountVal) els.crossCountVal.textContent = String(safeCross);

    if (els.shuffleOptions) {
      els.shuffleOptions.checked = Boolean(s.shuffleOptions);
    }
    if (els.autoPlay) els.autoPlay.checked = Boolean(s.autoPlayAudio);

    const autoPlayDelayMs = Math.round(
      utils.clamp(s.autoPlayDelayMs || 0, 0, 10000)
    );
    if (els.autoPlayDelay) els.autoPlayDelay.value = String(autoPlayDelayMs);
    if (els.autoPlayDelayVal) {
      els.autoPlayDelayVal.textContent = formatAutoPlayDelay(autoPlayDelayMs);
    }

    if (els.autoNext) els.autoNext.checked = Boolean(s.autoNext);
    if (els.autoNextDelay) els.autoNextDelay.value = String(s.autoNextDelayMs);
    if (els.autoNextDelayVal) {
      els.autoNextDelayVal.textContent =
        (s.autoNextDelayMs / 1000).toFixed(2) + "s";
    }
    if (els.ttsRate) els.ttsRate.value = String(s.ttsRate);
    if (els.ttsRateVal) els.ttsRateVal.textContent = s.ttsRate.toFixed(2) + "x";
    if (els.ttsEngine) els.ttsEngine.value = s.ttsEngine;

    if (els.fsQMain) els.fsQMain.value = String(s.fsQMain);
    if (els.fsQMainVal) els.fsQMainVal.textContent = s.fsQMain + "px";
    if (els.fsQSub) els.fsQSub.value = String(s.fsQSub);
    if (els.fsQSubVal) els.fsQSubVal.textContent = s.fsQSub + "px";
    if (els.fsOptMain) els.fsOptMain.value = String(s.fsOptMain);
    if (els.fsOptMainVal) els.fsOptMainVal.textContent = s.fsOptMain + "px";
    if (els.fsMeanNote) els.fsMeanNote.value = String(s.fsMeanNote);
    if (els.fsMeanNoteVal) els.fsMeanNoteVal.textContent = s.fsMeanNote + "px";

    setSelectSafe(els.fontQMain, s.fontQMain, "system");
    setSelectSafe(els.fontQSub, s.fontQSub, "system");
    if (els.boldQMain) {
      els.boldQMain.checked =
        s.boldQMain !== undefined ? Boolean(s.boldQMain) : true;
    }
    if (els.boldQSub) {
      els.boldQSub.checked = Boolean(s.boldQSub);
    }

    if (els.syncUrl) {
      els.syncUrl.value = s.syncUrl || "";
      els.syncUrl.placeholder = App.CFG.DEFAULT_SYNC_URL
        ? "Để trống để dùng URL mặc định"
        : "https://script.google.com/macros/s/.../exec";
    }
    if (els.syncToken) els.syncToken.value = s.syncToken || "";
    if (els.autoSync) els.autoSync.checked = Boolean(s.autoSync);

    updateSyncStatusInModal();
  }

  function saveSyncCredentialsFromInputs(silent) {
    const els = getSettingsEls();
    const patch = {};
    if (els.syncUrl) patch.syncUrl = els.syncUrl.value.trim();
    if (els.syncToken) patch.syncToken = els.syncToken.value.trim();
    App.storage.updateSettings(patch);
    updateSyncStatusInModal();
    if (!silent) ui.toast("Đã lưu thông tin kết nối Google Sheets.", "ok");
  }

  function setBusy(btn, busy, busyLabel) {
    if (!btn) return;
    if (busy) {
      btn.dataset.origLabel = btn.textContent;
      btn.disabled = true;
      if (busyLabel) btn.textContent = busyLabel;
    } else {
      btn.disabled = false;
      if (btn.dataset.origLabel) btn.textContent = btn.dataset.origLabel;
    }
  }

  function exportBackupFile() {
    const obj = App.storage.exportBackupObject();
    const blob = new Blob([JSON.stringify(obj, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const stamp =
      d.getFullYear() +
      "-" +
      String(d.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(d.getDate()).padStart(2, "0");

    const a = document.createElement("a");
    a.href = url;
    a.download = "listen_learn_backup_" + stamp + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    ui.toast("Đã tải xuống bản sao lưu JSON.", "ok");
  }

  function handleImportBackupFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(stripBom(reader.result));
        if (
          !parsed ||
          typeof parsed !== "object" ||
          (!parsed.progress &&
            !parsed.decks &&
            !parsed.wordEdits &&
            !parsed.customDecks &&
            !parsed.settings)
        ) {
          throw new Error("File JSON không đúng định dạng sao lưu.");
        }

        const normImportedProg = App.normalize.normalizeProgressMap(
          parsed.progress || parsed.decks || {}
        );
        const merged = App.storage.mergeStateInto(App.storage.getState(), parsed);
        Object.keys(normImportedProg).forEach((deckId) => {
          merged.dirtyDecks[deckId] = true;
        });
        App.storage.saveState(merged);
        ui.applyFontSizes(merged.settings);
        if (App.data && typeof App.data.refreshAllLoadedEdits === "function") {
          App.data.refreshAllLoadedEdits();
        }
        populateSettingsForm();
        if (App.lobby) App.lobby.render();
        refreshProgressUi();
        ui.toast("Đã gộp bản sao lưu thành công.", "ok");
      } catch (err) {
        ui.toast("Lỗi nhập sao lưu: " + (err.message || err), "error");
      }
    };
    reader.onerror = () => {
      ui.toast("Không đọc được file sao lưu đã chọn.", "error");
    };
    reader.readAsText(file, "utf-8");
  }

  function bindSettingsModal() {
    const els = getSettingsEls();
    if (!els.modal) return;

    const close = () => ui.closeModal("settings-modal");
    if (els.btnClose) els.btnClose.addEventListener("click", close);
    if (els.btnDone) {
      els.btnDone.addEventListener("click", () => {
        saveSyncCredentialsFromInputs(true);
        close();
      });
    }
    els.modal.addEventListener("click", (ev) => {
      if (
        ev.target === els.modal ||
        ev.target.classList.contains("modal-backdrop")
      ) {
        saveSyncCredentialsFromInputs(true);
        close();
      }
    });

    if (els.quizMode) {
      els.quizMode.addEventListener("change", () => {
        App.storage.updateSettings({ quizMode: els.quizMode.value });
      });
    }
    if (els.sessionSize) {
      els.sessionSize.addEventListener("change", () => {
        App.storage.updateSettings({ sessionSize: els.sessionSize.value });
      });
    }
    if (els.collapseNotes) {
      els.collapseNotes.addEventListener("change", () => {
        const isOn = Boolean(els.collapseNotes.checked);
        applyCollapseNotesPref(isOn);
        try {
          window.localStorage.setItem(COLLAPSE_NOTES_KEY, isOn ? "1" : "0");
        } catch (_err) {
          // Bỏ qua nếu trình duyệt chặn localStorage
        }
      });
    }
    if (els.crossCount) {
      enforceCrossCountBounds(els.crossCount);
      const onCrossCountUpdate = () => {
        const raw = els.crossCount.value;
        const val =
          raw === "" || raw === null || raw === undefined
            ? 0
            : Math.round(utils.clamp(raw, 0, 50));
        if (String(val) !== String(raw)) els.crossCount.value = String(val);
        if (els.crossCountVal) els.crossCountVal.textContent = String(val);
        App.storage.updateSettings({ crossCount: val });
      };
      els.crossCount.addEventListener("input", onCrossCountUpdate);
      els.crossCount.addEventListener("change", onCrossCountUpdate);
    }
    if (els.shuffleOptions) {
      els.shuffleOptions.addEventListener("change", () => {
        App.storage.updateSettings({ shuffleOptions: els.shuffleOptions.checked });
      });
    }
    if (els.autoPlay) {
      els.autoPlay.addEventListener("change", () => {
        App.storage.updateSettings({ autoPlayAudio: els.autoPlay.checked });
      });
    }
    if (els.autoPlayDelay) {
      els.autoPlayDelay.addEventListener("input", () => {
        const ms = Math.round(utils.clamp(els.autoPlayDelay.value, 0, 10000));
        if (els.autoPlayDelayVal) {
          els.autoPlayDelayVal.textContent = formatAutoPlayDelay(ms);
        }
        App.storage.updateSettings({ autoPlayDelayMs: ms });
      });
    }
    if (els.autoNext) {
      els.autoNext.addEventListener("change", () => {
        App.storage.updateSettings({ autoNext: els.autoNext.checked });
      });
    }
    if (els.autoNextDelay) {
      els.autoNextDelay.addEventListener("input", () => {
        const ms = Number(els.autoNextDelay.value);
        if (els.autoNextDelayVal) {
          els.autoNextDelayVal.textContent = (ms / 1000).toFixed(2) + "s";
        }
        App.storage.updateSettings({ autoNextDelayMs: ms });
      });
    }
    if (els.ttsRate) {
      els.ttsRate.addEventListener("input", () => {
        const r = Number(els.ttsRate.value);
        if (els.ttsRateVal) els.ttsRateVal.textContent = r.toFixed(2) + "x";
        App.storage.updateSettings({ ttsRate: r });
      });
    }
    if (els.ttsEngine) {
      els.ttsEngine.addEventListener("change", () => {
        App.storage.updateSettings({ ttsEngine: els.ttsEngine.value });
      });
    }
    if (els.btnTestTts) {
      els.btnTestTts.addEventListener("click", () => {
        App.audio.unlockAudio();
        App.audio.speak("こんにちは、はじめまして。", {
          lang: "ja-JP",
          button: els.btnTestTts,
        });
      });
    }

    const bindFontSlider = (inputEl, valEl, key) => {
      if (!inputEl) return;
      inputEl.addEventListener("input", () => {
        const px = Number(inputEl.value);
        if (valEl) valEl.textContent = px + "px";
        const patch = {};
        patch[key] = px;
        App.storage.updateSettings(patch);
      });
    };
    bindFontSlider(els.fsQMain, els.fsQMainVal, "fsQMain");
    bindFontSlider(els.fsQSub, els.fsQSubVal, "fsQSub");
    bindFontSlider(els.fsOptMain, els.fsOptMainVal, "fsOptMain");
    bindFontSlider(els.fsMeanNote, els.fsMeanNoteVal, "fsMeanNote");

    if (els.fontQMain) {
      els.fontQMain.addEventListener("change", () => {
        App.storage.updateSettings({
          fontQMain: els.fontQMain.value || "system",
        });
      });
    }
    if (els.fontQSub) {
      els.fontQSub.addEventListener("change", () => {
        App.storage.updateSettings({
          fontQSub: els.fontQSub.value || "system",
        });
      });
    }
    if (els.boldQMain) {
      els.boldQMain.addEventListener("change", () => {
        App.storage.updateSettings({
          boldQMain: Boolean(els.boldQMain.checked),
        });
      });
    }
    if (els.boldQSub) {
      els.boldQSub.addEventListener("change", () => {
        App.storage.updateSettings({ boldQSub: Boolean(els.boldQSub.checked) });
      });
    }

    if (els.btnResetFonts) {
      els.btnResetFonts.addEventListener("click", () => {
        App.storage.updateSettings(
          Object.assign(
            {
              fontQMain: "system",
              fontQSub: "system",
              boldQMain: true,
              boldQSub: false,
            },
            App.CFG.FONT_DEFAULTS
          )
        );
        populateSettingsForm();
        ui.toast("Đã đặt lại cỡ & font chữ mặc định.", "info");
      });
    }

    if (els.autoSync) {
      els.autoSync.addEventListener("change", () => {
        App.storage.updateSettings({ autoSync: els.autoSync.checked });
      });
    }
    if (els.syncUrl) {
      els.syncUrl.addEventListener("blur", () =>
        saveSyncCredentialsFromInputs(true)
      );
    }
    if (els.syncToken) {
      els.syncToken.addEventListener("blur", () =>
        saveSyncCredentialsFromInputs(true)
      );
    }
    if (els.btnSyncSave) {
      els.btnSyncSave.addEventListener("click", () =>
        saveSyncCredentialsFromInputs(false)
      );
    }
    if (els.btnSyncPing) {
      els.btnSyncPing.addEventListener("click", () => {
        saveSyncCredentialsFromInputs(true);
        setBusy(els.btnSyncPing, true, "Đang kiểm tra...");
        App.data
          .testSync()
          .then((resp) => {
            ui.toast(
              "Kết nối tốt! Sheets có " +
                (resp.deckRows || 0) +
                " bài, " +
                (resp.editRows || 0) +
                " dòng sửa.",
              "ok"
            );
          })
          .catch((err) => {
            ui.toast("Không kết nối được: " + (err.message || err), "error");
          })
          .finally(() => {
            setBusy(els.btnSyncPing, false);
            updateSyncStatusInModal();
          });
      });
    }
    if (els.btnSyncPull) {
      els.btnSyncPull.addEventListener("click", () => {
        saveSyncCredentialsFromInputs(true);
        setBusy(els.btnSyncPull, true, "Đang kéo...");
        App.data
          .pullAllFromSheets({ full: true })
          .then((res) => {
            ui.toast(
              "Đã kéo toàn bộ từ Sheets (cập nhật " +
                (res.changed || 0) +
                " thẻ).",
              "ok"
            );
            if (App.lobby) App.lobby.render();
          })
          .catch((err) => {
            ui.toast("Lỗi kéo dữ liệu: " + (err.message || err), "error");
          })
          .finally(() => {
            setBusy(els.btnSyncPull, false);
            updateSyncStatusInModal();
          });
      });
    }
    if (els.btnSyncPush) {
      els.btnSyncPush.addEventListener("click", () => {
        saveSyncCredentialsFromInputs(true);
        setBusy(els.btnSyncPush, true, "Đang đẩy...");
        App.data
          .pushAllToSheets({ onlyDirty: false, includePull: true, since: 0 })
          .then((res) => {
            ui.toast(
              "Đã đẩy toàn bộ lên Sheets (" +
                ((res.resp && res.resp.mergedCards) || 0) +
                " thẻ gộp mới).",
              "ok"
            );
            if (App.lobby) App.lobby.render();
          })
          .catch((err) => {
            ui.toast("Lỗi đẩy dữ liệu: " + (err.message || err), "error");
          })
          .finally(() => {
            setBusy(els.btnSyncPush, false);
            updateSyncStatusInModal();
          });
      });
    }

    if (els.btnExportBackup) {
      els.btnExportBackup.addEventListener("click", exportBackupFile);
    }
    if (els.btnImportBackup && els.inputBackupFile) {
      els.btnImportBackup.addEventListener("click", () => {
        els.inputBackupFile.value = "";
        els.inputBackupFile.click();
      });
      els.inputBackupFile.addEventListener("change", () => {
        const f = els.inputBackupFile.files && els.inputBackupFile.files[0];
        if (f) handleImportBackupFile(f);
      });
    }
    if (els.btnResetProgress) {
      els.btnResetProgress.addEventListener("click", () => {
        const ok = window.confirm(
          "Xóa toàn bộ tiến độ cục bộ trên trình duyệt này?\n(Dữ liệu trên Google Sheets sẽ KHÔNG bị xóa.)"
        );
        if (!ok) return;
        App.storage.resetLocalProgress({
          includeEdits: false,
          includeCustomDecks: false,
        });
        if (App.lobby) App.lobby.render();
        refreshProgressUi();
        updateSyncStatusInModal();
        ui.toast("Đã đặt lại tiến độ trên trình duyệt.", "info");
      });
    }

    window.addEventListener("app:sync-status", updateSyncStatusInModal);
  }

  /* ==================== NHẬP DỮ LIỆU (#import-modal) ==================== */

  function getImportEls() {
    const modal = document.getElementById("import-modal");
    return {
      modal,
      fileBar: modal ? modal.querySelector(".import-file-bar") : null,
      folderInput: modal ? modal.querySelector(".import-folder-input") : null,
      btnClose: document.getElementById("btn-close-import"),
      btnCancel: document.getElementById("btn-import-cancel"),
      btnTrial: document.getElementById("btn-import-trial"),
      btnSubmit: document.getElementById("btn-import-submit"),
      nameInput: document.getElementById("import-deck-name"),
      fileInput: document.getElementById("import-file-input"),
      btnPickFile: document.getElementById("btn-import-pick-file"),
      fileLabel: document.getElementById("import-file-label"),
      btnClearFile: document.getElementById("btn-import-clear-file"),
      textarea: document.getElementById("import-textarea"),
      termCustom: document.getElementById("import-term-custom"),
      cardCustom: document.getElementById("import-card-custom"),
      previewCount: document.getElementById("import-preview-count"),
      previewBox: document.getElementById("import-preview"),
    };
  }

  function getRadioValue(groupName, fallback) {
    const el = document.querySelector(
      'input[name="' + groupName + '"]:checked'
    );
    return el ? el.value : fallback;
  }

  function setRadioValue(groupName, value) {
    const target = document.querySelector(
      'input[name="' + groupName + '"][value="' + value + '"]'
    );
    if (target) target.checked = true;
  }

  function resolveImportDelimiters() {
    const els = getImportEls();
    const termMode = getRadioValue("import-term-sep", "tab");
    const cardMode = getRadioValue("import-card-sep", "newline");

    let termSep = "\t";
    let missingTerm = false;
    if (termMode === "comma") termSep = ",";
    else if (termMode === "quizlet_plus") termSep = "++";
    else if (termMode === "custom") {
      termSep = unescapeCustomDelimiter(
        els.termCustom ? els.termCustom.value : ""
      );
      if (!termSep) missingTerm = true;
    }

    let cardSep = "\n";
    let missingCard = false;
    if (cardMode === "semicolon") cardSep = ";";
    else if (cardMode === "quizlet_star") cardSep = "**";
    else if (cardMode === "custom") {
      cardSep = unescapeCustomDelimiter(
        els.cardCustom ? els.cardCustom.value : ""
      );
      if (!cardSep) missingCard = true;
    }

    return { termSep, cardSep, missingTerm, missingCard };
  }

  function autoDetectAndSyncRadios(rawText, fileName) {
    const clean = stripBom(rawText);
    if (!clean) return;
    const trimmed = clean.trim();
    if (!trimmed || trimmed.startsWith("[") || trimmed.startsWith("{")) return;

    const fname = String(fileName || "");
    const hasStar = clean.includes("**");
    const hasPlus = clean.includes("++");
    const hasTab = clean.includes("\t");
    const isTsv = /\.tsv$/i.test(fname);
    const isCsv = /\.csv$/i.test(fname);

    if (hasPlus && hasStar) {
      setRadioValue("import-term-sep", "quizlet_plus");
      setRadioValue("import-card-sep", "quizlet_star");
    } else if (hasTab || isTsv) {
      setRadioValue("import-term-sep", "tab");
      setRadioValue("import-card-sep", "newline");
    } else if (hasPlus && !hasTab) {
      setRadioValue("import-term-sep", "quizlet_plus");
      setRadioValue("import-card-sep", "newline");
    } else if (isCsv) {
      setRadioValue("import-term-sep", "comma");
      setRadioValue("import-card-sep", "newline");
    }
  }

  function clearSelectedImportFile(clearText) {
    const els = getImportEls();
    if (els.fileInput) els.fileInput.value = "";
    if (els.fileLabel) {
      els.fileLabel.textContent = DEFAULT_FILE_LABEL;
      els.fileLabel.classList.remove("has-file");
    }
    if (els.btnClearFile) els.btnClearFile.classList.add("hidden");
    importState.loadedFileIsJson = false;
    if (clearText) {
      importState.userPickedDelimiter = false;
      if (els.textarea) els.textarea.value = "";
      if (els.nameInput) els.nameInput.value = "bai_moi";
      updateImportPreview();
    }
  }

  function loadImportFile(file) {
    if (!file) return;
    const els = getImportEls();
    const reader = new FileReader();
    reader.onload = () => {
      const text = stripBom(reader.result);
      const isJsonFile = /\.json$/i.test(String(file.name || ""));
      importState.loadedFileIsJson = isJsonFile;

      if (els.textarea) els.textarea.value = text;
      if (els.nameInput) {
        const base = String(file.name || "")
          .replace(/\.(json|txt|csv|tsv)$/i, "")
          .trim();
        if (base) els.nameInput.value = base;
      }
      if (els.fileLabel) {
        els.fileLabel.textContent = file.name;
        els.fileLabel.classList.add("has-file");
      }
      if (els.btnClearFile) els.btnClearFile.classList.remove("hidden");

      importState.userPickedDelimiter = false;
      autoDetectAndSyncRadios(text, file.name);
      updateImportPreview();
    };
    reader.onerror = () => {
      ui.toast("Không đọc được file đã chọn.", "error");
    };
    reader.readAsText(file, "utf-8");
  }

  function getCurrentParsedImport() {
    const els = getImportEls();
    const raw = els.textarea ? els.textarea.value : "";
    if (!stripBom(raw).trim()) {
      return { cards: [], detected: "empty", error: "" };
    }
    const opts = Object.assign({}, resolveImportDelimiters(), {
      forceJson: importState.loadedFileIsJson,
    });
    return parseImportText(raw, opts);
  }

  function updateImportPreview() {
    const els = getImportEls();
    if (!els.previewBox || !els.textarea) return;

    const raw = stripBom(els.textarea.value || "");
    if (!raw.trim()) {
      if (els.previewCount) {
        els.previewCount.textContent = "0 thẻ";
        els.previewCount.className = "import-preview-count";
      }
      els.previewBox.innerHTML =
        '<div class="import-preview-empty">Không có nội dung để xem trước</div>';
      return;
    }

    const parsed = getCurrentParsedImport();
    const total = parsed.cards.length;

    if (els.previewCount) {
      if (total > 0) {
        const tag = parsed.detected === "JSON" ? " (JSON)" : "";
        els.previewCount.textContent = total + " thẻ" + tag;
        els.previewCount.className = "import-preview-count is-ok";
      } else {
        els.previewCount.textContent = "0 thẻ";
        els.previewCount.className = "import-preview-count is-warn";
      }
    }

    if (total === 0) {
      const msg =
        parsed.error ||
        "Chưa tách được thẻ nào — hãy kiểm tra lại dấu ngăn cách bên trên.";
      els.previewBox.innerHTML =
        '<div class="import-preview-empty is-warn">' +
        ui.escapeHtml(msg) +
        "</div>";
      return;
    }

    const slice = parsed.cards.slice(0, PREVIEW_LIMIT);
    const html = slice.map(
      (c, idx) =>
        '<div class="import-preview-item">' +
        '<span class="import-preview-idx">' +
        (idx + 1) +
        "</span>" +
        '<span class="import-preview-front">' +
        ui.escapeHtml(c.front) +
        "</span>" +
        '<span class="import-preview-back">' +
        ui.escapeHtml(c.back) +
        "</span>" +
        "</div>"
    );

    if (total > slice.length) {
      html.push(
        '<div class="import-preview-more">... và ' +
          (total - slice.length) +
          " thẻ nữa</div>"
      );
    }

    els.previewBox.innerHTML = html.join("");
  }

  function resetImportForm() {
    const els = getImportEls();
    if (!els.modal) return;
    importState.userPickedDelimiter = false;
    clearSelectedImportFile(false);
    if (els.textarea) els.textarea.value = "";
    if (els.nameInput) els.nameInput.value = "bai_moi";
    if (els.folderInput) els.folderInput.value = "";
    if (els.termCustom) els.termCustom.value = "";
    if (els.cardCustom) els.cardCustom.value = "";
    setRadioValue("import-term-sep", "tab");
    setRadioValue("import-card-sep", "newline");
    updateImportPreview();
  }

  function sanitizeJsonFilename(rawName) {
    const clean = String(rawName || "")
      .trim()
      .replace(/\.json$/i, "")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .replace(/\s+/g, "_")
      .replace(/^_+|_+$/g, "");
    return (clean || "bai_moi") + ".json";
  }

  function downloadCardsJsonFile(cards, fileName) {
    const blob = new Blob([JSON.stringify(cards, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function buildTrialCards(deckId, rawCards) {
    return rawCards.map((c, index) => {
      const front = utils.normalizeText(c.front || "");
      const back = utils.normalizeText(c.back || "");
      const lines = front
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      const displayMain = lines[0] || front;
      const displaySub = lines.slice(1).join(" • ");
      const key = "trial_" + index;
      return {
        deckId,
        index,
        key,
        cardKey: key,
        explicitId: "",
        schema: "front_back",
        origFront: front,
        origBack: back,
        origHira: "",
        origKanji: "",
        note: "",
        front,
        back,
        displayMain,
        displaySub,
        kana: displayMain,
        kanji: displaySub,
        speechText: displayMain || front,
        isEdited: false,
        editRecord: null,
        aliases: [key],
      };
    });
  }

  function bindDropZone(el) {
    if (!el) return;
    el.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      el.classList.add("is-dragover");
    });
    el.addEventListener("dragleave", () => {
      el.classList.remove("is-dragover");
    });
    el.addEventListener("drop", (ev) => {
      ev.preventDefault();
      el.classList.remove("is-dragover");
      const f =
        ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (f) loadImportFile(f);
    });
  }

  function bindImportModal() {
    const els = getImportEls();
    if (!els.modal) return;

    const close = () => ui.closeModal("import-modal");
    if (els.btnClose) els.btnClose.addEventListener("click", close);
    if (els.btnCancel) els.btnCancel.addEventListener("click", close);
    els.modal.addEventListener("click", (ev) => {
      if (
        ev.target === els.modal ||
        ev.target.classList.contains("modal-backdrop")
      ) {
        close();
      }
    });

    if (els.btnPickFile && els.fileInput) {
      els.btnPickFile.addEventListener("click", () => {
        els.fileInput.value = "";
        els.fileInput.click();
      });
      els.fileInput.addEventListener("change", () => {
        const f = els.fileInput.files && els.fileInput.files[0];
        if (f) loadImportFile(f);
      });
    }

    if (els.btnClearFile) {
      els.btnClearFile.addEventListener("click", () => {
        clearSelectedImportFile(true);
      });
    }

    bindDropZone(els.fileBar);
    bindDropZone(els.textarea);

    if (els.textarea) {
      els.textarea.addEventListener("input", () => {
        const val = stripBom(els.textarea.value || "");
        const trimmed = val.trim();
        if (!trimmed) {
          importState.userPickedDelimiter = false;
          importState.loadedFileIsJson = false;
        } else {
          if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) {
            importState.loadedFileIsJson = false;
          }
          if (!importState.userPickedDelimiter) {
            autoDetectAndSyncRadios(val);
          }
        }
        updateImportPreview();
      });
    }

    document
      .querySelectorAll(
        'input[name="import-term-sep"], input[name="import-card-sep"]'
      )
      .forEach((radio) => {
        radio.addEventListener("change", () => {
          importState.userPickedDelimiter = true;
          if (radio.value === "custom") {
            const targetInput =
              radio.name === "import-term-sep"
                ? els.termCustom
                : els.cardCustom;
            if (targetInput) setTimeout(() => targetInput.focus(), 0);
          }
          updateImportPreview();
        });
      });

    if (els.termCustom) {
      els.termCustom.addEventListener("focus", () => {
        setRadioValue("import-term-sep", "custom");
        importState.userPickedDelimiter = true;
        updateImportPreview();
      });
      els.termCustom.addEventListener("input", () => {
        setRadioValue("import-term-sep", "custom");
        importState.userPickedDelimiter = true;
        updateImportPreview();
      });
    }

    if (els.cardCustom) {
      els.cardCustom.addEventListener("focus", () => {
        setRadioValue("import-card-sep", "custom");
        importState.userPickedDelimiter = true;
        updateImportPreview();
      });
      els.cardCustom.addEventListener("input", () => {
        setRadioValue("import-card-sep", "custom");
        importState.userPickedDelimiter = true;
        updateImportPreview();
      });
    }

    if (els.btnTrial) {
      els.btnTrial.addEventListener("click", () => {
        const parsed = getCurrentParsedImport();
        if (parsed.cards.length === 0) {
          ui.toast(parsed.error || "Chưa có thẻ hợp lệ để học thử.", "error");
          return;
        }
        if (!App.quiz) return;

        installTrialProgressGuard();
        _trialProgress.clear();

        const rawName =
          (els.nameInput &&
            els.nameInput.value.trim().replace(/\.json$/i, "")) ||
          "bai_moi";
        const trialDeckId = TRIAL_PREFIX + Date.now();
        const trialCards = buildTrialCards(trialDeckId, parsed.cards);
        const items = trialCards.map((card) => ({
          deckId: trialDeckId,
          deckName: rawName,
          card,
        }));

        if (App.audio) App.audio.unlockAudio();
        close();
        App.quiz.startCustomItems(items, "Học thử: " + rawName);
      });
    }

    if (els.btnSubmit) {
      els.btnSubmit.addEventListener("click", () => {
        const parsed = getCurrentParsedImport();
        if (parsed.cards.length === 0) {
          ui.toast(parsed.error || "Chưa có thẻ hợp lệ để lưu.", "error");
          return;
        }

        const deckName =
          (els.nameInput &&
            els.nameInput.value.trim().replace(/\.json$/i, "").trim()) ||
          "bai_moi";
        const groupPath = els.folderInput
          ? utils.normalizePath(els.folderInput.value || "")
          : "";
        const fileName = sanitizeJsonFilename(deckName);

        const created = App.data.addCustomDeck({
          name: deckName,
          groupPath,
          cards: parsed.cards,
        });
        if (!created) {
          ui.toast("Không tạo được bài học mới.", "error");
          return;
        }

        try {
          downloadCardsJsonFile(parsed.cards, fileName);
          ui.toast(
            'Đã lưu "' +
              deckName +
              '" (' +
              parsed.cards.length +
              " thẻ) & tải " +
              fileName,
            "ok"
          );
        } catch (_err) {
          ui.toast(
            'Đã lưu "' +
              deckName +
              '" (' +
              parsed.cards.length +
              " thẻ) vào thư viện.",
            "ok"
          );
        }

        resetImportForm();
        close();
        if (App.lobby) App.lobby.render();
      });
    }
  }

  /* ==================== FALLBACK MỞ MODAL NGOÀI SẢNH ==================== */

  function bindLobbyModalFallbacks() {
    if (document.body && document.body.dataset.lobbyModalFallback === "1") return;
    if (document.body) document.body.dataset.lobbyModalFallback = "1";

    document.addEventListener("click", (ev) => {
      if (!ev.target || typeof ev.target.closest !== "function") return;

      const btnSettings = ev.target.closest("#btn-open-settings");
      if (btnSettings) {
        const modal = document.getElementById("settings-modal");
        if (modal && modal.classList.contains("hidden")) {
          if (App.quiz && typeof App.quiz.pauseTimers === "function") {
            App.quiz.pauseTimers();
          }
          ui.openModal("settings-modal");
        }
        return;
      }

      const btnImport = ev.target.closest("#btn-open-import");
      if (btnImport) {
        const modal = document.getElementById("import-modal");
        if (modal && modal.classList.contains("hidden")) {
          ui.openModal("import-modal");
        }
      }
    });
  }

  /* ==================== TỰ ĐỘNG CẬP NHẬT FORM KHI MỞ MODAL ==================== */

  function hookOpenModalRefresh() {
    if (ui._openModalRefreshHooked) return;
    ui._openModalRefreshHooked = true;
    const origOpen = ui.openModal;
    ui.openModal = function (modalId) {
      if (modalId === "settings-modal") populateSettingsForm();
      if (modalId === "import-modal") updateImportPreview();
      return origOpen.call(ui, modalId);
    };
  }

  /* ==================== KHỞI ĐỘNG CHÍNH ==================== */

  function runBackgroundSyncOnStartup() {
    const st = App.storage.getState();
    if (!st.settings.autoSync || !App.storage.getEffectiveSyncUrl()) return;
    if (!App.data || typeof App.data.syncNow !== "function") return;
    App.data.syncNow({ full: false }).catch((err) => {
      console.warn("[Startup Sync]", err && err.message ? err.message : err);
    });
  }

  function bindGlobalEvents() {
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && ui.getTopOpenModal()) {
        ev.preventDefault();
        ui.closeTopModal();
      }
    });

    window.addEventListener("online", () => {
      const st = App.storage.getState();
      if (
        st.settings.autoSync &&
        App.storage.getEffectiveSyncUrl() &&
        App.data &&
        typeof App.data.syncNow === "function"
      ) {
        App.data.syncNow({ full: false }).catch(() => {});
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        const st = App.storage.getState();
        const hasDirty = Object.keys(st.dirtyDecks || {}).some(
          (k) => st.dirtyDecks[k]
        );
        if (
          hasDirty &&
          st.settings.autoSync &&
          App.storage.getEffectiveSyncUrl() &&
          App.data &&
          typeof App.data.syncNow === "function"
        ) {
          App.data.syncNow({ full: false }).catch(() => {});
        }
      }
    });
  }

  function bootstrap() {
    const st = App.storage.loadState();
    ui.applyFontSizes(st.settings);
    applyCollapseNotesPref(readCollapseNotesPref());
    initSquareFavicon();
    installTrialProgressGuard();

    hookOpenModalRefresh();
    bindSettingsModal();
    bindImportModal();
    bindLobbyModalFallbacks();
    bindGlobalEvents();

    if (App.edit && typeof App.edit.bindEditModalEvents === "function") {
      try {
        App.edit.bindEditModalEvents();
      } catch (err) {
        console.error("[Bootstrap] App.edit.bindEditModalEvents error:", err);
      }
    }
    if (App.lobby && typeof App.lobby.init === "function") {
      try {
        App.lobby.init();
      } catch (err) {
        console.error("[Bootstrap] App.lobby.init error:", err);
      }
    }
    if (App.progress && typeof App.progress.init === "function") {
      try {
        App.progress.init();
      } catch (err) {
        console.error("[Bootstrap] App.progress.init error:", err);
      }
    }
    if (App.quiz && typeof App.quiz.init === "function") {
      try {
        App.quiz.init();
      } catch (err) {
        console.error("[Bootstrap] App.quiz.init error:", err);
      }
    }

    updateHeaderSyncBadge();
    ui.showScreen("screen-lobby");
    setTimeout(runBackgroundSyncOnStartup, 400);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  } else {
    bootstrap();
  }

  App.main = {
    parseImportText,
    populateSettingsForm,
    exportBackupFile,
  };
})();
