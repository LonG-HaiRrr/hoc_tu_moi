/*
 * js02_srs.js
 * - Hệ SRS 9 mức / 16 nấc (bỏ Lv4, Lv7):
 *     Lv0, Lv1 1/2, Lv1 2/2, Lv2 1/2, Lv2 2/2, Lv3 1/2, Lv3 2/2,
 *     Lv5 1/2, Lv5 2/2, Lv6 1/2, Lv6 2/2, Lv8 1/2, Lv8 2/2, Lv9 1/2, Lv9 2/2, Lv10
 * - SUBSTEP_LEVELS = [1, 2, 3, 5, 6, 8, 9] (Lv0 và Lv10 luôn rep = 0, khớp js01_config_storage.js)
 * - STEPS, getStepIndex, getStepOptions, LEVEL_META, getLevelMeta
 * - formatLevelBadge (alias: getLevelLabel), formatIntervalShort, formatDueStatus, isDue (alias: isCardDue), isStudied
 * - makeEmptyEntry (alias: emptyEntry), safeEntry
 * - getNextIntervalDays, applyAnswer (alias: reviewCard), setManualLevel
 * - Bộ tra cứu & gộp khóa tiến độ an toàn (buildDeckLookupIndex, resolveDeckProgressKeys, getMergedDeckProgressInfo, ...)
 * - Thống kê thống nhất (computeDeckStatsFromMeta hỗ trợ cả nowSec số lẫn options object, computeFolderStats, byStep)
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});
  const CFG = App.CFG;
  const utils = App.utils;
  const norm = App.normalize;

  const LEVELS = (CFG && CFG.LEVELS) || [0, 1, 2, 3, 5, 6, 8, 9, 10];
  const LEARNED_LEVELS =
    (CFG && CFG.LEARNED_LEVELS) || [1, 2, 3, 5, 6, 8, 9, 10];
  const SUBSTEP_LEVELS =
    (CFG && CFG.SUBSTEP_LEVELS) || [1, 2, 3, 5, 6, 8, 9];
  const MAX_INTERVAL_DAYS = (CFG && CFG.MAX_INTERVAL_DAYS) || 365;

  // Thang tuyến tính đủ 16 nấc — dùng làm nguồn duy nhất cho lên/xuống bậc và dropdown chỉnh tay
  const STEPS = [
    { lv: 0, rep: 0 },
    { lv: 1, rep: 1 },
    { lv: 1, rep: 2 },
    { lv: 2, rep: 1 },
    { lv: 2, rep: 2 },
    { lv: 3, rep: 1 },
    { lv: 3, rep: 2 },
    { lv: 5, rep: 1 },
    { lv: 5, rep: 2 },
    { lv: 6, rep: 1 },
    { lv: 6, rep: 2 },
    { lv: 8, rep: 1 },
    { lv: 8, rep: 2 },
    { lv: 9, rep: 1 },
    { lv: 9, rep: 2 },
    { lv: 10, rep: 0 },
  ];

  const LEVEL_META = {
    0: {
      lv: 0,
      label: "Mới",
      shortLabel: "Lv0",
      color: "#64748b",
      bg: "rgba(100, 116, 139, 0.16)",
      intervalText: "Chưa học",
      hasSubstep: false,
      maxStep: 0,
    },
    1: {
      lv: 1,
      label: "Bắt đầu",
      shortLabel: "Lv1",
      color: "#ef4444",
      bg: "rgba(239, 68, 68, 0.16)",
      intervalText: "20–25 phút (2 bước)",
      hasSubstep: true,
      maxStep: 2,
    },
    2: {
      lv: 2,
      label: "Nhận diện",
      shortLabel: "Lv2",
      color: "#f97316",
      bg: "rgba(249, 115, 22, 0.16)",
      intervalText: "30–45 phút (2 bước)",
      hasSubstep: true,
      maxStep: 2,
    },
    3: {
      lv: 3,
      label: "Ghi nhớ",
      shortLabel: "Lv3",
      color: "#f59e0b",
      bg: "rgba(245, 158, 11, 0.16)",
      intervalText: "1–6 giờ (2 bước)",
      hasSubstep: true,
      maxStep: 2,
    },
    5: {
      lv: 5,
      label: "Quen thuộc",
      shortLabel: "Lv5",
      color: "#eab308",
      bg: "rgba(234, 179, 8, 0.16)",
      intervalText: "1–1.5 ngày (2 bước)",
      hasSubstep: true,
      maxStep: 2,
    },
    6: {
      lv: 6,
      label: "Khá vững",
      shortLabel: "Lv6",
      color: "#84cc16",
      bg: "rgba(132, 204, 22, 0.16)",
      intervalText: "3–3.5 ngày (2 bước)",
      hasSubstep: true,
      maxStep: 2,
    },
    8: {
      lv: 8,
      label: "Vững vàng",
      shortLabel: "Lv8",
      color: "#22c55e",
      bg: "rgba(34, 197, 94, 0.16)",
      intervalText: "5–5.5 ngày (2 bước)",
      hasSubstep: true,
      maxStep: 2,
    },
    9: {
      lv: 9,
      label: "Chuyên gia",
      shortLabel: "Lv9",
      color: "#06b6d4",
      bg: "rgba(6, 182, 212, 0.16)",
      intervalText: "8–9 ngày (2 bước)",
      hasSubstep: true,
      maxStep: 2,
    },
    10: {
      lv: 10,
      label: "Thành thạo",
      shortLabel: "Lv10",
      color: "#3b82f6",
      bg: "rgba(59, 130, 246, 0.16)",
      intervalText: "10+ ngày",
      hasSubstep: false,
      maxStep: 0,
    },
  };

  function getNowSec(customNow) {
    const n = Number(customNow);
    return Number.isFinite(n) && n > 0 ? utils.toUnixSec(n) : utils.nowSec();
  }

  function cleanDeckKey(rawDeckId) {
    if (utils && typeof utils.cleanDeckKey === "function") {
      return utils.cleanDeckKey(rawDeckId);
    }
    return String(rawDeckId || "")
      .normalize("NFC")
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\.\/+/, "")
      .replace(/\/{2,}/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/^data\//i, "")
      .replace(/\.json$/i, "")
      .replace(/^\/+|\/+$/g, "");
  }

  function getDeckBasename(cleanedKey) {
    const s = String(cleanedKey || "");
    const idx = s.lastIndexOf("/");
    return idx >= 0 ? s.slice(idx + 1) : s;
  }

  function isSubstepLevel(lv) {
    const n = utils.normalizeLevelNumber(lv);
    return SUBSTEP_LEVELS.includes(n);
  }

  function normalizeSubstepRep(lv, rawRep) {
    if (utils && typeof utils.normalizeSubstepRep === "function") {
      return utils.normalizeSubstepRep(lv, rawRep);
    }
    const n = utils.normalizeLevelNumber(lv);
    if (!SUBSTEP_LEVELS.includes(n)) return 0;
    return Math.floor(Number(rawRep) || 0) >= 2 ? 2 : 1;
  }

  function getStepIndex(lv, rep) {
    const cleanLv = utils.normalizeLevelNumber(lv);
    const cleanRep = normalizeSubstepRep(cleanLv, rep);
    const idx = STEPS.findIndex((s) => s.lv === cleanLv && s.rep === cleanRep);
    return idx >= 0 ? idx : 0;
  }

  function formatIntervalShort(days) {
    const d = Number(days) || 0;
    if (d <= 0) return "Mới";
    const mins = Math.round(d * 1440);
    if (mins <= 0) return "Mới";
    if (mins < 60) return mins + "p";
    if (mins < 1440) {
      const hrs = Math.round((mins / 60) * 10) / 10;
      return hrs + "h";
    }
    const rounded = Math.round(d * 10) / 10;
    return rounded + "n";
  }

  function formatLevelBadge(entryOrLv, maybeRep) {
    let lv = 0;
    let rep = 0;
    if (entryOrLv && typeof entryOrLv === "object") {
      lv = utils.normalizeLevelNumber(entryOrLv.lv);
      rep = Math.floor(Number(entryOrLv.rep) || 0);
    } else {
      lv = utils.normalizeLevelNumber(entryOrLv);
      rep = Math.floor(Number(maybeRep) || 0);
    }
    if (utils && typeof utils.formatLevelStep === "function") {
      return utils.formatLevelStep(lv, rep);
    }
    if (lv <= 0 || lv >= 10 || !isSubstepLevel(lv)) return "Lv" + lv;
    const step = rep >= 2 ? 2 : 1;
    return "Lv" + lv + " " + step + "/2";
  }

  function getLevelMeta(lv, rep) {
    const n = utils.normalizeLevelNumber(lv);
    const base = LEVEL_META[n] || LEVEL_META[0];
    const step = normalizeSubstepRep(n, rep);
    return Object.assign({}, base, {
      step,
      badge: formatLevelBadge(n, step),
    });
  }

  function getNextIntervalDays(lv, rep, _ease, prevIntervalDays) {
    const n = utils.normalizeLevelNumber(lv);
    const step = normalizeSubstepRep(n, rep);
    let days = 0;

    if (n <= 0) return 0;
    if (n >= 10) {
      // Lv10: khởi điểm 10 ngày, mỗi lần ôn đúng tiếp theo cộng thêm 2 ngày
      const prev = Number(prevIntervalDays) || 0;
      days = prev >= 10 ? prev + 2 : 10;
    } else if (utils && typeof utils.getDefaultIntervalDays === "function") {
      days = utils.getDefaultIntervalDays(n, step);
    } else if (n === 1) {
      days = step >= 2 ? utils.minutesToDays4(25) : utils.minutesToDays4(20);
    } else if (n === 2) {
      days = step >= 2 ? utils.minutesToDays4(45) : utils.minutesToDays4(30);
    } else if (n === 3) {
      days = step >= 2 ? utils.minutesToDays4(360) : utils.minutesToDays4(60);
    } else if (n === 5) {
      days = step >= 2 ? 1.5 : 1;
    } else if (n === 6) {
      days = step >= 2 ? 3.5 : 3;
    } else if (n === 8) {
      days = step >= 2 ? 5.5 : 5;
    } else if (n === 9) {
      days = step >= 2 ? 9 : 8;
    } else {
      days = 10;
    }

    return utils.round4(utils.clamp(days, 0, MAX_INTERVAL_DAYS));
  }

  function getStepOptions() {
    return STEPS.map((s) => {
      const intervalDays = getNextIntervalDays(s.lv, s.rep, 2.5, 0);
      const label = formatLevelBadge(s.lv, s.rep);
      const meta = LEVEL_META[s.lv] || LEVEL_META[0];
      return {
        value: s.lv + ":" + s.rep,
        lv: s.lv,
        rep: s.rep,
        label,
        name: meta.label,
        color: meta.color,
        intervalDays,
        intervalShort: formatIntervalShort(intervalDays),
        intervalText:
          s.lv === 0
            ? "Chưa học"
            : App.ui
            ? App.ui.formatIntervalDays(intervalDays)
            : formatIntervalShort(intervalDays),
      };
    });
  }

  function makeEmptyEntry() {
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

  function safeEntry(raw) {
    if (!raw || typeof raw !== "object") return makeEmptyEntry();
    const cleaned =
      norm && typeof norm.normalizeCardEntry === "function"
        ? norm.normalizeCardEntry(raw)
        : null;
    return cleaned || makeEmptyEntry();
  }

  function isStudied(entry) {
    if (!entry || typeof entry !== "object") return false;
    if (norm && typeof norm.isStudiedEntry === "function") {
      return norm.isStudiedEntry(norm.normalizeCardEntry(entry));
    }
    return (
      Number(entry.lv) >= 1 ||
      Number(entry.okCount) > 0 ||
      Number(entry.wrongCount) > 0 ||
      Number(entry.lapses) > 0
    );
  }

  function isDue(entry, nowSec) {
    const clean = entry ? norm.normalizeCardEntry(entry) : null;
    if (!clean || clean.lv < 1) return false;
    const now = getNowSec(nowSec);
    return clean.due <= 0 || clean.due <= now;
  }

  function formatDueStatus(entry, nowSec) {
    const clean = entry ? norm.normalizeCardEntry(entry) : null;
    if (!clean || clean.lv < 1) return "Mới";
    const now = getNowSec(nowSec);
    const diffSec = clean.due - now;
    if (diffSec <= 0) return "Đến hạn";
    if (diffSec < 60) return "Còn < 1 phút";
    const mins = Math.round(diffSec / 60);
    if (mins < 60) return "Còn " + mins + " phút";
    const hrs = Math.round((mins / 60) * 10) / 10;
    if (hrs < 24) return "Còn " + hrs + " giờ";
    const days = Math.round((diffSec / 86400) * 10) / 10;
    return "Còn " + days + " ngày";
  }

  function parseCorrectFlag(val) {
    if (typeof val === "boolean") return val;
    if (typeof val === "number") return val > 0;
    const s = String(val === null || val === undefined ? "" : val)
      .trim()
      .toLowerCase();
    if (!s) return false;
    if (["again", "wrong", "fail", "false", "0", "no"].includes(s)) {
      return false;
    }
    if (["ok", "good", "easy", "pass", "true", "correct", "1", "yes"].includes(s)) {
      return true;
    }
    const num = Number(s);
    return Number.isFinite(num) ? num > 0 : false;
  }

  // Cập nhật trạng thái SRS theo đúng 16 nấc (2 nhánh đúng + sai lùi 2 nấc, giữ sàn Lv1 1/2)
  function applyAnswer(rawEntry, isCorrect, options) {
    const opts = options || {};
    const now = getNowSec(opts.nowSec);
    const prev = safeEntry(rawEntry);
    const correct = parseCorrectFlag(isCorrect);

    const curIdx = getStepIndex(prev.lv, prev.rep);
    let nextIdx = curIdx;
    let ease = prev.ease || 2.5;
    let hard = prev.hard;
    let lapses = prev.lapses;
    let okCount = prev.okCount;
    let wrongCount = prev.wrongCount;

    if (correct) {
      okCount += 1;
      ease = utils.round4(utils.clamp(ease + 0.05, 1.3, 4.0));
      hard = false;

      const neverWrong = prev.wrongCount === 0 && prev.lapses === 0;
      if (neverWrong) {
        if (prev.lv === 0) {
          // Chưa từng sai: từ mới Lv0 nhảy thẳng lên Lv2 2/2 (45p)
          nextIdx = getStepIndex(2, 2);
        } else {
          // Chưa từng sai: nhảy thẳng lên bậc chính kế tiếp ở bước 2/2 (tới Lv10 thì rep = 0)
          const lvPos = LEARNED_LEVELS.indexOf(prev.lv);
          if (lvPos >= 0 && lvPos < LEARNED_LEVELS.length - 1) {
            const targetLv = LEARNED_LEVELS[lvPos + 1];
            nextIdx = getStepIndex(targetLv, targetLv === 10 ? 0 : 2);
          } else {
            // Giữ Lv10, cộng thêm 2 ngày mỗi lần đúng
            nextIdx = STEPS.length - 1;
          }
        }
      } else if (curIdx < STEPS.length - 1) {
        // Đã từng sai (>= 1 lần): đi tuần tự từng nấc (1/2 -> 2/2), không nhảy cóc
        nextIdx = curIdx + 1;
      } else {
        // Giữ Lv10, cộng thêm 2 ngày mỗi lần đúng
        nextIdx = STEPS.length - 1;
      }
    } else {
      wrongCount += 1;
      lapses += 1;
      ease = utils.round4(utils.clamp(ease - 0.2, 1.3, 4.0));

      if (prev.lv === 0) {
        nextIdx = 1; // Lv1 1/2
      } else {
        // Lùi 2 nấc trong thang 16 nấc, giữ sàn tối thiểu Lv1 1/2 (idx = 1)
        nextIdx = Math.max(1, curIdx - 2);
      }
      hard = STEPS[nextIdx].lv < 3;
    }

    const nextStep = STEPS[nextIdx] || STEPS[1];
    const lv = nextStep.lv;
    const rep = nextStep.rep;
    if (lv >= 3) hard = false;

    const prevForLv10 = prev.lv === 10 && lv === 10 ? prev.interval || 10 : 0;
    const interval = getNextIntervalDays(lv, rep, ease, prevForLv10);

    const next = {
      lv,
      rep,
      interval: utils.round4(interval),
      due: Math.floor(now + interval * 86400),
      lastRev: now,
      ease,
      hard,
      lapses,
      okCount,
      wrongCount,
    };

    const intervalShort = formatIntervalShort(next.interval);
    const intervalText = App.ui
      ? App.ui.formatIntervalDays(next.interval)
      : intervalShort;

    return {
      entry: next,
      prevEntry: prev,
      prevLv: prev.lv,
      nextLv: next.lv,
      prevRep: prev.rep,
      nextRep: next.rep,
      prevLabel: formatLevelBadge(prev),
      nextLabel: formatLevelBadge(next),
      intervalDays: next.interval,
      intervalShort,
      intervalText,
      dueText: formatDueStatus(next, now),
      isCorrect: correct,
      changed:
        prev.lv !== next.lv ||
        prev.rep !== next.rep ||
        (next.lv === 10 && prev.interval !== next.interval),
    };
  }

  function setManualLevel(rawEntry, targetLv, optionsOrRep) {
    const opts =
      typeof optionsOrRep === "number"
        ? { rep: optionsOrRep }
        : optionsOrRep && typeof optionsOrRep === "object"
        ? optionsOrRep
        : {};
    const now = getNowSec(opts.nowSec);
    const prev = safeEntry(rawEntry);
    const lv = utils.normalizeLevelNumber(targetLv);

    if (lv === 0) {
      return makeEmptyEntry();
    }

    const rep = normalizeSubstepRep(lv, opts.rep);
    const interval = getNextIntervalDays(lv, rep, prev.ease, 0);

    return {
      lv,
      rep,
      interval: utils.round4(interval),
      due: Math.floor(now + interval * 86400),
      lastRev: now,
      ease: prev.ease || 2.5,
      hard: lv === 1,
      lapses: prev.lapses || 0,
      okCount: Math.max(prev.okCount || 0, lv >= 2 ? 1 : 0),
      wrongCount: prev.wrongCount || 0,
    };
  }

  // ===== BỘ TRA CỨU & GỘP KHÓA TIẾN ĐỘ AN TOÀN =====

  function getDefaultAllDecks() {
    if (App.data && typeof App.data.getAllDecks === "function") {
      try {
        const list = App.data.getAllDecks();
        if (Array.isArray(list)) return list;
      } catch (_err) {
        // Bỏ qua lỗi đọc sớm trước khi js03 sẵn sàng
      }
    }
    if (Array.isArray(window.DECKS_INDEX)) return window.DECKS_INDEX;
    if (window.DECKS_INDEX && Array.isArray(window.DECKS_INDEX.decks)) {
      return window.DECKS_INDEX.decks;
    }
    if (Array.isArray(window.DECKS_DATA)) return window.DECKS_DATA;
    return [];
  }

  function getDefaultProgressMap() {
    if (App.storage && typeof App.storage.getState === "function") {
      const st = App.storage.getState();
      return (st && st.progress) || {};
    }
    return {};
  }

  let _lookupCache = {
    sourceRef: null,
    length: -1,
    firstId: "",
    lastId: "",
    index: null,
  };

  function getDeckIdFromMeta(deck) {
    if (!deck) return "";
    if (typeof deck === "string") return deck;
    return deck.id || deck.deckId || deck.path || deck.file || "";
  }

  function buildDeckLookupIndex(allDecks) {
    const list = Array.isArray(allDecks) ? allDecks : getDefaultAllDecks();
    const len = list.length;
    const firstId = len > 0 ? String(getDeckIdFromMeta(list[0])) : "";
    const lastId = len > 0 ? String(getDeckIdFromMeta(list[len - 1])) : "";

    if (
      _lookupCache.index &&
      _lookupCache.sourceRef === list &&
      _lookupCache.length === len &&
      _lookupCache.firstId === firstId &&
      _lookupCache.lastId === lastId
    ) {
      return _lookupCache.index;
    }

    const cleanSet = new Set();
    const lowerCounts = new Map();
    const baseCounts = new Map();

    list.forEach((d) => {
      const c = cleanDeckKey(getDeckIdFromMeta(d));
      if (!c || cleanSet.has(c)) return;
      cleanSet.add(c);

      const lower = c.toLowerCase();
      lowerCounts.set(lower, (lowerCounts.get(lower) || 0) + 1);

      const base = getDeckBasename(c).toLowerCase();
      if (base) {
        baseCounts.set(base, (baseCounts.get(base) || 0) + 1);
      }
    });

    const duplicateBases = new Set();
    baseCounts.forEach((cnt, base) => {
      if (cnt > 1) duplicateBases.add(base);
    });

    const index = {
      cleanSet,
      lowerCounts,
      baseCounts,
      duplicateBases,
    };

    _lookupCache = {
      sourceRef: list,
      length: len,
      firstId,
      lastId,
      index,
    };
    return index;
  }

  // Trả về danh sách mọi raw key trong progressMap thuộc đúng bài deckId (không ghép nhầm bài trùng tên)
  function resolveDeckProgressKeys(deckId, progressMap, allDecks) {
    const map = progressMap || getDefaultProgressMap();
    const targetRaw = String(deckId || "");
    const targetClean = cleanDeckKey(targetRaw);
    if (!targetClean || !map || typeof map !== "object") return [];

    const idx = buildDeckLookupIndex(allDecks);
    const targetLower = targetClean.toLowerCase();
    const targetBaseLower = getDeckBasename(targetClean).toLowerCase();

    const exactCleanMatches = [];
    const safeLowerMatches = [];
    const safeBareBaseMatches = [];

    const allowCaseInsensitive = (idx.lowerCounts.get(targetLower) || 0) <= 1;
    const allowBareBase =
      Boolean(targetBaseLower) &&
      !idx.duplicateBases.has(targetBaseLower) &&
      (idx.baseCounts.get(targetBaseLower) || 0) <= 1;

    Object.keys(map).forEach((rawKey) => {
      const val = map[rawKey];
      if (!val || typeof val !== "object" || Array.isArray(val)) return;

      const keyClean = cleanDeckKey(rawKey);
      if (!keyClean) return;

      if (keyClean === targetClean) {
        exactCleanMatches.push(rawKey);
        return;
      }

      if (allowCaseInsensitive && keyClean.toLowerCase() === targetLower) {
        safeLowerMatches.push(rawKey);
        return;
      }

      if (
        allowBareBase &&
        keyClean.indexOf("/") === -1 &&
        keyClean.toLowerCase() === targetBaseLower
      ) {
        safeBareBaseMatches.push(rawKey);
      }
    });

    const out = [];
    const seen = new Set();
    const pushUnique = (k) => {
      if (seen.has(k)) return;
      seen.add(k);
      out.push(k);
    };

    exactCleanMatches.sort((a, b) =>
      a === targetRaw ? -1 : b === targetRaw ? 1 : 0
    );
    exactCleanMatches.forEach(pushUnique);
    safeLowerMatches.forEach(pushUnique);
    safeBareBaseMatches.forEach(pushUnique);

    return out;
  }

  function getMergedDeckProgressInfo(deckId, progressMap, allDecks) {
    const map = progressMap || getDefaultProgressMap();
    const matchedKeys = resolveDeckProgressKeys(deckId, map, allDecks);
    const cardsMap = {};

    matchedKeys.forEach((rawKey) => {
      const bucketRaw = map[rawKey];
      if (
        !bucketRaw ||
        typeof bucketRaw !== "object" ||
        Array.isArray(bucketRaw)
      ) {
        return;
      }
      const bucket =
        bucketRaw.cards &&
        typeof bucketRaw.cards === "object" &&
        !Array.isArray(bucketRaw.cards)
          ? bucketRaw.cards
          : bucketRaw;

      Object.keys(bucket).forEach((rawCardKey) => {
        const cleanKey = utils.normalizeUnicode(rawCardKey);
        if (!cleanKey) return;
        const entry = norm.normalizeCardEntry(bucket[rawCardKey]);
        if (!entry) return;
        cardsMap[cleanKey] = cardsMap[cleanKey]
          ? norm.mergeCardEntry(cardsMap[cleanKey], entry)
          : entry;
      });
    });

    return {
      cardsMap,
      matchedKeys,
    };
  }

  function getMergedDeckProgress(deckId, progressMap, allDecks) {
    return getMergedDeckProgressInfo(deckId, progressMap, allDecks).cardsMap;
  }

  function getCardKeys(card) {
    const keys = [];
    const seen = new Set();
    const add = (val) => {
      const k = utils.normalizeUnicode(val);
      if (!k || seen.has(k)) return;
      seen.add(k);
      keys.push(k);
    };

    if (typeof card === "string") {
      add(card);
      return keys;
    }
    if (!card) return keys;

    if (Array.isArray(card)) {
      if (card.length > 0) add(card[0]);
      return keys;
    }

    add(card.key);
    if (card.cardKey) add(card.cardKey);
    if (card.card_key) add(card.card_key);
    if (card.id) add(card.id);

    ["aliases", "oldKeys", "altKeys"].forEach((prop) => {
      if (Array.isArray(card[prop])) {
        card[prop].forEach(add);
      }
    });

    if (keys.length === 0 && card.front) {
      add(card.front);
    }
    return keys;
  }

  function resolveCardEntryFromMap(mergedCardsMap, card) {
    if (!mergedCardsMap || typeof mergedCardsMap !== "object") return null;
    const candidateKeys = getCardKeys(card);
    if (candidateKeys.length === 0) return null;

    let best = null;
    candidateKeys.forEach((k) => {
      const found = mergedCardsMap[k];
      if (!found) return;
      best = best
        ? norm.mergeCardEntry(best, found)
        : norm.normalizeCardEntry(found);
    });
    return best;
  }

  function getCardProgress(deckId, card, progressMap, allDecks) {
    const mergedMap = getMergedDeckProgress(deckId, progressMap, allDecks);
    let entry = resolveCardEntryFromMap(mergedMap, card);

    if (
      App.data &&
      typeof App.data.getCardProgress === "function" &&
      !progressMap
    ) {
      try {
        const ext = App.data.getCardProgress(deckId, card);
        if (ext && typeof ext === "object") {
          const cleanExt = norm.normalizeCardEntry(ext);
          if (cleanExt && (!entry || isStudied(cleanExt))) {
            entry = entry ? norm.mergeCardEntry(entry, cleanExt) : cleanExt;
          }
        }
      } catch (_err) {
        // Bỏ qua nếu js03 chưa sẵn sàng
      }
    }

    return entry || makeEmptyEntry();
  }

  // ===== THỐNG KÊ DECK & THƯ MỤC =====

  function createEmptyByLevel() {
    const obj = {};
    LEVELS.forEach((lv) => {
      obj[lv] = 0;
    });
    return obj;
  }

  function createEmptyByStep() {
    const obj = {};
    STEPS.forEach((s) => {
      obj[s.lv + ":" + s.rep] = 0;
    });
    return obj;
  }

  function buildSegments(byLevel, total) {
    const t = Math.max(0, Number(total) || 0);
    const segments = [];
    let sumPct = 0;
    let largestIdx = -1;
    let largestPct = -1;

    LEARNED_LEVELS.forEach((lv) => {
      const count = Math.max(0, Number(byLevel[lv]) || 0);
      const pct = t > 0 ? Math.round((count / t) * 100 * 100) / 100 : 0;
      const meta = LEVEL_META[lv] || LEVEL_META[0];
      const seg = {
        lv,
        count,
        pct,
        label: meta.label,
        shortLabel: meta.shortLabel,
        color: meta.color,
      };
      if (pct > largestPct) {
        largestPct = pct;
        largestIdx = segments.length;
      }
      sumPct += pct;
      segments.push(seg);
    });

    if (sumPct > 100 && largestIdx >= 0) {
      segments[largestIdx].pct = Math.max(
        0,
        Math.round((segments[largestIdx].pct - (sumPct - 100)) * 100) / 100
      );
    }

    return segments;
  }

  function extractMetaTotal(deckMeta) {
    if (!deckMeta || typeof deckMeta !== "object") return 0;
    const raw =
      deckMeta.cardCount !== undefined
        ? deckMeta.cardCount
        : deckMeta.total !== undefined
        ? deckMeta.total
        : deckMeta.count !== undefined
        ? deckMeta.count
        : deckMeta.cardsCount !== undefined
        ? deckMeta.cardsCount
        : 0;
    const n = Math.floor(Number(raw) || 0);
    return n > 0 ? n : 0;
  }

  function resolveLoadedCards(deckMeta, deckId, opts) {
    if (deckMeta && Array.isArray(deckMeta.cards) && deckMeta.cards.length > 0) {
      return deckMeta.cards;
    }
    if (opts && Array.isArray(opts.cards) && opts.cards.length > 0) {
      return opts.cards;
    }
    const cleaned = cleanDeckKey(deckId);
    if (
      opts &&
      opts.loadedCardsMap &&
      typeof opts.loadedCardsMap === "object"
    ) {
      const m = opts.loadedCardsMap;
      if (Array.isArray(m[deckId]) && m[deckId].length > 0) return m[deckId];
      if (cleaned && Array.isArray(m[cleaned]) && m[cleaned].length > 0) {
        return m[cleaned];
      }
    }
    if (App.data) {
      if (typeof App.data.getCachedDeckCards === "function") {
        const cached = App.data.getCachedDeckCards(deckId);
        if (Array.isArray(cached) && cached.length > 0) return cached;
      }
      if (typeof App.data.getLoadedCards === "function") {
        const loaded = App.data.getLoadedCards(deckId);
        if (Array.isArray(loaded) && loaded.length > 0) return loaded;
      }
    }
    return null;
  }

  function finalizeStatsObject(
    deckId,
    metaTotal,
    byLevel,
    byStep,
    counters,
    extra
  ) {
    let tracked = 0;
    LEARNED_LEVELS.forEach((lv) => {
      tracked += Math.max(0, Math.floor(Number(byLevel[lv]) || 0));
    });

    const total = Math.max(metaTotal, tracked);
    const newCount = Math.max(0, total - tracked);
    byLevel[0] = newCount;
    byStep["0:0"] = newCount;

    const mastered = Math.max(0, byLevel[10] || 0);
    const expertPlus = Math.max(0, (byLevel[9] || 0) + (byLevel[10] || 0));
    const due = Math.max(0, counters.due || 0);
    const progressPct =
      total > 0
        ? utils.clamp(Math.round((tracked / total) * 1000) / 10, 0, 100)
        : 0;
    const masteredPct =
      total > 0
        ? utils.clamp(Math.round((mastered / total) * 1000) / 10, 0, 100)
        : 0;
    const duePct =
      total > 0
        ? utils.clamp(Math.round((due / total) * 1000) / 10, 0, 100)
        : 0;

    return {
      deckId,
      total,
      metaTotal,
      tracked,
      learned: tracked,
      learnedCount: tracked,
      newCount,
      due,
      dueCount: due,
      overdue: Math.max(0, counters.overdue || 0),
      mastered,
      expertPlus,
      hard: Math.max(0, counters.hard || 0),
      lapses: Math.max(0, counters.lapses || 0),
      okCount: Math.max(0, counters.okCount || 0),
      wrongCount: Math.max(0, counters.wrongCount || 0),
      byLevel,
      byStep,
      levelCounts: Object.assign({}, byLevel),
      pct: progressPct,
      progressPct,
      masteredPct,
      duePct,
      segments: buildSegments(byLevel, total),
      isLoaded: Boolean(extra && extra.isLoaded),
      overflowCount: Math.max(0, tracked - metaTotal),
      matchedKeys: (extra && extra.matchedKeys) || [],
    };
  }

  function makeEmptyStats(total, deckId) {
    const t = Math.max(0, Math.floor(Number(total) || 0));
    return finalizeStatsObject(
      deckId || "",
      t,
      createEmptyByLevel(),
      createEmptyByStep(),
      { due: 0, overdue: 0, hard: 0, lapses: 0, okCount: 0, wrongCount: 0 },
      { isLoaded: false, matchedKeys: [] }
    );
  }

  // Hỗ trợ cả chữ ký (deckMeta, progressByDeck, nowSec) lẫn (deckMeta, progressByDeck, options)
  function computeDeckStatsFromMeta(deckMeta, progressByDeck, thirdArg) {
    if (!deckMeta) return makeEmptyStats(0, "");
    const opts =
      typeof thirdArg === "number"
        ? { nowSec: thirdArg }
        : thirdArg && typeof thirdArg === "object"
        ? thirdArg
        : {};

    const now = getNowSec(opts.nowSec);
    const deckId = getDeckIdFromMeta(deckMeta);
    const map = progressByDeck || getDefaultProgressMap();
    const allDecks = opts.allDecks || getDefaultAllDecks();

    const { cardsMap, matchedKeys } = getMergedDeckProgressInfo(
      deckId,
      map,
      allDecks
    );
    const loadedCards = resolveLoadedCards(deckMeta, deckId, opts);

    const byLevel = createEmptyByLevel();
    const byStep = createEmptyByStep();
    const counters = {
      due: 0,
      overdue: 0,
      hard: 0,
      lapses: 0,
      okCount: 0,
      wrongCount: 0,
    };

    const countEntry = (entry) => {
      if (!entry || entry.lv < 1) return;
      const lv = LEVELS.includes(entry.lv) ? entry.lv : 1;
      const rep = normalizeSubstepRep(lv, entry.rep);
      byLevel[lv] = (byLevel[lv] || 0) + 1;
      const sKey = lv + ":" + rep;
      byStep[sKey] = (byStep[sKey] || 0) + 1;
      if (entry.due <= 0 || entry.due <= now) counters.due += 1;
      if (entry.due > 0 && entry.due < now - 3600) counters.overdue += 1;
      if (entry.hard) counters.hard += 1;
      counters.lapses += entry.lapses || 0;
      counters.okCount += entry.okCount || 0;
      counters.wrongCount += entry.wrongCount || 0;
    };

    if (loadedCards && loadedCards.length > 0) {
      const seenCardKeys = new Set();
      let uniqueCount = 0;
      const canCallDataProgress =
        !progressByDeck &&
        App.data &&
        typeof App.data.getCardProgress === "function";

      loadedCards.forEach((card, idx) => {
        const candidateKeys = getCardKeys(card);
        const primaryKey = candidateKeys[0] || "__idx_" + idx;
        if (seenCardKeys.has(primaryKey)) return;
        seenCardKeys.add(primaryKey);
        uniqueCount += 1;

        let entry = resolveCardEntryFromMap(cardsMap, card);
        if (canCallDataProgress) {
          try {
            const ext = App.data.getCardProgress(deckId, card);
            if (ext && typeof ext === "object") {
              const cleanExt = norm.normalizeCardEntry(ext);
              if (cleanExt && (!entry || isStudied(cleanExt))) {
                entry = entry ? norm.mergeCardEntry(entry, cleanExt) : cleanExt;
              }
            }
          } catch (_err) {
            // Bỏ qua lỗi đọc ngoài
          }
        }
        if (entry && entry.lv >= 1) {
          countEntry(entry);
        }
      });

      return finalizeStatsObject(deckId, uniqueCount, byLevel, byStep, counters, {
        isLoaded: true,
        matchedKeys,
      });
    }

    // Nhánh chưa nạp JSON (ngay sau reload): quét trên bản progress đã gộp khóa an toàn
    Object.keys(cardsMap).forEach((cardKey) => {
      const entry = cardsMap[cardKey];
      if (entry && entry.lv >= 1) {
        countEntry(entry);
      }
    });

    const metaTotal = extractMetaTotal(deckMeta);
    return finalizeStatsObject(deckId, metaTotal, byLevel, byStep, counters, {
      isLoaded: false,
      matchedKeys,
    });
  }

  function computeFolderStats(deckMetaList, progressByDeck, thirdArg) {
    const list = Array.isArray(deckMetaList) ? deckMetaList : [];
    const opts =
      typeof thirdArg === "number"
        ? { nowSec: thirdArg }
        : thirdArg && typeof thirdArg === "object"
        ? thirdArg
        : {};
    const map = progressByDeck || getDefaultProgressMap();
    const allDecks = opts.allDecks || getDefaultAllDecks();
    const mergedOpts = Object.assign({}, opts, { allDecks });

    const byLevel = createEmptyByLevel();
    const byStep = createEmptyByStep();
    const counters = {
      due: 0,
      overdue: 0,
      hard: 0,
      lapses: 0,
      okCount: 0,
      wrongCount: 0,
    };

    const seenDeckKeys = new Set();
    let total = 0;
    let metaTotal = 0;
    let deckCount = 0;
    let loadedDeckCount = 0;
    let overflowCount = 0;

    list.forEach((deckMeta) => {
      const id = getDeckIdFromMeta(deckMeta);
      const ck = cleanDeckKey(id);
      if (!ck || seenDeckKeys.has(ck)) return;
      seenDeckKeys.add(ck);
      deckCount += 1;

      const s = computeDeckStatsFromMeta(deckMeta, map, mergedOpts);
      total += s.total;
      metaTotal += s.metaTotal;
      overflowCount += s.overflowCount;
      if (s.isLoaded) loadedDeckCount += 1;

      LEARNED_LEVELS.forEach((lv) => {
        byLevel[lv] += s.byLevel[lv] || 0;
      });
      if (s.byStep) {
        Object.keys(s.byStep).forEach((sKey) => {
          if (sKey === "0:0") return;
          byStep[sKey] = (byStep[sKey] || 0) + (s.byStep[sKey] || 0);
        });
      }
      counters.due += s.due;
      counters.overdue += s.overdue;
      counters.hard += s.hard;
      counters.lapses += s.lapses;
      counters.okCount += s.okCount;
      counters.wrongCount += s.wrongCount;
    });

    const out = finalizeStatsObject(
      "__folder__",
      Math.max(total, metaTotal),
      byLevel,
      byStep,
      counters,
      {
        isLoaded: deckCount > 0 && loadedDeckCount === deckCount,
        matchedKeys: [],
      }
    );
    out.metaTotal = metaTotal;
    out.overflowCount = overflowCount;
    out.deckCount = deckCount;
    out.loadedDeckCount = loadedDeckCount;
    return out;
  }

  function sortDecks(deckItems, sortMode) {
    const mode = sortMode || "due_first";
    const arr = Array.isArray(deckItems) ? deckItems.slice() : [];

    arr.sort((a, b) => {
      const sa = a.stats || makeEmptyStats(0);
      const sb = b.stats || makeEmptyStats(0);
      const na =
        (a.deck && (a.deck.name || a.deck.title)) || a.name || a.id || "";
      const nb =
        (b.deck && (b.deck.name || b.deck.title)) || b.name || b.id || "";

      if (mode === "name_asc") {
        return utils.naturalCompare(na, nb);
      }
      if (mode === "progress_asc") {
        if (sa.progressPct !== sb.progressPct) return sa.progressPct - sb.progressPct;
        if (sb.due !== sa.due) return sb.due - sa.due;
        return utils.naturalCompare(na, nb);
      }
      if (mode === "new_first") {
        if (sb.newCount !== sa.newCount) return sb.newCount - sa.newCount;
        return utils.naturalCompare(na, nb);
      }
      // due_first
      if (sb.due !== sa.due) return sb.due - sa.due;
      if ((sb.newCount > 0) !== (sa.newCount > 0)) {
        return sb.newCount > 0 ? 1 : -1;
      }
      return utils.naturalCompare(na, nb);
    });

    return arr;
  }

  function shuffleArray(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function pickSessionCards(items, options) {
    const opts = options || {};
    const now = getNowSec(opts.nowSec);
    const list = Array.isArray(items) ? items.slice() : [];
    const sizeRaw = String(opts.sessionSize || "all").toLowerCase();
    const limit =
      sizeRaw === "all"
        ? list.length
        : Math.max(1, parseInt(sizeRaw, 10) || 20);

    const dueItems = [];
    const newItems = [];
    const restItems = [];

    list.forEach((it) => {
      const entry = it && it.progress ? it.progress : makeEmptyEntry();
      if (entry.lv >= 1 && (entry.due <= 0 || entry.due <= now)) {
        dueItems.push(it);
      } else if (entry.lv < 1) {
        newItems.push(it);
      } else {
        restItems.push(it);
      }
    });

    dueItems.sort((a, b) => {
      const pa = a.progress || makeEmptyEntry();
      const pb = b.progress || makeEmptyEntry();
      if (pa.due !== pb.due) return pa.due - pb.due;
      return pa.lv - pb.lv;
    });

    restItems.sort((a, b) => {
      const pa = a.progress || makeEmptyEntry();
      const pb = b.progress || makeEmptyEntry();
      return pa.due - pb.due;
    });

    const newOrdered = opts.shuffleNew ? shuffleArray(newItems) : newItems;
    const pool = dueItems.concat(newOrdered, restItems);
    return pool.slice(0, limit);
  }

  App.srs = {
    LEVELS,
    LEARNED_LEVELS,
    SUBSTEP_LEVELS,
    STEPS,
    LEVEL_META,
    cleanDeckKey,
    isSubstepLevel,
    normalizeSubstepRep,
    getStepIndex,
    getStepOptions,
    getLevelMeta,
    formatLevelBadge,
    getLevelLabel: formatLevelBadge,
    formatIntervalShort,
    makeEmptyEntry,
    emptyEntry: makeEmptyEntry,
    safeEntry,
    isStudied,
    isDue,
    isCardDue: isDue,
    formatDueStatus,
    getNextIntervalDays,
    applyAnswer,
    reviewCard: applyAnswer,
    setManualLevel,
    buildDeckLookupIndex,
    resolveDeckProgressKeys,
    getMergedDeckProgressInfo,
    getMergedDeckProgress,
    getCardKeys,
    resolveCardEntryFromMap,
    getCardProgress,
    makeEmptyStats,
    computeDeckStatsFromMeta,
    computeFolderStats,
    sortDecks,
    pickSessionCards,
  };
})();
