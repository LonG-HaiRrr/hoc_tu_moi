/*
 * js02_srs.js
 * - Thang 9 bac (bo qua Lv4 va Lv7), luu Unix giay & interval 4 chu so thap phan
 * - Lv0: chua hoc (KHONG BAO GIO den han)
 * - Lv1: 20 phut (0.0139 ngay), sai giu Lv1 (Kho) — KHONG tut ve Lv0
 * - Lv2: 30 phut (0.0208 ngay), nhanh thuong / Kho 1/2 -> 2/2, sai tut Lv1 (Kho)
 * - Lv3: 30 phut (0.0208 ngay), hoan tat buoc 2/2 len Lv5, sai tut Lv2
 * - Lv5: 1 - 1.5 ngay, Lv6: 3 - 3.5 ngay, Lv8: 5 - 5.5 ngay, Lv9: 8 - 8.5 ngay
 * - Lv10: bat dau 10 ngay, moi lan dung +2 ngay (toi da 365 ngay)
 * - Dung truong `rep` de giu buoc 1/2 <-> 2/2 ma khong bi Code.gs xoa mat
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});
  const utils = App.utils;
  const normalize = App.normalize;

  const DAY_SEC = 86400;
  const MIN_20_DAYS = utils.minutesToDays4(20); // 0.0139 ngay
  const MIN_30_DAYS = utils.minutesToDays4(30); // 0.0208 ngay

  const LEVELS = [0, 1, 2, 3, 5, 6, 8, 9, 10];
  const LEARNED_LEVELS = [1, 2, 3, 5, 6, 8, 9, 10];

  const LEVEL_INFO = {
    0: {
      lv: 0,
      label: "Lv0",
      name: "Chưa học",
      passRule: "Chưa học bao giờ — trả lời lần đầu vào Lv1 (20 phút)",
      failRule: "Vào Lv1 (Khó, 20 phút)",
      bucket: "new",
    },
    1: {
      lv: 1,
      label: "Lv1",
      name: "Mới học",
      passRule: "Hẹn 20 phút → lên Lv2 (hoặc Lv2 Khó 1/2)",
      failRule: "Giữ ở Lv1 (Khó, 20 phút) — không tụt về Lv0",
      bucket: "learning",
    },
    2: {
      lv: 2,
      label: "Lv2",
      name: "Đang nhớ",
      passRule: "Hẹn 30 phút (nhánh thường / Khó 1/2→2/2)",
      failRule: "Tụt về Lv1 (Khó)",
      bucket: "learning",
    },
    3: {
      lv: 3,
      label: "Lv3",
      name: "Chốt nhớ",
      passRule: "Hẹn 30 phút, hoàn tất bước 2/2 lên Lv5",
      failRule: "Tụt về Lv2",
      bucket: "learning",
    },
    5: {
      lv: 5,
      label: "Lv5",
      name: "Thuộc",
      passRule: "1 – 1.5 ngày",
      failRule: "Tụt về Lv3",
      bucket: "known",
    },
    6: {
      lv: 6,
      label: "Lv6",
      name: "Thuộc vững",
      passRule: "3 – 3.5 ngày",
      failRule: "Tụt về Lv5",
      bucket: "known",
    },
    8: {
      lv: 8,
      label: "Lv8",
      name: "Thuộc sâu",
      passRule: "5 – 5.5 ngày",
      failRule: "Tụt 1 bậc → Lv6",
      bucket: "mastered",
    },
    9: {
      lv: 9,
      label: "Lv9",
      name: "Rất vững",
      passRule: "8 – 8.5 ngày",
      failRule: "Tụt 1 bậc → Lv8",
      bucket: "mastered",
    },
    10: {
      lv: 10,
      label: "Lv10",
      name: "Thành thạo",
      passRule: "Bắt đầu 10 ngày, mỗi lần đúng +2 ngày (tối đa 365 ngày)",
      failRule: "Tụt 1 bậc → Lv9",
      bucket: "mastered",
    },
  };

  function emptyEntry() {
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
    return normalize.normalizeCardEntry(raw) || emptyEntry();
  }

  function isLearned(raw) {
    const e = safeEntry(raw);
    return e.lv >= 1;
  }

  // Khoa cung: Lv0 KHONG BAO GIO duoc tinh la den han on
  function isCardDue(raw, nowInput) {
    const e = safeEntry(raw);
    if (e.lv <= 0 || e.due <= 0) return false;
    const nowSec = nowInput !== undefined ? utils.toUnixSec(nowInput) : utils.nowSec();
    return e.due <= nowSec;
  }

  function getBucket(raw) {
    const e = safeEntry(raw);
    if (e.lv <= 0) return "new";
    if (e.lv <= 3) return "learning";
    if (e.lv <= 6) return "known";
    return "mastered";
  }

  function getLevelLabel(raw) {
    const e = safeEntry(raw);
    if (e.lv === 0) return "Lv0";
    if (e.lv === 1 && e.hard) return "Lv1 (Khó)";
    if (e.lv === 2 && e.hard) return e.rep >= 2 ? "Lv2 (Khó 2/2)" : "Lv2 (Khó 1/2)";
    if (e.lv === 3) return "Lv3 (2/2)";
    return "Lv" + e.lv;
  }

  function getNextLevel(lv) {
    const n = utils.normalizeLevelNumber(lv);
    const idx = LEVELS.indexOf(n);
    if (idx < 0) return 1;
    if (idx >= LEVELS.length - 1) return 10;
    return LEVELS[idx + 1];
  }

  function getPrevLevel(lv, keepLearnedFloor) {
    const n = utils.normalizeLevelNumber(lv);
    const minLv = keepLearnedFloor ? 1 : 0;
    if (n <= minLv) return minLv;
    const idx = LEVELS.indexOf(n);
    if (idx <= 0) return minLv;
    return Math.max(minLv, LEVELS[idx - 1]);
  }

  function getBaseIntervalDays(lv, isClean) {
    const n = utils.normalizeLevelNumber(lv);
    if (n <= 0) return 0;
    if (n === 1) return MIN_20_DAYS;
    if (n === 2 || n === 3) return MIN_30_DAYS;
    if (n === 5) return isClean ? 1.5 : 1;
    if (n === 6) return isClean ? 3.5 : 3;
    if (n === 8) return isClean ? 5.5 : 5;
    if (n === 9) return isClean ? 8.5 : 8;
    return 10;
  }

  function applyAnswer(raw, isCorrect, nowInput) {
    const nowSec = nowInput !== undefined ? utils.toUnixSec(nowInput) : utils.nowSec();
    const prev = safeEntry(raw);

    let lv = prev.lv;
    let rep = prev.rep;
    let interval = prev.interval;
    let hard = prev.hard;
    let lapses = prev.lapses;
    let okCount = prev.okCount;
    let wrongCount = prev.wrongCount;
    let ease = prev.ease || 2.5;

    if (isCorrect) {
      okCount += 1;
      const cleanPromotion = !prev.hard && prev.rep >= 2;
      const normalRangeHigh = !prev.hard && prev.rep >= 1;

      if (lv === 0) {
        lv = 1;
        rep = 1;
        hard = false;
        interval = MIN_20_DAYS;
      } else if (lv === 1) {
        lv = 2;
        if (prev.hard) {
          rep = 1; // Kho 1/2
          hard = true;
        } else {
          rep = 1; // Nhanh thuong
          hard = false;
        }
        interval = MIN_30_DAYS;
      } else if (lv === 2) {
        if (prev.hard && prev.rep < 2) {
          // Kho 1/2 -> Kho 2/2 (30 phut)
          lv = 2;
          rep = 2;
          hard = true;
          interval = MIN_30_DAYS;
        } else {
          // Hoan tat buoc 2/2 -> Lv3 (chuan bi len Lv5)
          lv = 3;
          rep = prev.hard ? 1 : 2;
          hard = false;
          interval = MIN_30_DAYS;
        }
      } else if (lv === 3) {
        lv = 5;
        rep = 1;
        hard = false;
        interval = getBaseIntervalDays(5, cleanPromotion);
      } else if (lv === 5) {
        lv = 6;
        rep = 1;
        hard = false;
        interval = getBaseIntervalDays(6, normalRangeHigh);
      } else if (lv === 6) {
        lv = 8;
        rep = 1;
        hard = false;
        interval = getBaseIntervalDays(8, normalRangeHigh);
      } else if (lv === 8) {
        lv = 9;
        rep = 1;
        hard = false;
        interval = getBaseIntervalDays(9, normalRangeHigh);
      } else if (lv === 9) {
        lv = 10;
        rep = 1;
        hard = false;
        interval = 10;
      } else {
        lv = 10;
        rep = Math.max(1, prev.rep + 1);
        hard = false;
        const baseDays = Math.max(10, Math.round(prev.interval || 10));
        interval = Math.min(App.CFG.MAX_INTERVAL_DAYS, baseDays + 2);
      }
      ease = utils.round4(utils.clamp(ease + 0.05, 1.3, 4.0));
    } else {
      wrongCount += 1;
      lapses += 1;
      ease = utils.round4(utils.clamp(ease - 0.2, 1.3, 4.0));

      if (lv <= 1) {
        // KHONG BAO GIO tut ve Lv0
        lv = 1;
        rep = 0;
        hard = true;
        interval = MIN_20_DAYS;
      } else if (lv === 2) {
        lv = 1;
        rep = 0;
        hard = true;
        interval = MIN_20_DAYS;
      } else if (lv === 3) {
        lv = 2;
        rep = 0;
        hard = false;
        interval = MIN_30_DAYS;
      } else if (lv === 5) {
        lv = 3;
        rep = 0;
        hard = false;
        interval = MIN_30_DAYS;
      } else if (lv === 6) {
        lv = 5;
        rep = 0;
        hard = false;
        interval = 1;
      } else if (lv === 8) {
        lv = 6;
        rep = 0;
        hard = false;
        interval = 3;
      } else if (lv === 9) {
        lv = 8;
        rep = 0;
        hard = false;
        interval = 5;
      } else {
        lv = 9;
        rep = 0;
        hard = false;
        interval = 8;
      }
    }

    interval = utils.round4(
      utils.clamp(interval, MIN_20_DAYS, App.CFG.MAX_INTERVAL_DAYS)
    );
    const due = Math.floor(nowSec + interval * DAY_SEC);

    return {
      lv,
      rep,
      interval,
      due,
      lastRev: nowSec,
      ease,
      hard,
      lapses,
      okCount,
      wrongCount,
    };
  }

  // Nut +/- o man Tien do: da hoc roi san toi thieu luon la Lv1
  function adjustCardLevel(raw, delta, nowInput) {
    const nowSec = nowInput !== undefined ? utils.toUnixSec(nowInput) : utils.nowSec();
    const prev = safeEntry(raw);
    const step = delta >= 0 ? 1 : -1;

    if (step > 0) {
      let nextLv = getNextLevel(prev.lv);
      let interval;
      if (prev.lv === 10) {
        nextLv = 10;
        interval = Math.min(
          App.CFG.MAX_INTERVAL_DAYS,
          Math.max(10, Math.round(prev.interval || 10)) + 2
        );
      } else {
        interval = getBaseIntervalDays(nextLv, false);
      }
      interval = utils.round4(interval);
      return {
        lv: nextLv,
        rep: 1,
        interval,
        due: Math.floor(nowSec + interval * DAY_SEC),
        lastRev: nowSec,
        ease: prev.ease || 2.5,
        hard: false,
        lapses: prev.lapses,
        okCount: Math.max(1, prev.okCount),
        wrongCount: prev.wrongCount,
      };
    }

    if (prev.lv <= 0) {
      return emptyEntry();
    }

    const downLv = getPrevLevel(prev.lv, true);
    const interval = utils.round4(getBaseIntervalDays(downLv, false));
    return {
      lv: downLv,
      rep: 0,
      interval,
      due: Math.floor(nowSec + interval * DAY_SEC),
      lastRev: nowSec,
      ease: prev.ease || 2.5,
      hard: downLv === 1,
      lapses: prev.lapses,
      okCount: prev.okCount,
      wrongCount: prev.wrongCount,
    };
  }

  function formatIntervalShort(days) {
    const d = Number(days) || 0;
    if (d <= 0) return "Chưa học";
    const mins = Math.round(d * 1440);
    if (mins < 60) return mins + " phút";
    if (mins < 1440) {
      const h = Math.round((mins / 60) * 10) / 10;
      return h + " giờ";
    }
    const r = Math.round(d * 10) / 10;
    return r + " ngày";
  }

  function formatDueText(raw, nowInput) {
    const e = safeEntry(raw);
    if (e.lv <= 0) return "Chưa học";
    const nowSec = nowInput !== undefined ? utils.toUnixSec(nowInput) : utils.nowSec();
    if (e.due <= nowSec) return "Đến hạn ôn";

    const diffSec = e.due - nowSec;
    const mins = Math.max(1, Math.ceil(diffSec / 60));
    if (mins < 60) return "Còn " + mins + " phút";
    const hrs = Math.round((mins / 60) * 10) / 10;
    if (hrs < 24) return "Còn " + hrs + " giờ";
    const days = Math.round((diffSec / DAY_SEC) * 10) / 10;
    return "Còn " + days + " ngày";
  }

  function emptyByLevel() {
    const m = {};
    LEVELS.forEach((lv) => {
      m[lv] = 0;
    });
    return m;
  }

  function getProgressBarSegments(stats) {
    const total = Math.max(1, Number(stats && stats.total) || 0);
    const by = (stats && stats.byLevel) || emptyByLevel();
    const pct = (n) => Math.max(0, Math.min(100, (n / total) * 100));
    return {
      mastered: pct((by[8] || 0) + (by[9] || 0) + (by[10] || 0)),
      known: pct((by[5] || 0) + (by[6] || 0)),
      mid: pct((by[2] || 0) + (by[3] || 0)),
      lv1: pct(by[1] || 0),
    };
  }

  function computeDeckStatsFromMeta(deck, progressByDeck, nowInput) {
    const nowSec = nowInput !== undefined ? utils.toUnixSec(nowInput) : utils.nowSec();
    const deckId = deck && deck.id ? deck.id : "";
    const deckProg =
      progressByDeck && progressByDeck[deckId] && typeof progressByDeck[deckId] === "object"
        ? progressByDeck[deckId]
        : {};
    const cards = Array.isArray(deck && deck.cards) ? deck.cards : null;
    const total =
      cards && cards.length > 0
        ? cards.length
        : Math.max(0, Number(deck && (deck.count !== undefined ? deck.count : deck.cardCount)) || 0);

    let due = 0;
    let newCount = 0;
    let learningCount = 0;
    let knownCount = 0;
    let masteredCount = 0;
    const byLevel = emptyByLevel();

    if (cards && cards.length > 0) {
      cards.forEach((card) => {
        const rec =
          App.data && typeof App.data.getCardProgress === "function"
            ? App.data.getCardProgress(deckId, card)
            : safeEntry(deckProg[card.key]);
        byLevel[rec.lv] = (byLevel[rec.lv] || 0) + 1;

        if (rec.lv <= 0) {
          newCount += 1;
        } else {
          if (rec.lv <= 3) learningCount += 1;
          else if (rec.lv <= 6) knownCount += 1;
          else masteredCount += 1;
          if (isCardDue(rec, nowSec)) due += 1;
        }
      });
    } else {
      let tracked = 0;
      Object.keys(deckProg).forEach((cardKey) => {
        const rec = safeEntry(deckProg[cardKey]);
        if (rec.lv <= 0) return;
        tracked += 1;
        byLevel[rec.lv] = (byLevel[rec.lv] || 0) + 1;
        if (rec.lv <= 3) learningCount += 1;
        else if (rec.lv <= 6) knownCount += 1;
        else masteredCount += 1;
        if (isCardDue(rec, nowSec)) due += 1;
      });
      newCount = Math.max(0, total - tracked);
      byLevel[0] = newCount;
    }

    const studied = learningCount + knownCount + masteredCount;
    const masteredPct = total > 0 ? Math.round((masteredCount / total) * 100) : 0;

    const stats = {
      total,
      studied,
      due,
      newCount,
      learningCount,
      knownCount,
      masteredCount,
      masteredPct,
      byLevel,
    };
    stats.segPcts = getProgressBarSegments(stats);
    return stats;
  }

  function buildProgressIndexByDeck(allDecks, progressByDeck, nowInput) {
    const nowSec = nowInput !== undefined ? utils.toUnixSec(nowInput) : utils.nowSec();
    const index = {};
    (allDecks || []).forEach((deck) => {
      if (!deck || !deck.id) return;
      index[deck.id] = computeDeckStatsFromMeta(deck, progressByDeck, nowSec);
    });
    return index;
  }

  function aggregateStats(statsList) {
    let total = 0;
    let studied = 0;
    let due = 0;
    let newCount = 0;
    let learningCount = 0;
    let knownCount = 0;
    let masteredCount = 0;
    const byLevel = emptyByLevel();

    (statsList || []).forEach((s) => {
      if (!s) return;
      total += s.total || 0;
      studied += s.studied || 0;
      due += s.due || 0;
      newCount += s.newCount || 0;
      learningCount += s.learningCount || 0;
      knownCount += s.knownCount || 0;
      masteredCount += s.masteredCount || 0;
      LEVELS.forEach((lv) => {
        byLevel[lv] += (s.byLevel && s.byLevel[lv]) || 0;
      });
    });

    const out = {
      total,
      studied,
      due,
      newCount,
      learningCount,
      knownCount,
      masteredCount,
      masteredPct: total > 0 ? Math.round((masteredCount / total) * 100) : 0,
      byLevel,
    };
    out.segPcts = getProgressBarSegments(out);
    return out;
  }

  function computeFolderStats(decks, progressByDeck, nowInput) {
    const nowSec = nowInput !== undefined ? utils.toUnixSec(nowInput) : utils.nowSec();
    const list = (decks || []).map((d) =>
      computeDeckStatsFromMeta(d, progressByDeck, nowSec)
    );
    const agg = aggregateStats(list);
    agg.deckCount = (decks || []).length;
    return agg;
  }

  function computeGlobalStats(decks, progressByDeck, nowInput) {
    return computeFolderStats(decks, progressByDeck, nowInput);
  }

  App.srs = {
    DAY_SEC,
    MIN_20_DAYS,
    MIN_30_DAYS,
    LEVELS,
    LEARNED_LEVELS,
    LEVEL_INFO,
    emptyEntry,
    safeEntry,
    isLearned,
    isCardDue,
    getBucket,
    getLevelLabel,
    getNextLevel,
    getPrevLevel,
    getBaseIntervalDays,
    applyAnswer,
    adjustCardLevel,
    formatIntervalShort,
    formatDueText,
    getProgressBarSegments,
    buildProgressIndexByDeck,
    computeDeckStatsFromMeta,
    computeFolderStats,
    computeGlobalStats,
    aggregateStats,
    mergeCardEntry: normalize.mergeCardEntry,
  };
})();
