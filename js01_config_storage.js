/*
 * js01_config_storage.js
 * - CFG (khóa localStorage, DEFAULT_SYNC_URL, GITHUB_URL, cỡ chữ, bảng font, giới hạn SRS, SUBSTEP_LEVELS đủ 7 bậc)
 * - utils (làm tròn 4 chữ số thập phân, chuẩn hóa Unix giây, NFC, xuống dòng, cleanDeckKey, lọc URL,
 *          normalizeSubstepRep, formatLevelStep, getDefaultIntervalDays cho đủ 16 nấc Lv0..Lv10)
 * - normalize (chuẩn hóa settings gồm autoPlayDelayMs/font/bold/crossCount 0-50 an toàn null/rỗng,
 *              progress đúng 10 trường Code.gs + gộp khóa cleanDeckKey, wordEdits, customDecks)
 * - storage (loadState, saveState, updateSettings phát sự kiện app:settings-updated, dirtyDecks, backup/export,
 *            luôn lấy trực tiếp DEFAULT_SYNC_URL)
 * - ui (toast, escapeHtml, formatRelativeTime, cỡ chữ + font/độ đậm dòng 1 & 2, chuyển màn hình, modal, hiện URL mặc định)
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});

  const LEVELS = [0, 1, 2, 3, 5, 6, 8, 9, 10];
  const LEARNED_LEVELS = [1, 2, 3, 5, 6, 8, 9, 10];
  // Đủ 7 bậc có 2 bước 1/2 & 2/2 (trừ Lv0 và Lv10)
  const SUBSTEP_LEVELS = [1, 2, 3, 5, 6, 8, 9];
  const SESSION_SIZES = ["10", "15", "20", "25", "30", "40", "50", "all"];
  const QUIZ_MODES = ["ja_to_vi", "vi_to_ja", "mixed"];
  const SORT_MODES = ["due_first", "name_asc", "progress_asc", "new_first"];
  const ESCAPED_NL_RE = /\\r\\n|\\r|\\n/g;

  const FONT_FAMILIES = {
    system:
      'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans JP", "Hiragino Sans", "Yu Gothic UI", Arial, sans-serif',
    noto_sans_jp:
      '"Noto Sans JP", system-ui, -apple-system, "Segoe UI", Arial, sans-serif',
    noto_serif_jp:
      '"Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", Georgia, serif',
    m_plus_rounded:
      '"M PLUS Rounded 1c", "Noto Sans JP", system-ui, sans-serif',
    biz_udpgothic:
      '"BIZ UDPGothic", "Noto Sans JP", "Yu Gothic UI", system-ui, sans-serif',
    klee_one:
      '"Klee One", "Noto Serif JP", "Yu Mincho", serif',
    system_serif:
      '"Hiragino Mincho ProN", "Yu Mincho", "MS PMincho", Georgia, "Times New Roman", serif',
    monospace:
      'ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  };
  const FONT_KEYS = Object.keys(FONT_FAMILIES);

  const CFG = {
    // Khóa localStorage giữ nguyên như bản cũ
    STORAGE_KEY: "knowt_web_srs_state_v1",
    BACKUP_SCHEMA: 5,
    CODE_GS_SCHEMA: 1,
    // Web JS chỉ dùng duy nhất URL này (độc lập với Python và decks_index.js)
    DEFAULT_SYNC_URL: "https://script.google.com/macros/s/AKfycbz5duFcWVQGckaeLq42-QYRhJvtTegkglskfRAidJamxBbPLgwxz9-INrJ8DUWEyMYS/exec",
    SYNC_TOKEN: "",
    SYNC_TIMEOUT_MS: 25000,
    MAX_INTERVAL_DAYS: 365,
    APP_TITLE: "Listen & Learn",
    LOGO_PATH: "logo_trangchu.png",
    GITHUB_URL: "https://github.com/LonG-HaiRrr/hoc_tu_moi",
    LEVELS,
    LEARNED_LEVELS,
    SUBSTEP_LEVELS,
    SESSION_SIZES,
    QUIZ_MODES,
    SORT_MODES,
    FONT_FAMILIES,
    FONT_KEYS,
    FONT_DEFAULTS: {
      fsQMain: 44,
      fsQSub: 28,
      fsOptMain: 16,
      fsMeanNote: 14,
      fontQMain: "system",
      fontQSub: "system",
      boldQMain: true,
      boldQSub: false,
    },
    FONT_LIMITS: {
      fsQMain: [24, 72],
      fsQSub: [16, 48],
      fsOptMain: [13, 28],
      fsMeanNote: [2, 24],
    },
  };

  function hasNumVal(val) {
    if (val === undefined || val === null || val === "") return false;
    return Number.isFinite(Number(val));
  }

  const utils = {
    nowSec() {
      return Math.floor(Date.now() / 1000);
    },

    nowMs() {
      return Date.now();
    },

    toUnixSec(val) {
      if (val === null || val === undefined || val === "") return 0;
      let n = Number(val);
      if (!Number.isFinite(n)) {
        const parsed = Date.parse(String(val));
        if (!Number.isFinite(parsed) || parsed <= 0) return 0;
        n = parsed;
      }
      if (n <= 0) return 0;
      if (n >= 1e12) return Math.floor(n / 1000);
      return Math.floor(n);
    },

    round4(val) {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0) return 0;
      return Math.round(n * 10000) / 10000;
    },

    minutesToDays4(minutes) {
      return utils.round4(Number(minutes) / 1440);
    },

    clamp(val, min, max) {
      const n = Number(val);
      if (!Number.isFinite(n)) return min;
      return Math.min(max, Math.max(min, n));
    },

    normalizeUnicode(val) {
      if (val === null || val === undefined) return "";
      let s = String(val);
      if (typeof s.normalize === "function") {
        s = s.normalize("NFC");
      }
      return s.trim();
    },

    normalizeText(val) {
      if (val === null || val === undefined) return "";
      let s = String(val)
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .replace(ESCAPED_NL_RE, "\n");
      if (typeof s.normalize === "function") {
        s = s.normalize("NFC");
      }
      return s
        .split("\n")
        .map((line) => line.replace(/[ \t]+$/g, ""))
        .join("\n")
        .trim();
    },

    normalizeKeyText(val) {
      return utils.normalizeText(val).toLowerCase().replace(/\s+/g, " ").trim();
    },

    cleanOptionalText(val) {
      if (typeof val !== "string") return undefined;
      const t = utils.normalizeText(val);
      return t.length > 0 ? t : undefined;
    },

    cleanSyncUrl(raw) {
      if (typeof raw !== "string") return "";
      return raw
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/\s+/g, "")
        .replace(/^["']+|["']+$/g, "");
    },

    normalizePath(rawPath) {
      return String(rawPath || "")
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\.\/+/, "")
        .replace(/\/{2,}/g, "/")
        .replace(/^\/+|\/+$/g, "");
    },

    // Chuẩn hóa ID bài để so khớp & lưu đồng nhất (bỏ tiền tố data/ và đuôi .json, giữ nguyên hoa/thường)
    cleanDeckKey(rawDeckId) {
      let s = utils.normalizePath(utils.normalizeUnicode(rawDeckId || ""));
      if (!s) return "";
      s = s.replace(/^data\//i, "").replace(/\.json$/i, "");
      return utils.normalizePath(s);
    },

    makeEditKey(deckId, cardKey) {
      return String(deckId || "").trim() + "||" + String(cardKey || "").trim();
    },

    normalizeLevelNumber(rawLv) {
      const n = Math.floor(Number(rawLv));
      if (!Number.isFinite(n) || n <= 0) return 0;
      if (n === 4) return 3;
      if (n === 7) return 6;
      if (n >= 10) return 10;
      return LEVELS.includes(n) ? n : 1;
    },

    // Chuẩn hóa rep thành 1 (bước 1/2) hoặc 2 (bước 2/2) cho 7 bậc có bước con; Lv0 và Lv10 = 0
    normalizeSubstepRep(lv, rawRep) {
      const cleanLv = utils.normalizeLevelNumber(lv);
      if (!SUBSTEP_LEVELS.includes(cleanLv)) return 0;
      const n = Math.floor(Number(rawRep) || 0);
      return n >= 2 ? 2 : 1;
    },

    // Khoảng ôn mặc định thống nhất cho đủ 16 nấc (Lv0, Lv1 1/2..Lv9 2/2, Lv10)
    getDefaultIntervalDays(lv, rep) {
      const cleanLv = utils.normalizeLevelNumber(lv);
      const step = utils.normalizeSubstepRep(cleanLv, rep);
      if (cleanLv === 0) return 0;
      if (cleanLv === 1) return step >= 2 ? utils.minutesToDays4(25) : utils.minutesToDays4(20);
      if (cleanLv === 2) return step >= 2 ? utils.minutesToDays4(45) : utils.minutesToDays4(30);
      if (cleanLv === 3) return step >= 2 ? utils.minutesToDays4(360) : utils.minutesToDays4(60);
      if (cleanLv === 5) return step >= 2 ? 1.5 : 1;
      if (cleanLv === 6) return step >= 2 ? 3.5 : 3;
      if (cleanLv === 8) return step >= 2 ? 5.5 : 5;
      if (cleanLv === 9) return step >= 2 ? 9 : 8;
      return 10;
    },

    // Nhãn thống nhất: "Lv0", "Lv1 1/2", "Lv1 2/2", ..., "Lv9 2/2", "Lv10"
    formatLevelStep(lv, rep) {
      const cleanLv = utils.normalizeLevelNumber(lv);
      if (!SUBSTEP_LEVELS.includes(cleanLv)) return "Lv" + cleanLv;
      const step = utils.normalizeSubstepRep(cleanLv, rep);
      return "Lv" + cleanLv + " " + step + "/2";
    },

    safeJsonParse(text, fallback) {
      try {
        return JSON.parse(text);
      } catch (_err) {
        return fallback;
      }
    },

    naturalCompare(a, b) {
      return String(a || "").localeCompare(String(b || ""), "vi", {
        numeric: true,
        sensitivity: "base",
      });
    },
  };

  function createDefaultSettings() {
    return {
      quizMode: "ja_to_vi",
      sessionSize: "20",
      crossCount: 4,
      shuffleOptions: true,
      autoPlayAudio: true,
      autoPlayDelayMs: 0,
      autoNext: true,
      autoNextDelayMs: 900,
      ttsRate: 1.0,
      ttsEngine: "auto",
      syncUrl: utils.cleanSyncUrl(CFG.DEFAULT_SYNC_URL),
      syncToken: "",
      autoSync: true,
      fsQMain: CFG.FONT_DEFAULTS.fsQMain,
      fsQSub: CFG.FONT_DEFAULTS.fsQSub,
      fsOptMain: CFG.FONT_DEFAULTS.fsOptMain,
      fsMeanNote: CFG.FONT_DEFAULTS.fsMeanNote,
      fontQMain: CFG.FONT_DEFAULTS.fontQMain,
      fontQSub: CFG.FONT_DEFAULTS.fontQSub,
      boldQMain: CFG.FONT_DEFAULTS.boldQMain,
      boldQSub: CFG.FONT_DEFAULTS.boldQSub,
      sortMode: "due_first",
    };
  }

  function createDefaultState() {
    return {
      version: CFG.BACKUP_SCHEMA,
      // progress[deckId][cardKey] = { lv, rep, interval, due, lastRev, ease, hard, lapses, okCount, wrongCount }
      progress: {},
      // wordEdits["deckId||cardKey"] = { deck_id, card_key, front?, back?, updated_at, status }
      wordEdits: {},
      dirtyDecks: {},
      customDecks: [],
      settings: createDefaultSettings(),
      lastSyncAt: 0, // Unix giây
      lastSyncStatus: "idle",
      lastSyncError: "",
      updatedAt: 0, // Unix giây
    };
  }

  function normalizeSettings(raw) {
    const base = createDefaultSettings();
    const src = raw && typeof raw === "object" ? raw : {};

    let mode = src.quizMode || src.quizDirection || base.quizMode;
    if (mode === "ja-vi") mode = "ja_to_vi";
    if (mode === "vi-ja") mode = "vi_to_ja";
    base.quizMode = QUIZ_MODES.includes(mode) ? mode : "ja_to_vi";

    let size = src.sessionSize;
    if (size === 0 || size === "0" || String(size).toLowerCase() === "all") {
      size = "all";
    } else if (size !== undefined && size !== null && size !== "") {
      size = String(size);
    } else {
      size = base.sessionSize;
    }
    base.sessionSize = SESSION_SIZES.includes(size) ? size : "20";

    const rawCross =
      src.crossCount !== undefined ? src.crossCount : src.crossDeckCount;
    base.crossCount = Math.round(
      utils.clamp(hasNumVal(rawCross) ? rawCross : base.crossCount, 0, 50)
    );

    const rawShuffle =
      src.shuffleOptions !== undefined ? src.shuffleOptions : src.shuffleNew;
    base.shuffleOptions =
      rawShuffle !== undefined ? Boolean(rawShuffle) : base.shuffleOptions;

    const rawAutoPlay =
      src.autoPlayAudio !== undefined ? src.autoPlayAudio : src.autoSpeak;
    base.autoPlayAudio =
      rawAutoPlay !== undefined ? Boolean(rawAutoPlay) : base.autoPlayAudio;

    base.autoPlayDelayMs = Math.round(
      utils.clamp(
        hasNumVal(src.autoPlayDelayMs)
          ? src.autoPlayDelayMs
          : base.autoPlayDelayMs,
        0,
        10000
      )
    );

    base.autoNext =
      src.autoNext !== undefined ? Boolean(src.autoNext) : base.autoNext;

    base.autoNextDelayMs = Math.round(
      utils.clamp(
        hasNumVal(src.autoNextDelayMs)
          ? src.autoNextDelayMs
          : base.autoNextDelayMs,
        250,
        4000
      )
    );

    base.ttsRate = Number(
      utils
        .clamp(hasNumVal(src.ttsRate) ? src.ttsRate : base.ttsRate, 0.6, 1.5)
        .toFixed(2)
    );

    base.ttsEngine = ["auto", "google", "webspeech"].includes(src.ttsEngine)
      ? src.ttsEngine
      : "auto";

    // Luôn ép về DEFAULT_SYNC_URL, bỏ qua URL cũ trong localStorage/backup/form
    base.syncUrl = utils.cleanSyncUrl(CFG.DEFAULT_SYNC_URL);
    base.syncToken =
      typeof src.syncToken === "string" ? src.syncToken.trim() : "";
    base.autoSync =
      src.autoSync !== undefined ? Boolean(src.autoSync) : base.autoSync;

    base.fsQMain = Math.round(
      utils.clamp(
        hasNumVal(src.fsQMain) ? src.fsQMain : base.fsQMain,
        CFG.FONT_LIMITS.fsQMain[0],
        CFG.FONT_LIMITS.fsQMain[1]
      )
    );
    base.fsQSub = Math.round(
      utils.clamp(
        hasNumVal(src.fsQSub) ? src.fsQSub : base.fsQSub,
        CFG.FONT_LIMITS.fsQSub[0],
        CFG.FONT_LIMITS.fsQSub[1]
      )
    );
    base.fsOptMain = Math.round(
      utils.clamp(
        hasNumVal(src.fsOptMain) ? src.fsOptMain : base.fsOptMain,
        CFG.FONT_LIMITS.fsOptMain[0],
        CFG.FONT_LIMITS.fsOptMain[1]
      )
    );
    base.fsMeanNote = Math.round(
      utils.clamp(
        hasNumVal(src.fsMeanNote) ? src.fsMeanNote : base.fsMeanNote,
        CFG.FONT_LIMITS.fsMeanNote[0],
        CFG.FONT_LIMITS.fsMeanNote[1]
      )
    );

    base.fontQMain = FONT_KEYS.includes(src.fontQMain)
      ? src.fontQMain
      : base.fontQMain;
    base.fontQSub = FONT_KEYS.includes(src.fontQSub)
      ? src.fontQSub
      : base.fontQSub;
    base.boldQMain =
      src.boldQMain !== undefined ? Boolean(src.boldQMain) : base.boldQMain;
    base.boldQSub =
      src.boldQSub !== undefined ? Boolean(src.boldQSub) : base.boldQSub;

    base.sortMode = SORT_MODES.includes(src.sortMode)
      ? src.sortMode
      : "due_first";

    return base;
  }

  // Khớp 100% schema 10 trường của Code.gs (thời gian Unix giây, interval 4 chữ số thập phân)
  function normalizeCardEntry(raw) {
    if (!raw || typeof raw !== "object") return null;

    let lv = utils.normalizeLevelNumber(raw.lv);

    const rawRep =
      raw.rep !== undefined
        ? raw.rep
        : raw.step !== undefined
        ? raw.step
        : raw.hardStep !== undefined
        ? raw.hardStep
        : raw.streak !== undefined
        ? raw.streak
        : raw.reps;
    let rep = Math.max(0, Math.floor(Number(rawRep) || 0));

    const lapses = Math.max(0, Math.floor(Number(raw.lapses) || 0));
    const okCount = Math.max(0, Math.floor(Number(raw.okCount) || 0));
    const wrongCount = Math.max(0, Math.floor(Number(raw.wrongCount) || 0));

    const rawLastRev =
      raw.lastRev !== undefined
        ? raw.lastRev
        : raw.lastReview !== undefined
        ? raw.lastReview
        : raw.lastReviewed !== undefined
        ? raw.lastReviewed
        : raw.updatedAt !== undefined
        ? raw.updatedAt
        : raw.updated_at;
    const lastRev = utils.toUnixSec(rawLastRev);

    const rawInterval =
      raw.interval !== undefined ? raw.interval : raw.intervalDays;
    let interval = utils.round4(rawInterval);
    if (!Number.isFinite(interval) || interval < 0) interval = 0;
    if (interval > CFG.MAX_INTERVAL_DAYS) interval = CFG.MAX_INTERVAL_DAYS;

    const rawDue = raw.due !== undefined ? raw.due : raw.dueAt;
    let due = utils.toUnixSec(rawDue);

    let ease = Number(raw.ease);
    if (!Number.isFinite(ease) || ease <= 0) ease = 2.5;
    ease = utils.round4(utils.clamp(ease, 1.3, 4.0));

    let hard =
      raw.hard === true ||
      raw.hard === 1 ||
      raw.hard === "1" ||
      raw.isHard === true ||
      raw.isHard === 1;

    // Khóa cứng: từ có bằng chứng đã từng học KHÔNG BAO GIỜ về lại Lv0
    const hasStudiedEvidence =
      lv >= 1 ||
      raw.everStudied === true ||
      okCount > 0 ||
      wrongCount > 0 ||
      lapses > 0;

    if (lv === 0 && hasStudiedEvidence) {
      lv = 1;
      hard = lapses > 0 || wrongCount >= okCount;
    }

    if (lv === 0) {
      return {
        lv: 0,
        rep: 0,
        interval: 0,
        due: 0,
        lastRev: 0,
        ease,
        hard: false,
        lapses: 0,
        okCount: 0,
        wrongCount: 0,
      };
    }

    // Chuẩn hóa rep theo đủ 7 bậc có bước con 1/2 (rep=1) & 2/2 (rep=2); Lv10 => 0
    rep = utils.normalizeSubstepRep(lv, rep);

    if (interval <= 0) {
      interval = utils.getDefaultIntervalDays(lv, rep);
    }

    if (due <= 0) {
      const baseSec = lastRev > 0 ? lastRev : utils.nowSec();
      due = Math.floor(baseSec + interval * 86400);
    }

    if (lv >= 3) hard = false;

    return {
      lv,
      rep,
      interval: utils.round4(interval),
      due,
      lastRev,
      ease,
      hard,
      lapses,
      okCount,
      wrongCount,
    };
  }

  function isStudiedEntry(entry) {
    if (!entry) return false;
    return (
      entry.lv >= 1 ||
      entry.okCount > 0 ||
      entry.wrongCount > 0 ||
      entry.lapses > 0
    );
  }

  function isDeckMapObject(obj) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
    return (
      "lv" in obj ||
      "due" in obj ||
      "dueAt" in obj ||
      "interval" in obj ||
      "intervalDays" in obj ||
      "lastRev" in obj ||
      "lastReviewed" in obj
    );
  }

  // Đồng nhất thuật toán merge với mergeCardEntry_ trong Code.gs + chặn Lv0 ghi đè từ đã học
  function mergeCardEntry(existing, incoming) {
    const cur = existing ? normalizeCardEntry(existing) : null;
    const inc = incoming ? normalizeCardEntry(incoming) : null;
    if (!inc) return cur;
    if (!cur) return inc;

    const curStudied = isStudiedEntry(cur);
    const incStudied = isStudiedEntry(inc);
    if (curStudied && !incStudied) return cur;
    if (incStudied && !curStudied) return inc;

    if (inc.lastRev > cur.lastRev) return inc;
    if (inc.lastRev < cur.lastRev) return cur;
    if (inc.lv !== cur.lv) return inc.lv > cur.lv ? inc : cur;
    if (inc.rep !== cur.rep) return inc.rep > cur.rep ? inc : cur;
    if (inc.due !== cur.due) return inc.due > cur.due ? inc : cur;
    if (inc.okCount + inc.wrongCount !== cur.okCount + cur.wrongCount) {
      return inc.okCount + inc.wrongCount > cur.okCount + cur.wrongCount
        ? inc
        : cur;
    }
    return inc;
  }

  // Hỗ trợ cả progress lồng { [deckId]: { [cardKey]: entry } } (Code.gs) lẫn phẳng "deckId::cardKey" (cũ)
  // Chuẩn hóa NFC + cleanDeckKey và gộp an toàn khi 2 khóa trùng nhau sau chuẩn hóa
  function normalizeProgressMap(raw) {
    const out = {};
    if (!raw || typeof raw !== "object") return out;

    const addEntry = (deckId, cardKey, entryRaw) => {
      const dId = utils.cleanDeckKey(deckId || "");
      const cKey = utils.normalizeUnicode(cardKey || "");
      if (!dId || !cKey) return;
      const clean = normalizeCardEntry(entryRaw);
      if (!clean) return;
      if (!out[dId]) out[dId] = {};
      out[dId][cKey] = out[dId][cKey]
        ? mergeCardEntry(out[dId][cKey], clean)
        : clean;
    };

    Object.keys(raw).forEach((k) => {
      const val = raw[k];
      if (!val || typeof val !== "object" || Array.isArray(val)) return;

      if (isDeckMapObject(val)) {
        const sepIdx = k.indexOf("::") >= 0 ? k.indexOf("::") : k.indexOf("||");
        if (sepIdx > 0) {
          addEntry(k.slice(0, sepIdx), k.slice(sepIdx + 2), val);
        }
        return;
      }

      const cardsObj =
        val.cards && typeof val.cards === "object" && !Array.isArray(val.cards)
          ? val.cards
          : val;
      Object.keys(cardsObj).forEach((cardKey) => {
        addEntry(k, cardKey, cardsObj[cardKey]);
      });
    });

    return out;
  }

  // Không bao giờ ép front/back thiếu thành "" để tránh xóa trắng chữ & mất âm TTS
  function normalizeWordEditRecord(raw, fallbackKey) {
    if (!raw || typeof raw !== "object") return null;

    let deckId = utils.cleanOptionalText(raw.deck_id || raw.deckId);
    let cardKey = utils.cleanOptionalText(
      raw.card_key || raw.cardKey || raw.key || raw.cardId
    );

    if ((!deckId || !cardKey) && typeof fallbackKey === "string") {
      const sep = fallbackKey.indexOf("||") >= 0 ? "||" : "::";
      const idx = fallbackKey.indexOf(sep);
      if (idx > 0) {
        if (!deckId) deckId = fallbackKey.slice(0, idx).trim();
        if (!cardKey) cardKey = fallbackKey.slice(idx + sep.length).trim();
      }
    }
    if (!deckId || !cardKey) return null;

    let front = utils.cleanOptionalText(raw.front);
    const kanji = utils.cleanOptionalText(raw.kanji);
    if (front !== undefined && kanji !== undefined && !front.includes("\n")) {
      front = front + "\n" + kanji;
    }
    const back = utils.cleanOptionalText(raw.back);

    if (front === undefined && back === undefined) return null;

    const statusRaw = String(raw.status || "pending").trim().toLowerCase();
    const out = {
      deck_id: deckId,
      card_key: cardKey,
      updated_at: utils.toUnixSec(raw.updated_at || raw.updatedAt),
      status: statusRaw === "applied" ? "applied" : "pending",
    };
    if (front !== undefined) out.front = front;
    if (back !== undefined) out.back = back;
    return out;
  }

  function normalizeWordEditsMap(raw) {
    const out = {};
    if (!raw) return out;

    const insert = (rec) => {
      if (!rec) return;
      const mapKey = utils.makeEditKey(rec.deck_id, rec.card_key);
      const cur = out[mapKey];
      if (!cur || rec.updated_at >= cur.updated_at) {
        out[mapKey] = cur ? Object.assign({}, cur, rec) : rec;
      }
    };

    if (Array.isArray(raw)) {
      raw.forEach((item) => insert(normalizeWordEditRecord(item)));
    } else if (typeof raw === "object") {
      Object.keys(raw).forEach((k) => insert(normalizeWordEditRecord(raw[k], k)));
    }
    return out;
  }

  function normalizeCustomDeck(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = utils.cleanOptionalText(raw.id);
    const name = utils.cleanOptionalText(raw.name || raw.title);
    if (!id || !name || !Array.isArray(raw.cards)) return null;

    return {
      id,
      name,
      groupPath: utils.normalizePath(raw.groupPath || raw.folder || ""),
      source: utils.cleanOptionalText(raw.source) || "import",
      updatedAt: utils.toUnixSec(raw.updatedAt) || utils.nowSec(),
      cards: raw.cards.filter(
        (c) => (c && typeof c === "object") || Array.isArray(c)
      ),
    };
  }

  function normalizeState(raw) {
    const base = createDefaultState();
    const src = raw && typeof raw === "object" ? raw : {};

    base.version = CFG.BACKUP_SCHEMA;
    base.settings = normalizeSettings(src.settings);
    base.progress = normalizeProgressMap(src.progress || src.decks);
    base.wordEdits = normalizeWordEditsMap(src.wordEdits || src.edits);

    base.dirtyDecks = {};
    if (src.dirtyDecks && typeof src.dirtyDecks === "object") {
      Object.keys(src.dirtyDecks).forEach((dId) => {
        if (!src.dirtyDecks[dId]) return;
        const cleanId = utils.cleanDeckKey(dId);
        if (cleanId) base.dirtyDecks[cleanId] = true;
      });
    }

    if (Array.isArray(src.customDecks)) {
      const seen = new Map();
      src.customDecks.forEach((d) => {
        const nd = normalizeCustomDeck(d);
        if (nd) seen.set(nd.id, nd);
      });
      base.customDecks = Array.from(seen.values());
    }

    base.lastSyncAt = utils.toUnixSec(src.lastSyncAt);
    base.lastSyncStatus = ["idle", "ok", "error", "syncing"].includes(
      src.lastSyncStatus
    )
      ? src.lastSyncStatus
      : "idle";
    base.lastSyncError =
      typeof src.lastSyncError === "string" ? src.lastSyncError : "";
    base.updatedAt = utils.toUnixSec(src.updatedAt);

    return base;
  }

  function mergeStateInto(target, incoming) {
    const base = normalizeState(target);
    const inc = incoming && typeof incoming === "object" ? incoming : {};
    const incProgress = normalizeProgressMap(inc.progress || inc.decks);

    Object.keys(incProgress).forEach((deckId) => {
      if (!base.progress[deckId]) base.progress[deckId] = {};
      const cards = incProgress[deckId];
      Object.keys(cards).forEach((cardKey) => {
        base.progress[deckId][cardKey] = mergeCardEntry(
          base.progress[deckId][cardKey],
          cards[cardKey]
        );
      });
    });

    const incEdits = normalizeWordEditsMap(inc.wordEdits || inc.edits);
    Object.keys(incEdits).forEach((k) => {
      const ie = incEdits[k];
      const ce = base.wordEdits[k];
      if (!ce) {
        base.wordEdits[k] = ie;
      } else if (ie.updated_at >= ce.updated_at) {
        base.wordEdits[k] = Object.assign({}, ce, ie);
      } else {
        base.wordEdits[k] = Object.assign({}, ie, ce);
      }
    });

    if (Array.isArray(inc.customDecks)) {
      const byId = new Map();
      base.customDecks.forEach((d) => byId.set(d.id, d));
      inc.customDecks.forEach((rawDeck) => {
        const d = normalizeCustomDeck(rawDeck);
        if (!d) return;
        const old = byId.get(d.id);
        if (!old || d.updatedAt >= old.updatedAt) byId.set(d.id, d);
      });
      base.customDecks = Array.from(byId.values());
    }

    if (inc.settings && typeof inc.settings === "object") {
      base.settings = normalizeSettings(
        Object.assign({}, base.settings, inc.settings)
      );
    }

    base.lastSyncAt = Math.max(base.lastSyncAt, utils.toUnixSec(inc.lastSyncAt));
    base.updatedAt = Math.max(base.updatedAt, utils.toUnixSec(inc.updatedAt));
    return base;
  }

  let _stateCache = null;

  function loadState() {
    try {
      const rawText = window.localStorage.getItem(CFG.STORAGE_KEY);
      if (!rawText) {
        _stateCache = createDefaultState();
        return _stateCache;
      }
      const parsed = utils.safeJsonParse(rawText, null);
      _stateCache = normalizeState(parsed);
      // Tránh kẹt nút Đồng bộ ở trạng thái "syncing" nếu reload giữa chừng
      if (_stateCache.lastSyncStatus === "syncing") {
        _stateCache.lastSyncStatus = "idle";
      }
      return _stateCache;
    } catch (_err) {
      _stateCache = createDefaultState();
      return _stateCache;
    }
  }

  function saveState(nextState) {
    const normalized = normalizeState(
      nextState || _stateCache || createDefaultState()
    );
    normalized.updatedAt = utils.nowSec();
    _stateCache = normalized;
    try {
      window.localStorage.setItem(CFG.STORAGE_KEY, JSON.stringify(normalized));
      return true;
    } catch (err) {
      console.error("[Storage] Không lưu được localStorage:", err);
      ui.toast(
        "Không lưu được bộ nhớ trình duyệt (có thể đầy dung lượng).",
        "error"
      );
      return false;
    }
  }

  function getState() {
    if (!_stateCache) return loadState();
    return _stateCache;
  }

  function updateSettings(patch) {
    const st = getState();
    st.settings = normalizeSettings(Object.assign({}, st.settings, patch || {}));
    saveState(st);
    ui.applyFontSizes(st.settings);
    try {
      window.dispatchEvent(
        new CustomEvent("app:settings-updated", {
          detail: Object.assign({}, st.settings),
        })
      );
    } catch (_err) {
      // Bỏ qua nếu môi trường không hỗ trợ CustomEvent
    }
    return st.settings;
  }

  function markDeckDirty(deckId) {
    const cleanId = utils.cleanDeckKey(deckId);
    if (!cleanId) return;
    const st = getState();
    st.dirtyDecks[cleanId] = true;
  }

  function clearDirtyDecks(deckIds) {
    const st = getState();
    if (!deckIds) {
      st.dirtyDecks = {};
      return;
    }
    deckIds.forEach((id) => {
      const cleanId = utils.cleanDeckKey(id);
      if (cleanId) delete st.dirtyDecks[cleanId];
      delete st.dirtyDecks[String(id || "").trim()];
    });
  }

  function resetLocalProgress(options) {
    const opts = options || {};
    const st = getState();
    st.progress = {};
    st.dirtyDecks = {};
    if (opts.includeEdits) st.wordEdits = {};
    if (opts.includeCustomDecks) st.customDecks = [];
    st.lastSyncAt = 0;
    st.lastSyncStatus = "idle";
    st.lastSyncError = "";
    saveState(st);
    return st;
  }

  function exportBackupObject() {
    const st = getState();
    return {
      schema: CFG.BACKUP_SCHEMA,
      exportedAt: utils.nowSec(),
      progress: st.progress,
      wordEdits: st.wordEdits,
      customDecks: st.customDecks,
      settings: st.settings,
    };
  }

  // Chỉ lấy duy nhất CFG.DEFAULT_SYNC_URL, không đọc localStorage hay decks_index.js
  function getEffectiveSyncUrlInfo() {
    return { url: utils.cleanSyncUrl(CFG.DEFAULT_SYNC_URL), source: "default" };
  }

  function getEffectiveSyncUrl() {
    return utils.cleanSyncUrl(CFG.DEFAULT_SYNC_URL);
  }

  function getEffectiveSyncToken() {
    const st = getState();
    const t =
      st.settings && typeof st.settings.syncToken === "string"
        ? st.settings.syncToken.trim()
        : "";
    return t || String(CFG.SYNC_TOKEN || "").trim();
  }

  const storage = {
    loadState,
    saveState,
    getState,
    updateSettings,
    markDeckDirty,
    clearDirtyDecks,
    resetLocalProgress,
    exportBackupObject,
    getEffectiveSyncUrlInfo,
    getEffectiveSyncUrl,
    getEffectiveSyncToken,
    mergeStateInto,
  };

  let _toastTimer = null;

  function fillEmptySettingsUrl() {
    setTimeout(() => {
      const urlInput = document.getElementById("set-sync-url");
      if (!urlInput) return;
      const eff = getEffectiveSyncUrl();
      if (eff) urlInput.value = eff;
    }, 0);
  }

  const ui = {
    escapeHtml(str) {
      return String(str === null || str === undefined ? "" : str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    },

    toast(message, type) {
      if (!message) return;
      let el = document.getElementById("app-toast");
      if (!el) {
        el = document.createElement("div");
        el.id = "app-toast";
        el.className = "app-toast";
        document.body.appendChild(el);
      }
      el.textContent = String(message);
      el.className = "app-toast show " + (type ? "toast-" + type : "toast-info");
      if (_toastTimer) clearTimeout(_toastTimer);
      _toastTimer = setTimeout(() => {
        el.classList.remove("show");
      }, 2800);
    },

    formatRelativeTime(ts) {
      const sec = utils.toUnixSec(ts);
      if (sec <= 0) return "Chưa đồng bộ";
      const diffSec = Math.max(0, utils.nowSec() - sec);
      if (diffSec < 45) return "Vừa xong";
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return diffMin + " phút trước";
      const diffHour = Math.floor(diffMin / 60);
      if (diffHour < 24) return diffHour + " giờ trước";
      const diffDay = Math.floor(diffHour / 24);
      return diffDay + " ngày trước";
    },

    formatIntervalDays(days) {
      const d = Number(days) || 0;
      if (d <= 0) return "Chưa học";
      const mins = Math.round(d * 1440);
      if (mins < 60) return mins + " phút";
      if (mins < 1440) {
        const hrs = Math.round((mins / 60) * 10) / 10;
        return hrs + " giờ";
      }
      const rounded = Math.round(d * 10) / 10;
      return rounded + " ngày";
    },

    applyFontSizes(settings) {
      const s = normalizeSettings(settings || getState().settings);
      const root = document.documentElement;
      root.style.setProperty("--fs-q-main", s.fsQMain + "px");
      root.style.setProperty("--fs-q-sub", s.fsQSub + "px");
      root.style.setProperty("--fs-opt-main", s.fsOptMain + "px");
      root.style.setProperty("--fs-mean-note", s.fsMeanNote + "px");
      root.style.setProperty(
        "--font-q-main",
        FONT_FAMILIES[s.fontQMain] || FONT_FAMILIES.system
      );
      root.style.setProperty(
        "--font-q-sub",
        FONT_FAMILIES[s.fontQSub] || FONT_FAMILIES.system
      );
      root.style.setProperty("--fw-q-main", s.boldQMain ? "800" : "400");
      root.style.setProperty("--fw-q-sub", s.boldQSub ? "700" : "400");
    },

    showScreen(screenId) {
      ["screen-lobby", "screen-quiz", "screen-progress"].forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle("hidden", id !== screenId);
      });
      window.scrollTo(0, 0);
    },

    fillEmptySettingsUrl,

    openModal(modalId) {
      const el = document.getElementById(modalId);
      if (!el) return false;
      el.classList.remove("hidden");
      document.body.classList.add("modal-open");
      if (modalId === "settings-modal") {
        fillEmptySettingsUrl();
      }
      return true;
    },

    closeModal(modalId) {
      const el = document.getElementById(modalId);
      if (!el) return false;
      el.classList.add("hidden");
      if (!ui.getTopOpenModal()) {
        document.body.classList.remove("modal-open");
      }
      return true;
    },

    getTopOpenModal() {
      const list = Array.from(document.querySelectorAll(".modal:not(.hidden)"));
      return list.length > 0 ? list[list.length - 1] : null;
    },

    closeTopModal() {
      const top = ui.getTopOpenModal();
      if (!top) return false;
      top.classList.add("hidden");
      if (!ui.getTopOpenModal()) {
        document.body.classList.remove("modal-open");
      }
      return true;
    },
  };

  function bindSettingsUrlObserver() {
    const modal = document.getElementById("settings-modal");
    if (!modal || modal.dataset.syncUrlObserved === "1") return;
    modal.dataset.syncUrlObserved = "1";
    let wasOpen = !modal.classList.contains("hidden");
    if (wasOpen) fillEmptySettingsUrl();

    const obs = new MutationObserver(() => {
      const isOpen = !modal.classList.contains("hidden");
      if (isOpen && !wasOpen) {
        fillEmptySettingsUrl();
      }
      wasOpen = isOpen;
    });
    obs.observe(modal, { attributes: true, attributeFilter: ["class"] });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindSettingsUrlObserver);
  } else {
    bindSettingsUrlObserver();
  }

  App.CFG = CFG;
  App.utils = utils;
  App.defaults = { createDefaultSettings, createDefaultState };
  App.normalize = {
    normalizeSettings,
    normalizeCardEntry,
    isStudiedEntry,
    normalizeProgressMap,
    normalizeWordEditRecord,
    normalizeWordEditsMap,
    normalizeCustomDeck,
    normalizeState,
    mergeCardEntry,
    mergeStateInto,
  };
  App.storage = storage;
  App.ui = ui;

  // Tương thích ngược
  window.S = storage;
})();
