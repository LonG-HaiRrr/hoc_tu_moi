/*
 * js06_quiz.js
 * - Đồng bộ chữ ký với js02_srs.js, js03_data_sync.js, js05_lobby_progress.js
 * - startFolder hỗ trợ cả (folderPath, { mode, onlyDue }) lẫn (folderPath, decks[], { onlyDue })
 * - Xuất thêm alias startFolderDue, startFiltered, startCards, startCustom cho js05
 * - Truyền { nowSec, allDecks, loadedCardsMap } vào computeDeckStatsFromMeta để đếm hạn ôn nhất quán
 * - Trộn chéo so sánh cleanDeckKey tránh lấy nhầm thẻ cùng bài
 * - Hiện đúng nấc phụ SRS (vd: Lv1 1/2 -> Lv1 2/2) qua formatLevelBadge / getLevelLabel
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});
  const utils = App.utils;
  const ui = App.ui;
  const srs = App.srs;

  const OPTION_KEYS = ["A", "B", "C", "D"];
  const HOLD_ZOOM_MS = 260;
  const HOLD_NOTE_MS = 360;

  const state = {
    initialized: false,
    active: false,
    modeTitle: "",
    origin: null,
    queue: [],
    index: 0,
    answered: false,
    lastResult: null,
    currentOptions: [],
    stats: { correct: 0, wrong: 0, wrongItems: [] },
    poolCards: [],
    autoNextTimer: null,
    autoPlayTimer: null,
    holdTimer: null,
    holdStart: null,
    zoomActive: false,
    optHoldTimer: null,
    optHoldBtn: null,
    optHoldStart: null,
    optHoldTriggered: false,
    suppressOptClickUntil: 0,
    loading: false,
  };

  /* ==================== ADAPTER TƯƠNG THÍCH js02 / js03 / js05 ==================== */

  function cleanDeckKey(raw) {
    if (App.data && typeof App.data.cleanDeckKey === "function") {
      return App.data.cleanDeckKey(raw);
    }
    if (utils && typeof utils.cleanDeckKey === "function") {
      return utils.cleanDeckKey(raw);
    }
    return String(raw || "")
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

  function isDueCard(p, nowSec) {
    if (!p) return false;
    if (srs && typeof srs.isDue === "function") {
      return Boolean(srs.isDue(p, nowSec));
    }
    if (srs && typeof srs.isCardDue === "function") {
      return Boolean(srs.isCardDue(p, nowSec));
    }
    return Number(p.lv) >= 1 && Number(p.due) > 0 && Number(p.due) <= nowSec;
  }

  function formatLevelText(p) {
    const safe = p || { lv: 0, rep: 0 };
    if (srs && typeof srs.formatLevelBadge === "function") {
      return srs.formatLevelBadge(safe);
    }
    if (srs && typeof srs.getLevelLabel === "function") {
      return srs.getLevelLabel(safe);
    }
    return "Lv" + (Number(safe.lv) || 0);
  }

  function formatIntervalText(days) {
    if (srs && typeof srs.formatIntervalShort === "function") {
      return srs.formatIntervalShort(days);
    }
    const d = Number(days) || 0;
    if (d <= 0) return "ngay";
    if (d < 1) return Math.max(1, Math.round(d * 24)) + "g";
    return d + " ngày";
  }

  function getStatsOptions(nowSec) {
    const allDecks = App.data.getAllDecks();
    const loadedCardsMap =
      App.lobby && typeof App.lobby.getLoadedCardsMap === "function"
        ? App.lobby.getLoadedCardsMap()
        : undefined;
    return { nowSec, allDecks, loadedCardsMap };
  }

  function computeDeckStats(deck, progByDeck, statsOpts) {
    if (!srs || typeof srs.computeDeckStatsFromMeta !== "function") {
      return { due: 0, total: 0, tracked: 0 };
    }
    return srs.computeDeckStatsFromMeta(deck, progByDeck, statsOpts);
  }

  function getEls() {
    return {
      screen: document.getElementById("screen-quiz"),
      playArea: document.getElementById("quiz-play-area"),
      summaryArea: document.getElementById("quiz-summary"),
      btnBack: document.getElementById("btn-quiz-back"),
      btnEdit: document.getElementById("btn-quiz-edit"),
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

  function shuffleArray(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function clearAutoNext() {
    if (state.autoNextTimer) {
      clearTimeout(state.autoNextTimer);
      state.autoNextTimer = null;
    }
  }

  function clearAutoPlay() {
    if (state.autoPlayTimer) {
      clearTimeout(state.autoPlayTimer);
      state.autoPlayTimer = null;
    }
  }

  function scheduleAutoPlay(forceJapanese) {
    clearAutoPlay();
    const settings = App.storage.getState().settings;
    if (!settings.autoPlayAudio) return;

    const delay = Math.round(
      utils.clamp(settings.autoPlayDelayMs || 0, 0, 10000)
    );
    if (delay <= 0) {
      speakCurrentPrompt(forceJapanese);
      return;
    }

    const expectedIdx = state.index;
    const expectedItem = state.queue[state.index];
    const expectedAnswered = state.answered;

    state.autoPlayTimer = setTimeout(() => {
      state.autoPlayTimer = null;
      if (!state.active) return;
      if (state.index !== expectedIdx || state.queue[state.index] !== expectedItem) {
        return;
      }
      if (state.answered !== expectedAnswered) return;
      if (ui.getTopOpenModal()) return;
      speakCurrentPrompt(forceJapanese);
    }, delay);
  }

  function clearHoldTimer() {
    if (state.holdTimer) {
      clearTimeout(state.holdTimer);
      state.holdTimer = null;
    }
    state.holdStart = null;
  }

  function cancelOptionHold() {
    if (state.optHoldTimer) {
      clearTimeout(state.optHoldTimer);
      state.optHoldTimer = null;
    }
    if (state.optHoldBtn) {
      state.optHoldBtn.classList.remove("holding");
      state.optHoldBtn = null;
    }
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

  function resolveSessionLimit(totalAvailable) {
    const size = App.storage.getState().settings.sessionSize || "20";
    if (size === "all") return totalAvailable;
    const num = Math.max(1, parseInt(size, 10) || 20);
    return Math.min(totalAvailable, num);
  }

  function pickDirection() {
    const mode = App.storage.getState().settings.quizMode || "ja_to_vi";
    if (mode === "vi_to_ja") return "vi_to_ja";
    if (mode === "mixed") return Math.random() < 0.5 ? "ja_to_vi" : "vi_to_ja";
    return "ja_to_vi";
  }

  function buildPoolFromLoadedDecks(primaryCards) {
    const pool = primaryCards.slice();
    if (pool.length < 12) {
      App.data.getAllDecks().forEach((d) => {
        const cached =
          Array.isArray(d.cards) && d.cards.length > 0
            ? d.cards
            : typeof App.data.getCachedDeckCards === "function"
            ? App.data.getCachedDeckCards(d.id)
            : null;
        if (Array.isArray(cached) && cached.length > 0) {
          pool.push.apply(pool, cached);
        }
      });
    }
    return pool;
  }

  function ensureDistractorPool(basePool) {
    if (basePool.length >= 6) return Promise.resolve(basePool);
    const fallbackDeck = App.data.getAllDecks().find((d) => d.count >= 12);
    if (!fallbackDeck) return Promise.resolve(basePool);
    return App.data
      .loadDeckCards(fallbackDeck.id, false)
      .then((cards) => basePool.concat(cards || []))
      .catch(() => basePool);
  }

  function buildOptions(item) {
    const dir = item.direction;
    const targetCard = item.card;
    const targetCk = cleanDeckKey(targetCard.deckId);

    const toOption = (card, isCorrect) => {
      if (dir === "vi_to_ja") {
        return {
          text: card.displayMain || card.front,
          sub: card.displaySub || "",
          isCorrect,
          refCard: card,
        };
      }
      return {
        text: card.back,
        sub: "",
        isCorrect,
        refCard: card,
      };
    };

    const correctOpt = toOption(targetCard, true);
    const usedKeys = new Set();
    const keyOf = (opt) => utils.normalizeKeyText(opt.text + "|" + opt.sub);
    usedKeys.add(keyOf(correctOpt));

    const distractors = [];
    const candidates = shuffleArray(state.poolCards);
    for (let i = 0; i < candidates.length && distractors.length < 3; i++) {
      const c = candidates[i];
      if (!c) continue;
      if (cleanDeckKey(c.deckId) === targetCk && c.key === targetCard.key) {
        continue;
      }
      const opt = toOption(c, false);
      const k = keyOf(opt);
      if (!opt.text || usedKeys.has(k)) continue;
      usedKeys.add(k);
      distractors.push(opt);
    }

    while (distractors.length < 3) {
      distractors.push({
        text: "—",
        sub: "",
        isCorrect: false,
        refCard: null,
      });
    }

    return shuffleArray([correctOpt].concat(distractors));
  }

  function loadCrossDeckDueCards(excludeDeckId, limit, nowSec) {
    if (limit <= 0) return Promise.resolve([]);
    const excludeCk = cleanDeckKey(excludeDeckId);
    const targetDeck = App.data.getDeckById(excludeDeckId);
    const targetFolder = targetDeck
      ? utils.normalizePath(targetDeck.groupPath || "")
      : "";
    const progByDeck = App.storage.getState().progress || {};
    const statsOpts = getStatsOptions(nowSec);

    const candidates = statsOpts.allDecks
      .filter((d) => cleanDeckKey(d.id) !== excludeCk)
      .map((d) => ({
        deck: d,
        sameFolder: utils.normalizePath(d.groupPath || "") === targetFolder,
        stats: computeDeckStats(d, progByDeck, statsOpts),
      }))
      .filter((x) => x.stats.due > 0)
      .sort((a, b) => {
        if (b.sameFolder !== a.sameFolder) return b.sameFolder ? 1 : -1;
        return b.stats.due - a.stats.due;
      })
      .slice(0, 4);

    if (candidates.length === 0) return Promise.resolve([]);

    return App.data
      .loadMultipleDecks(
        candidates.map((c) => c.deck.id),
        false
      )
      .then((results) => {
        const duePool = [];
        results.forEach((res) => {
          const deck = App.data.getDeckById(res.deckId);
          const deckName = deck ? deck.name : res.deckId;
          (res.cards || []).forEach((card) => {
            const p = App.data.getCardProgress(res.deckId, card);
            if (isDueCard(p, nowSec)) {
              duePool.push({
                deckId: res.deckId,
                deckName,
                card,
                due: p.due,
                isCrossDeck: true,
              });
            }
          });
        });
        duePool.sort((a, b) => a.due - b.due);
        return duePool.slice(0, limit);
      })
      .catch(() => []);
  }

  function flushSyncIfDirty() {
    const st = App.storage.getState();
    const hasDirty = Object.keys(st.dirtyDecks || {}).some(
      (k) => st.dirtyDecks[k]
    );
    if (hasDirty && App.storage.getEffectiveSyncUrl()) {
      App.data.syncNow({ full: false }).catch(() => {});
    }
  }

  function launchSession(items, poolCards, title, origin) {
    if (!items || items.length === 0) {
      ui.toast("Không có thẻ nào phù hợp để ôn tập.", "info");
      return;
    }

    ensureDistractorPool(poolCards).then((fullPool) => {
      state.active = true;
      state.modeTitle = title || "Ôn tập";
      state.origin = origin || null;
      state.poolCards = fullPool;
      state.queue = items.map((it) => ({
        deckId: it.deckId,
        deckName: it.deckName || it.deckId,
        card: it.card,
        isCrossDeck: Boolean(it.isCrossDeck),
        direction: pickDirection(),
        isRetry: false,
      }));
      state.index = 0;
      state.answered = false;
      state.lastResult = null;
      state.stats = { correct: 0, wrong: 0, wrongItems: [] };

      const els = getEls();
      if (els.playArea) els.playArea.classList.remove("hidden");
      if (els.summaryArea) els.summaryArea.classList.add("hidden");
      ui.showScreen("screen-quiz");
      renderCurrentQuestion();
    });
  }

  /* ==================== KHỞI TẠO PHIÊN HỌC ==================== */

  function startDeck(deckId, opts) {
    const options = opts && typeof opts === "object" ? opts : {};
    const mode = options.mode || (options.onlyDue ? "due" : "smart");
    const deck = App.data.getDeckById(deckId);
    if (!deck) {
      ui.toast("Không tìm thấy bài học.", "error");
      return;
    }
    if (state.loading) return;
    state.loading = true;

    const nowSec = utils.nowSec();
    const st = App.storage.getState();
    const shuffleNew = st.settings.shuffleOptions !== false;
    const crossLimit =
      mode === "smart"
        ? Math.max(0, Math.min(10, Number(st.settings.crossCount) || 0))
        : 0;

    Promise.all([
      App.data.loadDeckCards(deck.id, false),
      loadCrossDeckDueCards(deck.id, crossLimit, nowSec),
    ])
      .then(([cards, crossItems]) => {
        if (!cards || cards.length === 0) {
          ui.toast("Bài học này chưa có thẻ nào.", "info");
          return;
        }

        const due = [];
        const fresh = [];
        const learnedNotDue = [];

        cards.forEach((card) => {
          const p = App.data.getCardProgress(deck.id, card);
          if (p.lv <= 0) {
            fresh.push({ deckId: deck.id, deckName: deck.name, card, due: 0 });
          } else if (isDueCard(p, nowSec)) {
            due.push({
              deckId: deck.id,
              deckName: deck.name,
              card,
              due: p.due,
            });
          } else {
            learnedNotDue.push({
              deckId: deck.id,
              deckName: deck.name,
              card,
              due: p.due,
            });
          }
        });

        due.sort((a, b) => a.due - b.due);
        learnedNotDue.sort((a, b) => a.due - b.due);
        const freshList = shuffleNew ? shuffleArray(fresh) : fresh;

        let chosen = [];
        let title = deck.name;
        if (mode === "due") {
          chosen = due;
          title = deck.name + " • Đến hạn";
        } else if (mode === "new") {
          chosen = freshList;
          title = deck.name + " • Từ mới";
        } else if (mode === "all") {
          chosen = due.concat(freshList, learnedNotDue);
          title = deck.name + " • Toàn bài";
        } else {
          chosen = due.concat(freshList);
          if (chosen.length === 0) {
            chosen = learnedNotDue;
            title = deck.name + " • Ôn củng cố";
          }
        }

        const limit = resolveSessionLimit(chosen.length);
        chosen = chosen.slice(0, limit);

        if (crossItems.length > 0 && mode === "smart") {
          chosen = shuffleArray(chosen.concat(crossItems));
        }

        const pool = buildPoolFromLoadedDecks(
          cards.concat(crossItems.map((it) => it.card))
        );
        launchSession(chosen, pool, title, {
          type: "deck",
          deckId: deck.id,
          mode,
        });
      })
      .catch((err) => {
        ui.toast("Lỗi tải bài học: " + (err.message || err), "error");
      })
      .finally(() => {
        state.loading = false;
      });
  }

  // Hỗ trợ cả startFolder(path, { mode, onlyDue }) lẫn startFolder(path, decks[], { onlyDue }) từ js05
  function startFolder(folderPath, optsOrDecks, extraOpts) {
    let explicitDecks = null;
    let options = {};
    if (Array.isArray(optsOrDecks)) {
      explicitDecks = optsOrDecks;
      options = extraOpts && typeof extraOpts === "object" ? extraOpts : {};
    } else if (optsOrDecks && typeof optsOrDecks === "object") {
      options = optsOrDecks;
    }

    const mode = options.mode || (options.onlyDue ? "due" : "smart");
    const decks =
      explicitDecks && explicitDecks.length > 0
        ? explicitDecks
        : App.data.getDecksInFolderTree(folderPath);

    if (decks.length === 0) {
      ui.toast("Thư mục này chưa có bài học nào.", "info");
      return;
    }
    if (state.loading) return;
    state.loading = true;

    const nowSec = utils.nowSec();
    const shuffleNew = App.storage.getState().settings.shuffleOptions !== false;

    App.data
      .loadMultipleDecks(
        decks.map((d) => d.id),
        false
      )
      .then((results) => {
        const due = [];
        const fresh = [];
        const learnedNotDue = [];
        const allCards = [];

        results.forEach((res) => {
          const deck = App.data.getDeckById(res.deckId);
          const deckName = deck ? deck.name : res.deckId;
          (res.cards || []).forEach((card) => {
            allCards.push(card);
            const p = App.data.getCardProgress(res.deckId, card);
            if (p.lv <= 0) {
              fresh.push({ deckId: res.deckId, deckName, card, due: 0 });
            } else if (isDueCard(p, nowSec)) {
              due.push({ deckId: res.deckId, deckName, card, due: p.due });
            } else {
              learnedNotDue.push({
                deckId: res.deckId,
                deckName,
                card,
                due: p.due,
              });
            }
          });
        });

        due.sort((a, b) => a.due - b.due);
        learnedNotDue.sort((a, b) => a.due - b.due);
        const freshList = shuffleNew ? shuffleArray(fresh) : fresh;

        let chosen = mode === "due" ? due : due.concat(freshList);
        if (chosen.length === 0 && mode !== "due") chosen = learnedNotDue;

        const limit = resolveSessionLimit(chosen.length);
        chosen = chosen.slice(0, limit);
        const label = folderPath || "Thư viện";

        launchSession(
          chosen,
          allCards,
          mode === "due" ? label + " • Đến hạn" : "Thư mục: " + label,
          { type: "folder", folderPath, mode }
        );
      })
      .catch((err) => {
        ui.toast("Lỗi tải thư mục: " + (err.message || err), "error");
      })
      .finally(() => {
        state.loading = false;
      });
  }

  function startGlobalDue() {
    const nowSec = utils.nowSec();
    const progByDeck = App.storage.getState().progress || {};
    const statsOpts = getStatsOptions(nowSec);

    const dueDecks = statsOpts.allDecks.filter(
      (d) => computeDeckStats(d, progByDeck, statsOpts).due > 0
    );

    if (dueDecks.length === 0) {
      ui.toast("Hiện không có từ nào đến hạn ôn.", "info");
      return;
    }
    if (state.loading) return;
    state.loading = true;

    App.data
      .loadMultipleDecks(
        dueDecks.map((d) => d.id),
        false
      )
      .then((results) => {
        const due = [];
        const allCards = [];
        results.forEach((res) => {
          const deck = App.data.getDeckById(res.deckId);
          const deckName = deck ? deck.name : res.deckId;
          (res.cards || []).forEach((card) => {
            allCards.push(card);
            const p = App.data.getCardProgress(res.deckId, card);
            if (isDueCard(p, nowSec)) {
              due.push({ deckId: res.deckId, deckName, card, due: p.due });
            }
          });
        });
        due.sort((a, b) => a.due - b.due);
        const limit = resolveSessionLimit(due.length);
        launchSession(
          due.slice(0, limit),
          buildPoolFromLoadedDecks(allCards),
          "Tất cả từ đến hạn",
          { type: "global" }
        );
      })
      .catch((err) => {
        ui.toast("Lỗi tải từ đến hạn: " + (err.message || err), "error");
      })
      .finally(() => {
        state.loading = false;
      });
  }

  function startCustomItems(items, titleOrOpts) {
    const title =
      typeof titleOrOpts === "string"
        ? titleOrOpts
        : (titleOrOpts && titleOrOpts.title) || "Ôn tùy chọn";

    const normalized = (items || [])
      .filter((it) => it && it.card)
      .map((it) => {
        const deckId = it.deckId || it.card.deckId || "";
        const deck = deckId ? App.data.getDeckById(deckId) : null;
        return {
          deckId,
          deckName: it.deckName || (deck ? deck.name : deckId),
          card: it.card,
          isCrossDeck: Boolean(it.isCrossDeck),
        };
      });

    if (normalized.length === 0) {
      ui.toast("Danh sách đang trống.", "info");
      return;
    }

    const pool = buildPoolFromLoadedDecks(normalized.map((it) => it.card));
    const list = App.storage.getState().settings.shuffleOptions
      ? shuffleArray(normalized)
      : normalized.slice();
    const limit = resolveSessionLimit(list.length);
    launchSession(list.slice(0, limit), pool, title, {
      type: "custom",
      items: normalized,
      title,
    });
  }

  /* ==================== HIỂN THỊ CÂU HỎI & XỬ LÝ TRẢ LỜI ==================== */

  function getQuestionTextAndLang(item) {
    if (item.direction === "vi_to_ja") {
      return {
        main: item.card.back,
        sub: "",
        speakText: item.card.back,
        lang: "vi-VN",
      };
    }
    return {
      main: item.card.displayMain || item.card.front,
      sub: item.card.displaySub || "",
      speakText:
        item.card.speechText || item.card.displayMain || item.card.front,
      lang: "ja-JP",
    };
  }

  function speakCurrentPrompt(forceJapanese) {
    const item = state.queue[state.index];
    if (!item) return;
    const els = getEls();
    if (forceJapanese || state.answered) {
      App.audio.speak(
        item.card.speechText || item.card.displayMain || item.card.front,
        {
          lang: "ja-JP",
          button: els.btnSpeak,
          silentFail: true,
        }
      );
      return;
    }
    const q = getQuestionTextAndLang(item);
    App.audio.speak(q.speakText, {
      lang: q.lang,
      button: els.btnSpeak,
      silentFail: true,
    });
  }

  function splitOptionLines(rawText) {
    const raw = String(rawText || "").replace(/\r\n?/g, "\n");
    const idx = raw.indexOf("\n");
    if (idx === -1) return null;
    const line1 = raw.slice(0, idx).trim();
    const rest = raw.slice(idx + 1).replace(/^\n+/, "").trim();
    if (!line1 || !rest) return null;
    return { line1, rest };
  }

  function getOptionParts(opt) {
    const text = String((opt && opt.text) || "");
    const sub = String((opt && opt.sub) || "").trim();
    const split = splitOptionLines(text);
    if (sub && split) {
      return { main: split.line1, note: split.rest + "\n" + sub, hasNote: true };
    }
    if (sub) {
      return { main: text.trim(), note: sub, hasNote: true };
    }
    if (split) {
      return { main: split.line1, note: split.rest, hasNote: true };
    }
    return { main: text, note: "", hasNote: false };
  }

  function renderOptionBodyHtml(opt, idx) {
    const keyLabel = OPTION_KEYS[idx] || String(idx + 1);
    const parts = getOptionParts(opt);
    if (parts.hasNote) {
      return (
        '<span class="quiz-opt-key">' +
        keyLabel +
        "</span>" +
        '<span class="quiz-opt-body">' +
        '<span class="opt-head-row">' +
        '<span class="quiz-opt-main">' +
        ui.escapeHtml(parts.main) +
        "</span>" +
        '<span class="option-note-badge" aria-hidden="true">•••</span>' +
        "</span>" +
        '<span class="quiz-opt-sub opt-line-note">' +
        ui.escapeHtml(parts.note) +
        "</span>" +
        "</span>"
      );
    }
    return (
      '<span class="quiz-opt-key">' +
      keyLabel +
      "</span>" +
      '<span class="quiz-opt-body">' +
      '<span class="quiz-opt-main">' +
      ui.escapeHtml(parts.main) +
      "</span>" +
      "</span>"
    );
  }

  function renderOptionsHtml() {
    return state.currentOptions
      .map((opt, idx) => {
        const parts = getOptionParts(opt);
        return (
          '<button type="button" class="quiz-opt' +
          (parts.hasNote ? " has-note" : "") +
          '" data-opt-idx="' +
          idx +
          '">' +
          renderOptionBodyHtml(opt, idx) +
          "</button>"
        );
      })
      .join("");
  }

  function renderQuestionTextOnly() {
    const els = getEls();
    const item = state.queue[state.index];
    if (!item) return;
    const q = getQuestionTextAndLang(item);
    if (els.qMain) els.qMain.textContent = q.main;
    if (els.qSub) {
      els.qSub.textContent = q.sub;
      els.qSub.classList.toggle("hidden", !q.sub);
    }
    if (els.bannerDetail) {
      els.bannerDetail.textContent = "";
      els.bannerDetail.classList.add("hidden");
    }
  }

  function updateCounterAndProgress(els) {
    if (els.counterEl) {
      els.counterEl.textContent = state.index + 1 + " / " + state.queue.length;
    }
    if (els.progressFill) {
      const pct = Math.round(
        (state.index / Math.max(1, state.queue.length)) * 100
      );
      els.progressFill.style.width = pct + "%";
    }
  }

  function renderCurrentQuestion() {
    clearAutoNext();
    clearAutoPlay();
    cancelOptionHold();
    state.suppressOptClickUntil = 0;
    hideZoomOverlay();

    if (state.index >= state.queue.length) {
      showSummary();
      return;
    }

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
      els.badgeCross.textContent = item.isCrossDeck
        ? "Ôn chéo • " + item.deckName
        : "";
    }
    if (els.badgeLevel) {
      els.badgeLevel.textContent = formatLevelText(prog);
      els.badgeLevel.className = "lv-badge lv-" + (prog.lv || 0);
    }

    if (els.banner) {
      els.banner.classList.add("hidden");
      els.banner.classList.remove("is-correct", "is-wrong");
    }
    if (els.bannerStatus) {
      els.bannerStatus.textContent = "";
      els.bannerStatus.classList.add("hidden");
    }
    if (els.bannerDetail) {
      els.bannerDetail.textContent = "";
      els.bannerDetail.classList.add("hidden");
    }
    if (els.btnBannerEdit) {
      els.btnBannerEdit.classList.add("hidden");
    }

    renderQuestionTextOnly();

    if (els.optionsWrap) {
      els.optionsWrap.innerHTML = renderOptionsHtml();
    }

    scheduleAutoPlay(false);
  }

  function selectOption(optIdx) {
    const els = getEls();
    const item = state.queue[state.index];
    if (!item) return;

    if (state.answered) {
      const chosen = state.currentOptions[optIdx];
      if (chosen && chosen.isCorrect) {
        nextQuestion();
      }
      return;
    }

    const chosen = state.currentOptions[optIdx];
    if (!chosen) return;

    clearAutoPlay();
    App.audio.unlockAudio();
    const isCorrect = Boolean(chosen.isCorrect);
    const correctIdx = state.currentOptions.findIndex((o) => o.isCorrect);

    const prevProg = App.data.getCardProgress(item.deckId, item.card);
    const nextProg = srs.applyAnswer(prevProg, isCorrect);
    App.data.setCardProgress(item.deckId, item.card, nextProg);

    state.answered = true;
    state.lastResult = {
      isCorrect,
      chosenIdx: optIdx,
      correctIdx,
      prevProg,
      nextProg,
    };

    if (isCorrect) {
      state.stats.correct += 1;
    } else {
      state.stats.wrong += 1;
      const itemCk = cleanDeckKey(item.deckId);
      const alreadyInWrong = state.stats.wrongItems.some(
        (w) => cleanDeckKey(w.deckId) === itemCk && w.card.key === item.card.key
      );
      if (!alreadyInWrong) {
        state.stats.wrongItems.push({
          deckId: item.deckId,
          deckName: item.deckName,
          card: item.card,
        });
      }
      state.queue.push({
        deckId: item.deckId,
        deckName: item.deckName,
        card: item.card,
        isCrossDeck: Boolean(item.isCrossDeck),
        direction: item.direction,
        isRetry: true,
      });
      updateCounterAndProgress(els);
    }

    if (els.badgeLevel) {
      els.badgeLevel.textContent = formatLevelText(nextProg);
      els.badgeLevel.className = "lv-badge lv-" + (nextProg.lv || 0);
    }

    if (els.optionsWrap) {
      Array.from(els.optionsWrap.querySelectorAll(".quiz-opt")).forEach(
        (btn, i) => {
          btn.classList.add("is-answered");
          if (i === correctIdx) {
            btn.classList.add("is-correct");
            btn.setAttribute("title", "Chạm để sang thẻ tiếp theo");
          } else if (i === optIdx && !isCorrect) {
            btn.classList.add("is-wrong");
          } else {
            btn.classList.add("is-dim");
          }
        }
      );
    }

    if (els.banner) {
      els.banner.classList.remove("hidden", "is-correct", "is-wrong");
      els.banner.classList.add(isCorrect ? "is-correct" : "is-wrong");
    }
    if (els.bannerStatus) {
      els.bannerStatus.textContent = "";
      els.bannerStatus.classList.add("hidden");
    }
    if (els.bannerDetail) {
      els.bannerDetail.textContent = "";
      els.bannerDetail.classList.add("hidden");
    }
    if (els.btnBannerEdit) {
      els.btnBannerEdit.classList.add("hidden");
    }
    if (els.bannerSrs) {
      const transitionText =
        formatLevelText(prevProg) +
        " → " +
        formatLevelText(nextProg) +
        " • Sau " +
        formatIntervalText(nextProg.interval);
      els.bannerSrs.textContent = isCorrect
        ? transitionText
        : transitionText + " • Cuối vòng";
    }
    renderQuestionTextOnly();

    const settings = App.storage.getState().settings;
    if (settings.autoPlayAudio && item.direction === "vi_to_ja") {
      speakCurrentPrompt(true);
    }

    if (isCorrect && settings.autoNext) {
      clearAutoNext();
      const delay = utils.clamp(settings.autoNextDelayMs || 900, 300, 4000);
      state.autoNextTimer = setTimeout(() => {
        if (!state.zoomActive && !ui.getTopOpenModal()) {
          nextQuestion();
        }
      }, delay);
    }
  }

  function nextQuestion() {
    clearAutoNext();
    clearAutoPlay();
    hideZoomOverlay();
    if (!state.active) return;
    if (!state.answered) return;
    state.index += 1;
    renderCurrentQuestion();
  }

  function showSummary() {
    clearAutoNext();
    clearAutoPlay();
    cancelOptionHold();
    hideZoomOverlay();
    flushSyncIfDirty();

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
      els.btnRetryWrong.classList.toggle(
        "hidden",
        state.stats.wrongItems.length === 0
      );
      els.btnRetryWrong.textContent =
        "Học lại từ sai (" + state.stats.wrongItems.length + ")";
    }

    if (els.sumWrongList) {
      if (state.stats.wrongItems.length === 0) {
        els.sumWrongList.innerHTML =
          '<div class="empty-box">Tuyệt vời — không sai từ nào trong phiên này!</div>';
      } else {
        els.sumWrongList.innerHTML = state.stats.wrongItems
          .map((it, idx) => {
            return (
              '<div class="sum-wrong-item" data-wrong-idx="' +
              idx +
              '">' +
              '<div class="sum-wrong-text">' +
              "<strong>" +
              ui.escapeHtml(it.card.displayMain || it.card.front) +
              "</strong>" +
              (it.card.displaySub
                ? " <span>" + ui.escapeHtml(it.card.displaySub) + "</span>"
                : "") +
              '<div class="sum-wrong-meaning">' +
              ui.escapeHtml(it.card.back) +
              "</div>" +
              "</div>" +
              '<div class="sum-wrong-actions">' +
              '<button type="button" class="btn-icon" data-sum-action="speak" data-wrong-idx="' +
              idx +
              '" aria-label="Nghe">🔊</button>' +
              '<button type="button" class="btn btn-sm btn-ghost" data-sum-action="edit" data-wrong-idx="' +
              idx +
              '">Sửa</button>' +
              "</div>" +
              "</div>"
            );
          })
          .join("");
      }
    }
  }

  function exitQuiz() {
    clearAutoNext();
    clearAutoPlay();
    cancelOptionHold();
    hideZoomOverlay();
    App.audio.stop();
    flushSyncIfDirty();
    state.active = false;
    ui.showScreen("screen-lobby");
    if (App.lobby) App.lobby.render();
  }

  function openEditCurrentCard() {
    const item = state.queue[state.index];
    if (!item) return;
    clearAutoNext();
    clearAutoPlay();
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
          const optBtn = els.optionsWrap.querySelector(
            '[data-opt-idx="' + correctIdx + '"]'
          );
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
    if (!o) {
      exitQuiz();
      return;
    }
    if (o.type === "deck") startDeck(o.deckId, { mode: o.mode || "smart" });
    else if (o.type === "folder") {
      startFolder(o.folderPath, { mode: o.mode || "smart" });
    } else if (o.type === "global") startGlobalDue();
    else if (o.type === "custom") startCustomItems(o.items, o.title);
    else exitQuiz();
  }

  /* ==================== ẤN GIỮ PHÓNG TO ==================== */

  function bindHoldZoom(targetEl, getZoomTexts) {
    if (!targetEl) return;

    const startHold = (ev) => {
      if (ev.pointerType === "mouse" && ev.button !== 0) return;
      clearHoldTimer();
      state.holdStart = { x: ev.clientX || 0, y: ev.clientY || 0 };
      state.holdTimer = setTimeout(() => {
        const texts = getZoomTexts();
        if (texts && (texts.main || texts.sub)) {
          showZoomOverlay(texts.main, texts.sub);
        }
      }, HOLD_ZOOM_MS);
    };

    const moveHold = (ev) => {
      if (!state.holdStart) return;
      const dx = Math.abs((ev.clientX || 0) - state.holdStart.x);
      const dy = Math.abs((ev.clientY || 0) - state.holdStart.y);
      if (dx > 14 || dy > 14) {
        clearHoldTimer();
      }
    };

    targetEl.addEventListener("pointerdown", startHold);
    targetEl.addEventListener("pointermove", moveHold);
    targetEl.addEventListener("pointerup", hideZoomOverlay);
    targetEl.addEventListener("pointercancel", hideZoomOverlay);
    targetEl.addEventListener("pointerleave", hideZoomOverlay);
    targetEl.addEventListener("contextmenu", (ev) => {
      if (state.zoomActive || state.holdTimer) ev.preventDefault();
    });
  }

  function handleKeydown(ev) {
    if (!state.active) return;
    if (ui.getTopOpenModal()) return;
    const tag = (ev.target && ev.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    const key = ev.key;
    if (key === "1" || key === "2" || key === "3" || key === "4") {
      ev.preventDefault();
      selectOption(parseInt(key, 10) - 1);
      return;
    }
    if ((key === "Enter" || key === " ") && state.answered) {
      ev.preventDefault();
      nextQuestion();
      return;
    }
    if (key === "r" || key === "R") {
      ev.preventDefault();
      clearAutoPlay();
      speakCurrentPrompt(false);
      return;
    }
    if (key === "e" || key === "E") {
      ev.preventDefault();
      openEditCurrentCard();
      return;
    }
    if (key === "Escape") {
      ev.preventDefault();
      if (state.zoomActive) {
        hideZoomOverlay();
      } else {
        exitQuiz();
      }
    }
  }

  function bindEvents() {
    const els = getEls();
    if (!els.screen) return;

    if (els.btnBack) els.btnBack.addEventListener("click", exitQuiz);
    if (els.btnDone) els.btnDone.addEventListener("click", exitQuiz);
    if (els.btnEdit) els.btnEdit.addEventListener("click", openEditCurrentCard);
    if (els.btnSettings) {
      els.btnSettings.addEventListener("click", () => {
        clearAutoNext();
        clearAutoPlay();
        ui.openModal("settings-modal");
      });
    }
    if (els.btnBannerEdit) {
      els.btnBannerEdit.addEventListener("click", openEditCurrentCard);
    }
    if (els.btnBannerNext) {
      els.btnBannerNext.addEventListener("click", nextQuestion);
    }
    if (els.btnSpeak) {
      els.btnSpeak.addEventListener("click", () => {
        clearAutoPlay();
        App.audio.unlockAudio();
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
        const dx = (ev.clientX || 0) - state.optHoldStart.x;
        const dy = (ev.clientY || 0) - state.optHoldStart.y;
        if (Math.hypot(dx, dy) > 10) {
          cancelOptionHold();
        }
      });

      els.optionsWrap.addEventListener("pointerup", cancelOptionHold);
      els.optionsWrap.addEventListener("pointercancel", cancelOptionHold);
      els.optionsWrap.addEventListener("pointerleave", cancelOptionHold);
      els.optionsWrap.addEventListener("contextmenu", (ev) => {
        if (
          state.optHoldBtn ||
          state.optHoldTriggered ||
          Date.now() < state.suppressOptClickUntil
        ) {
          ev.preventDefault();
        }
      });

      els.optionsWrap.addEventListener("click", (ev) => {
        if (Date.now() < state.suppressOptClickUntil) {
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
        const btn = ev.target.closest(".quiz-opt");
        if (!btn) return;
        selectOption(Number(btn.getAttribute("data-opt-idx")));
      });
    }
    if (els.btnRetryWrong) {
      els.btnRetryWrong.addEventListener("click", () => {
        if (state.stats.wrongItems.length === 0) return;
        startCustomItems(
          state.stats.wrongItems.slice(),
          "Ôn lại từ sai (" + state.stats.wrongItems.length + ")"
        );
      });
    }
    if (els.btnContinue) {
      els.btnContinue.addEventListener("click", continueSession);
    }
    if (els.sumWrongList) {
      els.sumWrongList.addEventListener("click", (ev) => {
        const btn = ev.target.closest("[data-sum-action]");
        if (!btn) return;
        const idx = Number(btn.getAttribute("data-wrong-idx"));
        const it = state.stats.wrongItems[idx];
        if (!it) return;
        const act = btn.getAttribute("data-sum-action");
        if (act === "speak") {
          App.audio.unlockAudio();
          App.audio.speak(
            it.card.speechText || it.card.displayMain || it.card.front,
            { lang: "ja-JP", button: btn }
          );
        } else if (act === "edit") {
          App.edit.openEditModal(it.deckId, it.card, () => {
            showSummary();
          });
        }
      });
    }

    bindHoldZoom(els.qSub, () => {
      const item = state.queue[state.index];
      if (!item) return null;
      return {
        main: item.card.displaySub || "",
        sub: item.card.displayMain || "",
      };
    });
    bindHoldZoom(els.qMain, () => {
      const item = state.queue[state.index];
      if (!item) return null;
      const q = getQuestionTextAndLang(item);
      return { main: q.main, sub: q.sub };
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
    startFolderDue: (folderPath, decks) =>
      startFolder(folderPath, decks, { mode: "due", onlyDue: true }),
    startGlobalDue,
    startCustomItems,
    startFiltered: startCustomItems,
    startCards: startCustomItems,
    startCustom: startCustomItems,
    exit: exitQuiz,
    isActive: () => state.active,
  };
})();
