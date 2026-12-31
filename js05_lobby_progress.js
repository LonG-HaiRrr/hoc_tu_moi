/*
 * js05_lobby_progress.js
 * - Quản lý sảnh thư viện (#screen-lobby) và màn tiến độ (#screen-progress) khớp 100% ID của index.html
 * - Tự động nạp nền (non-blocking, tối đa 3 luồng) JSON của bài đã có tiến độ
 * - Dùng chung cache với App.data.getCachedDeckCards + 1 nguồn số liệu duy nhất qua App.srs
 * - Click cả khối div .folder-card / .deck-card để mở; nút con bên trong chỉ nhận đúng thao tác nút đó
 * - KPI #kpi-mastered hiển thị % Vững (Lv8–10) đúng nhãn trong index.html
 * - Màn Tiến độ: dropdown #progress-scope, #progress-status, #progress-level-pills, #progress-more-wrap,
 *   nút #btn-progress-quiz-filtered, chỉnh bậc tay đủ 16 nấc qua App.srs.getStepOptions()
 * - Xóa bài tự nhập hỗ trợ cả ID "custom/..." (js03) lẫn "custom:..."
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});

  const PRELOAD_CONCURRENCY = 3;
  const PRELOAD_RETRY_COOLDOWN_MS = 60000;
  const RENDER_DEBOUNCE_MS = 140;
  const PROGRESS_PAGE_SIZE = 120;

  // ===== STATE NỘI BỘ =====
  const state = {
    initialized: false,
    currentPath: "",
    searchQuery: "",
    sortMode: "due_first",
    dueOnly: false,

    loadedCardsByDeck: Object.create(null), // fallback cache theo cleanDeckKey
    inFlightDeckLoads: Object.create(null),
    failedDeckLoads: Object.create(null),
    preloadQueued: false,
    preloadRunning: false,
    preloadTimer: null,
    renderTimer: null,

    // Màn Tiến độ
    progressScope: { type: "all", path: "", deckId: "", title: "Tất cả từ vựng" },
    progressItems: [],
    progressStatusFilter: "all", // "all" | "due" | "new" | "learning" | "known" | "mastered"
    progressLevelFilter: "all", // "all" | "due" | "hard" | "0" | "1" | ... | "10"
    progressSearch: "",
    progressSort: "due_first",
    progressPageLimit: PROGRESS_PAGE_SIZE,
    progressLoading: false,
    progressLoadToken: 0,
    progressReturnPath: "",
  };

  // ===== HELPERS TRUY CẬP MODULE =====
  function getCfg() {
    return App.CFG || {};
  }

  function getUtils() {
    return App.utils || {};
  }

  function getSrs() {
    return App.srs;
  }

  function getStorage() {
    return App.storage;
  }

  function getUi() {
    return App.ui;
  }

  function esc(str) {
    const ui = getUi();
    if (ui && typeof ui.escapeHtml === "function") return ui.escapeHtml(str);
    return String(str === null || str === undefined ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function cleanDeckKey(raw) {
    if (App.data && typeof App.data.cleanDeckKey === "function") {
      return App.data.cleanDeckKey(raw);
    }
    const srs = getSrs();
    if (srs && typeof srs.cleanDeckKey === "function") {
      return srs.cleanDeckKey(raw);
    }
    const utils = getUtils();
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

  function normalizeFolderPath(raw) {
    const utils = getUtils();
    const s = String(raw || "").replace(/\\/g, "/");
    const n = typeof s.normalize === "function" ? s.normalize("NFC") : s;
    if (utils && typeof utils.normalizePath === "function") {
      return utils.normalizePath(n);
    }
    return n
      .trim()
      .replace(/^\.\/+/, "")
      .replace(/\/{2,}/g, "/")
      .replace(/^\/+|\/+$/g, "");
  }

  function normalizeTextKey(raw) {
    const utils = getUtils();
    if (utils && typeof utils.normalizeKeyText === "function") {
      return utils.normalizeKeyText(raw);
    }
    const s = String(raw || "");
    const n = typeof s.normalize === "function" ? s.normalize("NFC") : s;
    return n.toLowerCase().replace(/\s+/g, " ").trim();
  }

  function naturalCompare(a, b) {
    const utils = getUtils();
    if (utils && typeof utils.naturalCompare === "function") {
      return utils.naturalCompare(a, b);
    }
    return String(a || "").localeCompare(String(b || ""), "vi", {
      numeric: true,
      sensitivity: "base",
    });
  }

  function nowSec() {
    const utils = getUtils();
    if (utils && typeof utils.nowSec === "function") return utils.nowSec();
    return Math.floor(Date.now() / 1000);
  }

  function formatPct(num, den) {
    if (!den || den <= 0) return "0%";
    const pct = Math.round((num / den) * 1000) / 10;
    return (Number.isInteger(pct) ? String(pct) : pct.toFixed(1)) + "%";
  }

  function getSolidCount(stats) {
    const byLv = (stats && stats.byLevel) || {};
    return (byLv[8] || 0) + (byLv[9] || 0) + (byLv[10] || 0);
  }

  function getAppState() {
    const st = getStorage();
    if (st && typeof st.getState === "function") return st.getState();
    return { progress: {}, wordEdits: {}, customDecks: [], settings: {} };
  }

  function getLevels() {
    const srs = getSrs();
    const cfg = getCfg();
    return (
      (srs && srs.LEVELS) ||
      cfg.LEVELS || [0, 1, 2, 3, 5, 6, 8, 9, 10]
    );
  }

  function getLearnedLevels() {
    const srs = getSrs();
    const cfg = getCfg();
    return (
      (srs && srs.LEARNED_LEVELS) ||
      cfg.LEARNED_LEVELS || [1, 2, 3, 5, 6, 8, 9, 10]
    );
  }

  function getLevelMeta(lv, rep) {
    const srs = getSrs();
    if (srs && typeof srs.getLevelMeta === "function") {
      return srs.getLevelMeta(lv, rep);
    }
    const n = Number(lv) || 0;
    return {
      lv: n,
      label: "Lv" + n,
      shortLabel: "Lv" + n,
      color: "#64748b",
      bg: "rgba(100,116,139,0.16)",
      badge: "Lv" + n,
    };
  }

  function getDeckId(deck) {
    if (!deck) return "";
    if (typeof deck === "string") return deck;
    return deck.id || deck.deckId || deck.path || deck.file || "";
  }

  function getDeckFolderPath(deck) {
    if (!deck || typeof deck !== "object") return "";
    const explicit =
      deck.groupPath !== undefined
        ? deck.groupPath
        : deck.folder !== undefined
        ? deck.folder
        : deck.group !== undefined
        ? deck.group
        : null;
    if (explicit !== null) return normalizeFolderPath(explicit);

    const ck = cleanDeckKey(getDeckId(deck));
    const idx = ck.lastIndexOf("/");
    return idx >= 0 ? ck.slice(0, idx) : "";
  }

  function getDeckTitle(deck) {
    if (!deck || typeof deck !== "object") return "";
    if (deck.name) return String(deck.name);
    if (deck.title) return String(deck.title);
    const ck = cleanDeckKey(getDeckId(deck));
    const idx = ck.lastIndexOf("/");
    return idx >= 0 ? ck.slice(idx + 1) : ck;
  }

  function isCustomDeck(deck) {
    if (!deck) return false;
    const id = getDeckId(deck);
    return Boolean(
      deck.isCustom || deck.source === "import" || /^custom[/:]/i.test(id)
    );
  }

  // ===== ĐỌC & CHUẨN HÓA DANH SÁCH BÀI HỌC =====
  function getAllDecks() {
    let raw = [];
    if (App.data && typeof App.data.getAllDecks === "function") {
      try {
        const list = App.data.getAllDecks();
        if (Array.isArray(list)) return list;
      } catch (_err) {
        // Fallback nếu js03 chưa sẵn sàng
      }
    }

    const idx = window.DECK_INDEX || window.DECKS_INDEX || {};
    if (Array.isArray(idx)) raw = raw.concat(idx);
    else if (Array.isArray(idx.decks)) raw = raw.concat(idx.decks);
    else if (Array.isArray(window.DECKS_DATA)) raw = raw.concat(window.DECKS_DATA);

    const appState = getAppState();
    if (Array.isArray(appState.customDecks) && appState.customDecks.length > 0) {
      raw = raw.concat(appState.customDecks);
    }

    const seen = new Map();
    raw.forEach((d) => {
      if (!d || typeof d !== "object") return;
      const ck = cleanDeckKey(getDeckId(d));
      if (!ck) return;
      if (!seen.has(ck)) seen.set(ck, d);
    });
    return Array.from(seen.values());
  }

  function findDeckMeta(deckId, allDecks) {
    const ck = cleanDeckKey(deckId);
    if (!ck) return null;
    const list = Array.isArray(allDecks) ? allDecks : getAllDecks();
    for (let i = 0; i < list.length; i += 1) {
      if (cleanDeckKey(getDeckId(list[i])) === ck) return list[i];
    }
    return null;
  }

  function collectAllFolderPaths(allDecks) {
    const set = new Set();
    (allDecks || []).forEach((deck) => {
      const fp = getDeckFolderPath(deck);
      if (!fp) return;
      const parts = fp.split("/").filter(Boolean);
      let acc = "";
      parts.forEach((seg) => {
        acc = acc ? acc + "/" + seg : seg;
        set.add(acc);
      });
    });
    return Array.from(set).sort(naturalCompare);
  }

  function splitFrontFields(rawFront) {
    const text = String(rawFront || "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/\\r\\n|\\r|\\n/g, "\n")
      .trim();
    if (!text) return { main: "", sub: "", combined: "" };
    const parts = text
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      main: parts[0] || "",
      sub: parts.slice(1).join(" • "),
      combined: parts.join("\n"),
    };
  }

  // ===== CACHE THẺ BÀI (ƯU TIÊN DÙNG CHUNG TỪ App.data) =====
  function getCachedCards(deckMetaOrId) {
    const id =
      typeof deckMetaOrId === "string" ? deckMetaOrId : getDeckId(deckMetaOrId);
    const ck = cleanDeckKey(id);
    if (!ck) return null;

    if (App.data) {
      try {
        let ext = null;
        if (typeof App.data.getCachedDeckCards === "function") {
          ext = App.data.getCachedDeckCards(id);
        } else if (typeof App.data.getLoadedCards === "function") {
          ext = App.data.getLoadedCards(id);
        }
        if (Array.isArray(ext) && ext.length > 0) {
          state.loadedCardsByDeck[ck] = ext;
          return ext;
        }
      } catch (_err) {
        // Fallback đọc cache nội bộ
      }
    }

    if (
      Array.isArray(state.loadedCardsByDeck[ck]) &&
      state.loadedCardsByDeck[ck].length > 0
    ) {
      return state.loadedCardsByDeck[ck];
    }

    if (
      deckMetaOrId &&
      typeof deckMetaOrId === "object" &&
      Array.isArray(deckMetaOrId.cards) &&
      deckMetaOrId.cards.length > 0
    ) {
      state.loadedCardsByDeck[ck] = deckMetaOrId.cards;
      return deckMetaOrId.cards;
    }

    return null;
  }

  function setLoadedCards(deckId, cards) {
    const ck = cleanDeckKey(deckId);
    if (!ck || !Array.isArray(cards) || cards.length === 0) return;
    state.loadedCardsByDeck[ck] = cards;
    delete state.failedDeckLoads[ck];
  }

  function invalidateLoadedCards(deckId) {
    if (!deckId) {
      state.loadedCardsByDeck = Object.create(null);
      state.failedDeckLoads = Object.create(null);
      return;
    }
    const ck = cleanDeckKey(deckId);
    if (ck) {
      delete state.loadedCardsByDeck[ck];
      delete state.failedDeckLoads[ck];
    }
  }

  function buildCombinedLoadedCardsMap(allDecks) {
    const out = Object.create(null);
    const list = Array.isArray(allDecks) ? allDecks : [];
    list.forEach((d) => {
      const ck = cleanDeckKey(getDeckId(d));
      if (!ck || out[ck]) return;
      const cards = getCachedCards(d);
      if (cards && cards.length > 0) {
        out[ck] = cards;
      }
    });
    Object.keys(state.loadedCardsByDeck).forEach((ck) => {
      if (
        !out[ck] &&
        Array.isArray(state.loadedCardsByDeck[ck]) &&
        state.loadedCardsByDeck[ck].length > 0
      ) {
        out[ck] = state.loadedCardsByDeck[ck];
      }
    });
    return out;
  }

  async function loadDeckCards(deckMetaOrId, options) {
    const opts = options || {};
    const allDecks = opts.allDecks || getAllDecks();
    const deckMeta =
      typeof deckMetaOrId === "object" && deckMetaOrId
        ? deckMetaOrId
        : findDeckMeta(deckMetaOrId, allDecks) || {
            id: String(deckMetaOrId || ""),
          };
    const deckId = getDeckId(deckMeta);
    const ck = cleanDeckKey(deckId);
    if (!ck) return [];

    if (!opts.force) {
      const cached = getCachedCards(deckMeta);
      if (cached && cached.length > 0) return cached;
    }

    if (state.inFlightDeckLoads[ck]) {
      return state.inFlightDeckLoads[ck];
    }

    const promise = (async () => {
      try {
        let cards = [];
        if (App.data && typeof App.data.loadDeckCards === "function") {
          const res = await App.data.loadDeckCards(
            deckId,
            Boolean(opts.force)
          );
          if (Array.isArray(res)) cards = res;
        }
        if (cards.length > 0) {
          state.loadedCardsByDeck[ck] = cards;
          delete state.failedDeckLoads[ck];
          return cards;
        }
        state.failedDeckLoads[ck] = Date.now();
        return [];
      } catch (_err) {
        state.failedDeckLoads[ck] = Date.now();
        return [];
      } finally {
        delete state.inFlightDeckLoads[ck];
      }
    })();

    state.inFlightDeckLoads[ck] = promise;
    return promise;
  }

  // ===== TỰ NẠP NỀN CÁC BÀI ĐÃ CÓ TIẾN ĐỘ (NON-BLOCKING) =====
  function deckHasAnyProgress(deckMeta, progressMap, allDecks) {
    const srs = getSrs();
    const deckId = getDeckId(deckMeta);
    if (!srs || !deckId || !progressMap) return false;
    const info = srs.getMergedDeckProgressInfo(deckId, progressMap, allDecks);
    if (!info || !info.cardsMap) return false;
    const keys = Object.keys(info.cardsMap);
    for (let i = 0; i < keys.length; i += 1) {
      const entry = info.cardsMap[keys[i]];
      if (entry && entry.lv >= 1) return true;
    }
    return false;
  }

  function scheduleRenderSoon() {
    if (state.renderTimer) return;
    state.renderTimer = setTimeout(() => {
      state.renderTimer = null;
      refreshVisibleScreen();
    }, RENDER_DEBOUNCE_MS);
  }

  function scheduleBackgroundPreload(delayMs) {
    if (state.preloadTimer) clearTimeout(state.preloadTimer);
    state.preloadTimer = setTimeout(
      () => {
        state.preloadTimer = null;
        preloadProgressDecks();
      },
      typeof delayMs === "number" ? delayMs : 60
    );
  }

  async function preloadProgressDecks() {
    if (state.preloadRunning) {
      state.preloadQueued = true;
      return;
    }
    state.preloadRunning = true;
    state.preloadQueued = false;

    try {
      const allDecks = getAllDecks();
      const appState = getAppState();
      const progressMap = (appState && appState.progress) || {};
      const nowMs = Date.now();

      const targets = allDecks.filter((deck) => {
        const ck = cleanDeckKey(getDeckId(deck));
        if (!ck) return false;
        if (getCachedCards(deck)) return false;
        const lastFail = state.failedDeckLoads[ck] || 0;
        if (lastFail && nowMs - lastFail < PRELOAD_RETRY_COOLDOWN_MS) {
          return false;
        }
        return deckHasAnyProgress(deck, progressMap, allDecks);
      });

      if (targets.length === 0) return;

      let cursor = 0;
      let loadedAny = false;
      const worker = async () => {
        while (cursor < targets.length) {
          const idx = cursor;
          cursor += 1;
          const cards = await loadDeckCards(targets[idx], { allDecks });
          if (cards && cards.length > 0) {
            loadedAny = true;
            scheduleRenderSoon();
          }
        }
      };

      const workers = [];
      const count = Math.min(PRELOAD_CONCURRENCY, targets.length);
      for (let i = 0; i < count; i += 1) {
        workers.push(worker());
      }
      await Promise.all(workers);

      if (loadedAny) scheduleRenderSoon();
    } finally {
      state.preloadRunning = false;
      if (state.preloadQueued) {
        state.preloadQueued = false;
        scheduleBackgroundPreload(120);
      }
    }
  }

  // ===== THỐNG KÊ THỐNG NHẤT QUA App.srs =====
  function getDeckStats(deckMeta, progressMap, allDecks, ts) {
    const srs = getSrs();
    const list = Array.isArray(allDecks) ? allDecks : getAllDecks();
    const pMap = progressMap || getAppState().progress || {};
    if (!srs || typeof srs.computeDeckStatsFromMeta !== "function") {
      return {
        total: 0,
        tracked: 0,
        newCount: 0,
        due: 0,
        mastered: 0,
        hard: 0,
        byLevel: {},
        progressPct: 0,
        masteredPct: 0,
        segments: [],
        isLoaded: false,
      };
    }
    return srs.computeDeckStatsFromMeta(deckMeta, pMap, {
      nowSec: ts || nowSec(),
      allDecks: list,
      loadedCardsMap: buildCombinedLoadedCardsMap(list),
    });
  }

  function getFolderStats(deckList, progressMap, allDecks, ts) {
    const srs = getSrs();
    const list = Array.isArray(allDecks) ? allDecks : getAllDecks();
    const pMap = progressMap || getAppState().progress || {};
    if (!srs || typeof srs.computeFolderStats !== "function") {
      return {
        total: 0,
        tracked: 0,
        newCount: 0,
        due: 0,
        mastered: 0,
        hard: 0,
        deckCount: Array.isArray(deckList) ? deckList.length : 0,
        byLevel: {},
        progressPct: 0,
        masteredPct: 0,
        segments: [],
        isLoaded: false,
      };
    }
    return srs.computeFolderStats(deckList, pMap, {
      nowSec: ts || nowSec(),
      allDecks: list,
      loadedCardsMap: buildCombinedLoadedCardsMap(list),
    });
  }

  function getGlobalStats(progressMap, allDecks, ts) {
    const list = Array.isArray(allDecks) ? allDecks : getAllDecks();
    return getFolderStats(list, progressMap, list, ts);
  }

  // ===== RENDER THANH TIẾN ĐỘ & SẢNH (#screen-lobby) =====
  function buildProgressBarHtml(stats, extraClass) {
    const segs = stats && Array.isArray(stats.segments) ? stats.segments : [];
    const inner = segs
      .filter((s) => s.count > 0 && s.pct > 0)
      .map(
        (s) =>
          '<span class="srs-seg srs-seg-lv' +
          s.lv +
          '" style="width:' +
          s.pct +
          "%;background:" +
          esc(s.color) +
          ';" title="' +
          esc(
            s.shortLabel +
              " (" +
              s.label +
              "): " +
              s.count +
              " từ (" +
              s.pct +
              "%)"
          ) +
          '"></span>'
      )
      .join("");

    return (
      '<div class="srs-bar ' +
      esc(extraClass || "") +
      '" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
      esc(stats ? stats.progressPct : 0) +
      '">' +
      inner +
      "</div>"
    );
  }

  function buildLegendChipsHtml(stats) {
    const learned = getLearnedLevels();
    const byLv = (stats && stats.byLevel) || {};
    const parts = [];
    learned.forEach((lv) => {
      const cnt = byLv[lv] || 0;
      if (cnt <= 0) return;
      const meta = getLevelMeta(lv);
      parts.push(
        '<span class="mini-lv-chip" style="color:' +
          esc(meta.color) +
          ";background:" +
          esc(meta.bg) +
          ';">' +
          esc(meta.shortLabel) +
          ": " +
          cnt +
          "</span>"
      );
    });
    const newCnt = (stats && stats.newCount) || 0;
    if (newCnt > 0) {
      parts.push(
        '<span class="mini-lv-chip mini-lv-new">Mới: ' + newCnt + "</span>"
      );
    }
    return parts.join("");
  }

  function setTextIfExists(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(text);
  }

  function renderGlobalKpis(globalStats, currentFolderStats) {
    const solidCount = getSolidCount(globalStats);

    setTextIfExists("kpi-total", globalStats.total || 0);
    setTextIfExists("kpi-due", globalStats.due || 0);
    setTextIfExists("kpi-studied", globalStats.tracked || 0);

    const masteredEl = document.getElementById("kpi-mastered");
    if (masteredEl) {
      masteredEl.textContent = formatPct(solidCount, globalStats.total || 0);
      masteredEl.title =
        solidCount + "/" + (globalStats.total || 0) + " từ vững (Lv8–10)";
    }

    const barWrap = document.getElementById("kpi-bar-wrap");
    if (barWrap) {
      barWrap.innerHTML = buildProgressBarHtml(globalStats, "srs-bar-lg");
    }

    const btnGlobalDue = document.getElementById("btn-review-global-due");
    if (btnGlobalDue) {
      btnGlobalDue.textContent =
        globalStats.due > 0
          ? "Ôn tất cả đến hạn (" + globalStats.due + ")"
          : "Ôn tất cả đến hạn";
    }

    const btnFolderAll = document.getElementById("btn-review-folder");
    const btnFolderDue = document.getElementById("btn-review-folder-due");
    const inFolder = Boolean(state.currentPath);
    if (btnFolderAll) {
      btnFolderAll.classList.toggle("hidden", !inFolder);
      if (inFolder && currentFolderStats) {
        btnFolderAll.textContent =
          "Ôn cả thư mục (" + (currentFolderStats.total || 0) + ")";
      }
    }
    if (btnFolderDue) {
      btnFolderDue.classList.toggle("hidden", !inFolder);
      if (inFolder && currentFolderStats) {
        btnFolderDue.textContent =
          currentFolderStats.due > 0
            ? "Đến hạn thư mục (" + currentFolderStats.due + ")"
            : "Đến hạn thư mục (0)";
      }
    }
  }

  function renderBreadcrumb() {
    const el = document.getElementById("lobby-breadcrumb");
    if (!el) return;

    const path = normalizeFolderPath(state.currentPath);
    const parts = path ? path.split("/").filter(Boolean) : [];

    const crumbs = [
      '<button type="button" class="crumb-btn' +
        (parts.length === 0 ? " active" : "") +
        '" data-crumb-path="">Thư viện</button>',
    ];

    let acc = "";
    parts.forEach((seg, idx) => {
      acc = acc ? acc + "/" + seg : seg;
      const isLast = idx === parts.length - 1;
      crumbs.push('<span class="crumb-sep">/</span>');
      crumbs.push(
        '<button type="button" class="crumb-btn' +
          (isLast ? " active" : "") +
          '" data-crumb-path="' +
          esc(acc) +
          '">' +
          esc(seg) +
          "</button>"
      );
    });

    el.innerHTML = crumbs.join("");
  }

  function collectFolderChildrenAndDecks(allDecks, currentPath) {
    const base = normalizeFolderPath(currentPath);
    const prefix = base ? base + "/" : "";

    const folderMap = new Map();
    const directDecks = [];

    allDecks.forEach((deck) => {
      const fp = getDeckFolderPath(deck);
      if (base) {
        if (fp === base) {
          directDecks.push(deck);
          return;
        }
        if (fp.startsWith(prefix)) {
          const rest = fp.slice(prefix.length);
          const nextSeg = rest.split("/")[0];
          const childPath = base + "/" + nextSeg;
          if (!folderMap.has(childPath)) {
            folderMap.set(childPath, { name: nextSeg, path: childPath, decks: [] });
          }
          folderMap.get(childPath).decks.push(deck);
        }
      } else {
        if (!fp) {
          directDecks.push(deck);
          return;
        }
        const nextSeg = fp.split("/")[0];
        if (!folderMap.has(nextSeg)) {
          folderMap.set(nextSeg, { name: nextSeg, path: nextSeg, decks: [] });
        }
        folderMap.get(nextSeg).decks.push(deck);
      }
    });

    return {
      folders: Array.from(folderMap.values()),
      directDecks,
    };
  }

  function buildFolderCardHtml(folder, stats) {
    return (
      '<div class="folder-card" role="button" tabindex="0" data-folder-path="' +
      esc(folder.path) +
      '">' +
      '  <div class="folder-card-head">' +
      '    <div class="folder-title-wrap">' +
      '      <span class="folder-icon" aria-hidden="true">📁</span>' +
      '      <div class="folder-meta">' +
      '        <div class="folder-name">' +
      esc(folder.name) +
      "</div>" +
      '        <div class="folder-sub">' +
      folder.decks.length +
      " bài · " +
      stats.tracked +
      "/" +
      stats.total +
      " từ (" +
      stats.progressPct +
      "%)" +
      "</div>" +
      "      </div>" +
      "    </div>" +
      '    <div class="card-badges">' +
      (stats.due > 0
        ? '<span class="badge badge-due">' + stats.due + " cần ôn</span>"
        : '<span class="badge badge-ok">Ổn</span>') +
      "    </div>" +
      "  </div>" +
      buildProgressBarHtml(stats) +
      '  <div class="folder-card-foot">' +
      '    <div class="mini-lv-row">' +
      buildLegendChipsHtml(stats) +
      "</div>" +
      '    <div class="card-actions">' +
      '      <button type="button" class="btn-chip btn-study" data-action="folder-study" data-folder-path="' +
      esc(folder.path) +
      '">Ôn tập</button>' +
      '      <button type="button" class="btn-chip btn-progress" data-action="folder-progress" data-folder-path="' +
      esc(folder.path) +
      '">Tiến độ</button>' +
      "    </div>" +
      "  </div>" +
      "</div>"
    );
  }

  function buildDeckCardHtml(deck, stats, showFolderHint) {
    const deckId = getDeckId(deck);
    const title = getDeckTitle(deck);
    const folderPath = getDeckFolderPath(deck);
    const custom = isCustomDeck(deck);
    const solidCount = getSolidCount(stats);

    return (
      '<div class="deck-card" role="button" tabindex="0" data-deck-id="' +
      esc(deckId) +
      '">' +
      '  <div class="deck-card-head">' +
      '    <div class="deck-meta">' +
      '      <div class="deck-name">' +
      esc(title) +
      "</div>" +
      (showFolderHint && folderPath
        ? '<div class="deck-folder-hint">📂 ' + esc(folderPath) + "</div>"
        : "") +
      '      <div class="deck-sub">' +
      stats.tracked +
      "/" +
      stats.total +
      " từ (" +
      stats.progressPct +
      "%)" +
      (solidCount > 0
        ? " · Vững: " + formatPct(solidCount, stats.total)
        : "") +
      (stats.isLoaded
        ? ""
        : ' <span class="sync-hint" title="Đang dùng số liệu tóm tắt">·</span>') +
      "</div>" +
      "    </div>" +
      '    <div class="card-badges">' +
      (stats.due > 0
        ? '<span class="badge badge-due">' + stats.due + " cần ôn</span>"
        : stats.newCount > 0
        ? '<span class="badge badge-new">' + stats.newCount + " mới</span>"
        : '<span class="badge badge-ok">Xong</span>') +
      "    </div>" +
      "  </div>" +
      buildProgressBarHtml(stats) +
      '  <div class="deck-card-foot">' +
      '    <div class="mini-lv-row">' +
      buildLegendChipsHtml(stats) +
      "</div>" +
      '    <div class="card-actions">' +
      '      <button type="button" class="btn-chip btn-study" data-action="deck-study" data-deck-id="' +
      esc(deckId) +
      '">Học</button>' +
      '      <button type="button" class="btn-chip btn-progress" data-action="deck-progress" data-deck-id="' +
      esc(deckId) +
      '">Tiến độ</button>' +
      (custom
        ? '<button type="button" class="btn-chip btn-danger" data-action="deck-delete" data-deck-id="' +
          esc(deckId) +
          '">Xóa</button>'
        : "") +
      "    </div>" +
      "  </div>" +
      "</div>"
    );
  }

  function renderLobby() {
    const lobbyEl = document.getElementById("screen-lobby");
    if (!lobbyEl) return;

    const appState = getAppState();
    const settings = (appState && appState.settings) || {};
    const progressMap = (appState && appState.progress) || {};
    const allDecks = getAllDecks();
    const ts = nowSec();
    const srs = getSrs();

    const sortMode = state.sortMode || settings.sortMode || "due_first";
    const sortSelect = document.getElementById("lobby-sort");
    if (sortSelect && sortSelect.value !== sortMode) {
      sortSelect.value = sortMode;
    }

    const searchClearBtn = document.getElementById("btn-lobby-search-clear");
    if (searchClearBtn) {
      searchClearBtn.classList.toggle("hidden", !state.searchQuery);
    }

    const dueOnlyEl = document.getElementById("lobby-due-only");
    if (dueOnlyEl && dueOnlyEl.checked !== state.dueOnly) {
      dueOnlyEl.checked = state.dueOnly;
    }

    const globalStats = getGlobalStats(progressMap, allDecks, ts);
    const curFolderDecks = state.currentPath
      ? getDecksInFolder(state.currentPath, allDecks)
      : [];
    const curFolderStats = state.currentPath
      ? getFolderStats(curFolderDecks, progressMap, allDecks, ts)
      : null;

    renderGlobalKpis(globalStats, curFolderStats);
    renderBreadcrumb();

    const foldersSection = document.getElementById("lobby-folders-section");
    const foldersGrid = document.getElementById("lobby-folders-grid");
    const decksSection = document.getElementById("lobby-decks-section");
    const decksHeading = document.getElementById("lobby-decks-heading");
    const decksGrid = document.getElementById("lobby-decks-grid");
    const emptyBox = document.getElementById("lobby-empty");

    if (!foldersGrid || !decksGrid) return;

    const query = normalizeTextKey(state.searchQuery);
    let folderItems = [];
    let deckItems = [];

    if (query) {
      deckItems = allDecks
        .filter((d) => {
          const hay = normalizeTextKey(
            getDeckTitle(d) + " " + getDeckFolderPath(d) + " " + getDeckId(d)
          );
          return hay.includes(query);
        })
        .map((deck) => ({
          deck,
          id: getDeckId(deck),
          name: getDeckTitle(deck),
          stats: getDeckStats(deck, progressMap, allDecks, ts),
        }));

      if (state.dueOnly) {
        deckItems = deckItems.filter((it) => it.stats.due > 0);
      }

      if (decksHeading) {
        decksHeading.textContent = "Kết quả tìm kiếm (" + deckItems.length + ")";
      }
    } else {
      const { folders, directDecks } = collectFolderChildrenAndDecks(
        allDecks,
        state.currentPath
      );

      folderItems = folders.map((f) => ({
        folder: f,
        name: f.name,
        stats: getFolderStats(f.decks, progressMap, allDecks, ts),
      }));
      if (state.dueOnly) {
        folderItems = folderItems.filter((it) => it.stats.due > 0);
      }
      folderItems.sort((a, b) => naturalCompare(a.name, b.name));

      deckItems = directDecks.map((deck) => ({
        deck,
        id: getDeckId(deck),
        name: getDeckTitle(deck),
        stats: getDeckStats(deck, progressMap, allDecks, ts),
      }));
      if (state.dueOnly) {
        deckItems = deckItems.filter((it) => it.stats.due > 0);
      }

      if (decksHeading) {
        decksHeading.textContent =
          (state.currentPath ? state.currentPath + " — " : "") +
          "Bài học (" +
          deckItems.length +
          ")";
      }
    }

    const sortedDecks =
      srs && typeof srs.sortDecks === "function"
        ? srs.sortDecks(deckItems, sortMode)
        : deckItems;

    if (folderItems.length > 0) {
      foldersSection && foldersSection.classList.remove("hidden");
      foldersGrid.innerHTML = folderItems
        .map((it) => buildFolderCardHtml(it.folder, it.stats))
        .join("");
    } else {
      foldersSection && foldersSection.classList.add("hidden");
      foldersGrid.innerHTML = "";
    }

    if (sortedDecks.length > 0) {
      decksSection && decksSection.classList.remove("hidden");
      decksGrid.innerHTML = sortedDecks
        .map((it) => buildDeckCardHtml(it.deck, it.stats, Boolean(query)))
        .join("");
    } else {
      decksSection && decksSection.classList.add("hidden");
      decksGrid.innerHTML = "";
    }

    if (emptyBox) {
      const isEmpty = folderItems.length === 0 && sortedDecks.length === 0;
      emptyBox.classList.toggle("hidden", !isEmpty);
      if (isEmpty) {
        if (query) {
          emptyBox.textContent =
            'Không tìm thấy bài học phù hợp với "' + state.searchQuery + '".';
        } else if (state.dueOnly) {
          emptyBox.textContent = "Hiện không có bài học nào đến hạn ôn.";
        } else {
          emptyBox.textContent = "Chưa có bài học nào trong thư mục này.";
        }
      }
    }
  }

  // ===== HÀNH ĐỘNG MỞ THƯ MỤC / VÀO BÀI HỌC / XÓA =====
  function openFolder(folderPath) {
    state.currentPath = normalizeFolderPath(folderPath);
    renderLobby();
    window.scrollTo(0, 0);
  }

  function goUp() {
    if (!state.currentPath) return;
    const idx = state.currentPath.lastIndexOf("/");
    state.currentPath = idx >= 0 ? state.currentPath.slice(0, idx) : "";
    renderLobby();
  }

  function getDecksInFolder(folderPath, allDecks) {
    const base = normalizeFolderPath(folderPath);
    const list = Array.isArray(allDecks) ? allDecks : getAllDecks();
    if (!base) return list;
    const prefix = base + "/";
    return list.filter((d) => {
      const fp = getDeckFolderPath(d);
      return fp === base || fp.startsWith(prefix);
    });
  }

  function startDeckQuiz(deckId) {
    const deckMeta = findDeckMeta(deckId);
    if (!deckMeta) {
      getUi() && getUi().toast("Không tìm thấy bài học.", "error");
      return;
    }
    if (App.quiz) {
      if (typeof App.quiz.startDeck === "function") {
        App.quiz.startDeck(deckId, deckMeta);
        return;
      }
      if (typeof App.quiz.start === "function") {
        App.quiz.start({ type: "deck", deckId, deck: deckMeta });
        return;
      }
    }
    getUi() && getUi().toast("Module làm bài chưa sẵn sàng.", "error");
  }

  function startFolderQuiz(folderPath, onlyDue) {
    const allDecks = getAllDecks();
    const decks = getDecksInFolder(folderPath, allDecks);
    if (decks.length === 0) {
      getUi() && getUi().toast("Thư mục này chưa có bài học.", "info");
      return;
    }
    if (App.quiz) {
      if (onlyDue && typeof App.quiz.startFolderDue === "function") {
        App.quiz.startFolderDue(folderPath, decks);
        return;
      }
      if (typeof App.quiz.startFolder === "function") {
        App.quiz.startFolder(folderPath, decks, { onlyDue: Boolean(onlyDue) });
        return;
      }
      if (typeof App.quiz.start === "function") {
        App.quiz.start({
          type: "folder",
          path: folderPath,
          decks,
          onlyDue: Boolean(onlyDue),
        });
        return;
      }
    }
    getUi() && getUi().toast("Module ôn thư mục chưa sẵn sàng.", "error");
  }

  function startGlobalDueQuiz() {
    const allDecks = getAllDecks();
    if (App.quiz) {
      if (typeof App.quiz.startGlobalDue === "function") {
        App.quiz.startGlobalDue(allDecks);
        return;
      }
      if (typeof App.quiz.startDueAll === "function") {
        App.quiz.startDueAll(allDecks);
        return;
      }
      if (typeof App.quiz.startFolder === "function") {
        App.quiz.startFolder("", allDecks, { onlyDue: true });
        return;
      }
      if (typeof App.quiz.start === "function") {
        App.quiz.start({ type: "due_all", decks: allDecks, onlyDue: true });
        return;
      }
    }
    getUi() && getUi().toast("Module ôn đến hạn chưa sẵn sàng.", "error");
  }

  function deleteCustomDeck(deckId) {
    if (!window.confirm("Xóa bài học tự nhập này khỏi thiết bị?")) return;
    let deleted = false;
    if (App.data && typeof App.data.deleteCustomDeck === "function") {
      deleted = App.data.deleteCustomDeck(deckId);
    } else {
      const st = getStorage();
      const appState = getAppState();
      const ck = cleanDeckKey(deckId);
      appState.customDecks = (appState.customDecks || []).filter(
        (d) => cleanDeckKey(getDeckId(d)) !== ck
      );
      if (st && typeof st.saveState === "function") st.saveState(appState);
      deleted = true;
    }
    invalidateLoadedCards(deckId);
    renderLobby();
    if (deleted) getUi() && getUi().toast("Đã xóa bài học.", "info");
  }

  // ===== MÀN HÌNH TIẾN ĐỘ (#screen-progress) =====
  function getEffectiveCardText(deckId, card, wordEdits) {
    let front = card.front || "";
    let back = card.back || "";
    let edited = Boolean(card.isEdited);

    let bestEdit = null;
    if (App.data && typeof App.data.findWordEdit === "function") {
      try {
        bestEdit = App.data.findWordEdit(deckId, card);
      } catch (_err) {
        bestEdit = null;
      }
    } else if (wordEdits && typeof wordEdits === "object") {
      const u = getUtils();
      const makeKey =
        u && typeof u.makeEditKey === "function"
          ? u.makeEditKey
          : (d, k) => String(d || "") + "||" + String(k || "");
      const candidates = [card.key].concat(card.aliases || []);
      candidates.forEach((ck) => {
        const rec = wordEdits[makeKey(deckId, ck)];
        if (
          rec &&
          (!bestEdit || (rec.updated_at || 0) >= (bestEdit.updated_at || 0))
        ) {
          bestEdit = rec;
        }
      });
    }

    if (bestEdit) {
      if (typeof bestEdit.front === "string" && bestEdit.front.trim()) {
        front = bestEdit.front;
        edited = true;
      }
      if (typeof bestEdit.back === "string" && bestEdit.back.trim()) {
        back = bestEdit.back;
        edited = true;
      }
    }

    const parts = splitFrontFields(front);
    return {
      front,
      back,
      kana: parts.main || card.displayMain || card.kana || "",
      kanji: parts.sub || card.displaySub || card.kanji || "",
      edited,
    };
  }

  function resolveScopeDecks(scope, allDecks) {
    const list = Array.isArray(allDecks) ? allDecks : getAllDecks();
    if (!scope || scope.type === "all") return list;
    if (scope.type === "folder") return getDecksInFolder(scope.path || "", list);
    if (scope.type === "deck") {
      const found = findDeckMeta(scope.deckId, list);
      return found ? [found] : [];
    }
    return list;
  }

  function populateProgressScopeSelect() {
    const sel = document.getElementById("progress-scope");
    if (!sel) return;

    const allDecks = getAllDecks();
    const folders = collectAllFolderPaths(allDecks);
    const opts = ['<option value="all">Tất cả từ vựng</option>'];

    folders.forEach((fp) => {
      opts.push(
        '<option value="folder:' +
          esc(fp) +
          '">📁 ' +
          esc(fp) +
          "</option>"
      );
    });

    const sortedDecks = allDecks
      .slice()
      .sort((a, b) => naturalCompare(getDeckId(a), getDeckId(b)));
    sortedDecks.forEach((d) => {
      const id = getDeckId(d);
      const fp = getDeckFolderPath(d);
      const label = (fp ? fp + " / " : "") + getDeckTitle(d);
      opts.push(
        '<option value="deck:' + esc(id) + '">📄 ' + esc(label) + "</option>"
      );
    });

    sel.innerHTML = opts.join("");

    const s = state.progressScope || { type: "all" };
    if (s.type === "folder" && s.path) sel.value = "folder:" + s.path;
    else if (s.type === "deck" && s.deckId) sel.value = "deck:" + s.deckId;
    else sel.value = "all";
  }

  function rebuildProgressItemsFromCache() {
    const allDecks = getAllDecks();
    const appState = getAppState();
    const progressMap = (appState && appState.progress) || {};
    const wordEdits = (appState && appState.wordEdits) || {};
    const srs = getSrs();
    const targetDecks = resolveScopeDecks(state.progressScope, allDecks);

    const items = [];
    targetDecks.forEach((deck) => {
      const deckId = getDeckId(deck);
      const deckName = getDeckTitle(deck);
      const cards = getCachedCards(deck);
      if (!cards || cards.length === 0) return;

      const { cardsMap, matchedKeys } = srs.getMergedDeckProgressInfo(
        deckId,
        progressMap,
        allDecks
      );
      const seenKeys = new Set();

      cards.forEach((card) => {
        const cKeys = srs.getCardKeys(card);
        const primaryKey = cKeys[0] || card.key;
        if (!primaryKey || seenKeys.has(primaryKey)) return;
        seenKeys.add(primaryKey);

        const entry =
          srs.resolveCardEntryFromMap(cardsMap, card) || srs.makeEmptyEntry();
        const text = getEffectiveCardText(deckId, card, wordEdits);

        items.push({
          deckId,
          deckName,
          cardKey: primaryKey,
          card,
          front: text.front,
          kana: text.kana,
          kanji: text.kanji,
          back: text.back,
          note: card.note || "",
          edited: text.edited,
          progress: entry,
          matchedKeys,
        });
      });
    });

    state.progressItems = items;
  }

  async function loadScopeData(scope) {
    const token = state.progressLoadToken + 1;
    state.progressLoadToken = token;
    state.progressLoading = true;
    renderProgress();

    const allDecks = getAllDecks();
    const targetDecks = resolveScopeDecks(scope, allDecks);

    try {
      let cursor = 0;
      const worker = async () => {
        while (cursor < targetDecks.length) {
          if (token !== state.progressLoadToken) return;
          const idx = cursor;
          cursor += 1;
          await loadDeckCards(targetDecks[idx], { allDecks });
        }
      };

      const workers = [];
      const count = Math.min(
        PRELOAD_CONCURRENCY,
        Math.max(1, targetDecks.length)
      );
      for (let i = 0; i < count; i += 1) {
        workers.push(worker());
      }
      await Promise.all(workers);

      if (token !== state.progressLoadToken) return;
      rebuildProgressItemsFromCache();
    } finally {
      if (token === state.progressLoadToken) {
        state.progressLoading = false;
        renderProgress();
        const lobbyEl = document.getElementById("screen-lobby");
        if (lobbyEl && !lobbyEl.classList.contains("hidden")) {
          renderLobby();
        }
      }
    }
  }

  function openProgress(scopeInput) {
    state.progressReturnPath = state.currentPath;
    state.progressStatusFilter = "all";
    state.progressLevelFilter = "all";
    state.progressSearch = "";
    state.progressPageLimit = PROGRESS_PAGE_SIZE;

    const searchInput = document.getElementById("progress-search");
    if (searchInput) searchInput.value = "";
    const statusSel = document.getElementById("progress-status");
    if (statusSel) statusSel.value = "all";

    let scope = { type: "all", path: "", deckId: "", title: "Tất cả từ vựng" };
    if (scopeInput && typeof scopeInput === "object") {
      scope = Object.assign({}, scope, scopeInput);
    } else if (typeof scopeInput === "string" && scopeInput) {
      const asDeck = findDeckMeta(scopeInput);
      if (asDeck) {
        scope = {
          type: "deck",
          deckId: getDeckId(asDeck),
          path: getDeckFolderPath(asDeck),
          title: getDeckTitle(asDeck),
        };
      } else {
        scope = {
          type: "folder",
          path: normalizeFolderPath(scopeInput),
          deckId: "",
          title: normalizeFolderPath(scopeInput),
        };
      }
    }

    state.progressScope = scope;
    state.progressItems = [];

    populateProgressScopeSelect();

    const ui = getUi();
    if (ui && typeof ui.showScreen === "function") {
      ui.showScreen("screen-progress");
    }

    loadScopeData(scope);
  }

  function closeProgress() {
    state.progressLoadToken += 1;
    state.progressLoading = false;
    state.currentPath = state.progressReturnPath;
    const ui = getUi();
    if (ui && typeof ui.showScreen === "function") {
      ui.showScreen("screen-lobby");
    }
    renderLobby();
  }

  function getFilteredProgressItems() {
    const query = normalizeTextKey(state.progressSearch);
    const statusFilter = state.progressStatusFilter || "all";
    const lvFilter = state.progressLevelFilter || "all";
    const ts = nowSec();
    const srs = getSrs();

    let list = state.progressItems.filter((it) => {
      const p = it.progress || {};
      const lv = Number(p.lv) || 0;

      if (statusFilter === "due") {
        if (!(srs && srs.isDue(p, ts))) return false;
      } else if (statusFilter === "new") {
        if (lv !== 0) return false;
      } else if (statusFilter === "learning") {
        if (lv < 1 || lv > 3) return false;
      } else if (statusFilter === "known") {
        if (lv !== 5 && lv !== 6) return false;
      } else if (statusFilter === "mastered") {
        if (lv < 8) return false;
      }

      if (lvFilter === "due") {
        if (!(srs && srs.isDue(p, ts))) return false;
      } else if (lvFilter === "hard") {
        if (!p.hard) return false;
      } else if (lvFilter !== "all") {
        if (String(lv) !== String(lvFilter)) return false;
      }

      if (query) {
        const hay = normalizeTextKey(
          it.front + " " + it.back + " " + it.note + " " + it.deckName
        );
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    const sortMode = state.progressSort || "due_first";
    list = list.slice();
    list.sort((a, b) => {
      const pa = a.progress || {};
      const pb = b.progress || {};
      if (sortMode === "lv_asc") {
        if ((pa.lv || 0) !== (pb.lv || 0)) return (pa.lv || 0) - (pb.lv || 0);
        return naturalCompare(a.kana || a.front, b.kana || b.front);
      }
      if (sortMode === "lv_desc") {
        if ((pa.lv || 0) !== (pb.lv || 0)) return (pb.lv || 0) - (pa.lv || 0);
        return naturalCompare(a.kana || a.front, b.kana || b.front);
      }
      if (sortMode === "wrong_desc") {
        if ((pb.wrongCount || 0) !== (pa.wrongCount || 0)) {
          return (pb.wrongCount || 0) - (pa.wrongCount || 0);
        }
        return (pb.lapses || 0) - (pa.lapses || 0);
      }
      if (sortMode === "alpha") {
        return naturalCompare(a.kana || a.front, b.kana || b.front);
      }
      const aDue = srs && srs.isDue(pa, ts) ? 1 : 0;
      const bDue = srs && srs.isDue(pb, ts) ? 1 : 0;
      if (bDue !== aDue) return bDue - aDue;
      if ((pa.lv || 0) > 0 && (pb.lv || 0) > 0 && pa.due !== pb.due) {
        return pa.due - pb.due;
      }
      if ((pa.lv || 0) !== (pb.lv || 0)) return (pa.lv || 0) - (pb.lv || 0);
      return naturalCompare(a.kana || a.front, b.kana || b.front);
    });

    return list;
  }

  function getManualStepOptions() {
    const srs = getSrs();
    if (srs && typeof srs.getStepOptions === "function") {
      return srs.getStepOptions();
    }
    return getLevels().map((lv) => ({
      value: lv + ":0",
      lv,
      rep: 0,
      label: "Lv" + lv,
    }));
  }

  function renderProgress() {
    const screen = document.getElementById("screen-progress");
    if (!screen) return;

    const allDecks = getAllDecks();
    const targetDecks = resolveScopeDecks(state.progressScope, allDecks);
    const appState = getAppState();
    const progressMap = (appState && appState.progress) || {};
    const ts = nowSec();
    const srs = getSrs();

    const searchClearBtn = document.getElementById("btn-progress-search-clear");
    if (searchClearBtn) {
      searchClearBtn.classList.toggle("hidden", !state.progressSearch);
    }

    const loadingEl = document.getElementById("progress-loading");
    if (loadingEl) {
      loadingEl.classList.toggle("hidden", !state.progressLoading);
    }

    const scopeStats = getFolderStats(targetDecks, progressMap, allDecks, ts);
    const solidCount = getSolidCount(scopeStats);
    const summaryEl = document.getElementById("progress-summary");
    if (summaryEl) {
      summaryEl.innerHTML =
        '<div class="progress-summary-top">' +
        "<span>" +
        scopeStats.tracked +
        "/" +
        scopeStats.total +
        " từ đã học (" +
        scopeStats.progressPct +
        "%)</span>" +
        "<span>Cần ôn: <strong>" +
        scopeStats.due +
        "</strong> · Vững (Lv8–10): <strong>" +
        formatPct(solidCount, scopeStats.total) +
        "</strong></span>" +
        "</div>" +
        buildProgressBarHtml(scopeStats, "srs-bar-lg");
    }

    const pillsEl = document.getElementById("progress-level-pills");
    if (pillsEl) {
      const countsByLv = {};
      let dueCnt = 0;
      let hardCnt = 0;
      getLevels().forEach((lv) => {
        countsByLv[lv] = 0;
      });
      state.progressItems.forEach((it) => {
        const p = it.progress || {};
        const lv = Number(p.lv) || 0;
        countsByLv[lv] = (countsByLv[lv] || 0) + 1;
        if (srs && srs.isDue(p, ts)) dueCnt += 1;
        if (p.hard) hardCnt += 1;
      });

      const makePill = (val, label, cnt, color) => {
        const active = String(state.progressLevelFilter) === String(val);
        const style =
          color && !active
            ? ' style="border-color:' +
              esc(color) +
              ";color:" +
              esc(color) +
              ';"'
            : "";
        return (
          '<button type="button" class="filter-chip' +
          (active ? " active" : "") +
          '" data-lv-filter="' +
          esc(val) +
          '"' +
          style +
          ">" +
          esc(label) +
          ' <span class="chip-count">' +
          cnt +
          "</span></button>"
        );
      };

      const pills = [
        makePill("all", "Tất cả", state.progressItems.length),
        makePill("due", "Đến hạn", dueCnt, "#f59e0b"),
        makePill("hard", "Khó", hardCnt, "#ef4444"),
      ];
      getLevels().forEach((lv) => {
        const m = getLevelMeta(lv);
        pills.push(
          makePill(String(lv), m.shortLabel, countsByLv[lv] || 0, m.color)
        );
      });
      pillsEl.innerHTML = pills.join("");
    }

    const listEl = document.getElementById("progress-list");
    const moreWrap = document.getElementById("progress-more-wrap");
    const moreBtn = document.getElementById("btn-progress-more");
    if (!listEl) return;

    if (state.progressLoading && state.progressItems.length === 0) {
      listEl.innerHTML = '<div class="empty-box">Đang tải danh sách từ...</div>';
      moreWrap && moreWrap.classList.add("hidden");
      setTextIfExists("progress-result-count", "Đang tải...");
      return;
    }

    const filtered = getFilteredProgressItems();
    setTextIfExists("progress-result-count", filtered.length + " từ");

    if (filtered.length === 0) {
      listEl.innerHTML =
        '<div class="empty-box">Không có từ vựng nào khớp bộ lọc.</div>';
      moreWrap && moreWrap.classList.add("hidden");
      return;
    }

    const slice = filtered.slice(0, state.progressPageLimit);
    const stepOptions = getManualStepOptions();

    const rows = slice.map((it) => {
      const p = it.progress || {};
      const curLv = Number(p.lv) || 0;
      const curRep =
        srs && typeof srs.normalizeSubstepRep === "function"
          ? srs.normalizeSubstepRep(curLv, p.rep)
          : 0;
      const curStepVal = curLv + ":" + curRep;
      const lvMeta = getLevelMeta(curLv, curRep);
      const dueText =
        srs && typeof srs.formatDueStatus === "function"
          ? srs.formatDueStatus(p, ts)
          : "";

      const optsHtml = stepOptions
        .map(
          (opt) =>
            '<option value="' +
            esc(opt.value) +
            '"' +
            (opt.value === curStepVal ? " selected" : "") +
            ">" +
            esc(opt.label) +
            "</option>"
        )
        .join("");

      return (
        '<div class="word-row" data-deck-id="' +
        esc(it.deckId) +
        '" data-card-key="' +
        esc(it.cardKey) +
        '">' +
        '  <div class="word-row-main">' +
        '    <div class="word-row-top">' +
        '      <span class="word-kana">' +
        esc(it.kana || it.front) +
        "</span>" +
        (it.kanji
          ? '<span class="word-kanji">' + esc(it.kanji) + "</span>"
          : "") +
        '      <span class="word-lv-badge" style="color:' +
        esc(lvMeta.color) +
        ";background:" +
        esc(lvMeta.bg) +
        ';">' +
        esc(lvMeta.badge) +
        "</span>" +
        (it.edited ? '<span class="badge badge-edited">Đã sửa</span>' : "") +
        "    </div>" +
        '    <div class="word-back">' +
        esc(it.back) +
        "</div>" +
        '    <div class="word-meta">' +
        (state.progressScope.type !== "deck"
          ? '<span class="word-deck-tag">' + esc(it.deckName) + "</span>"
          : "") +
        "<span>" +
        esc(dueText) +
        "</span>" +
        (p.okCount || p.wrongCount
          ? "<span>Đúng " +
            (p.okCount || 0) +
            " · Sai " +
            (p.wrongCount || 0) +
            "</span>"
          : "") +
        "    </div>" +
        "  </div>" +
        '  <div class="word-row-actions">' +
        '    <button type="button" class="icon-btn" data-action="word-audio" title="Nghe phát âm">🔊</button>' +
        '    <button type="button" class="icon-btn" data-action="word-edit" title="Sửa từ">✏️</button>' +
        '    <select class="lv-select" data-action="word-level" title="Đổi nấc SRS">' +
        optsHtml +
        "</select>" +
        "  </div>" +
        "</div>"
      );
    });

    listEl.innerHTML = rows.join("");

    const remain = filtered.length - slice.length;
    if (moreWrap && moreBtn) {
      if (remain > 0) {
        moreWrap.classList.remove("hidden");
        moreBtn.textContent =
          "Xem thêm " +
          Math.min(remain, PROGRESS_PAGE_SIZE) +
          " từ (còn " +
          remain +
          ")";
      } else {
        moreWrap.classList.add("hidden");
      }
    }
  }

  function findProgressItem(deckId, cardKey) {
    const ck = cleanDeckKey(deckId);
    for (let i = 0; i < state.progressItems.length; i += 1) {
      const it = state.progressItems[i];
      if (cleanDeckKey(it.deckId) === ck && it.cardKey === cardKey) {
        return it;
      }
    }
    return null;
  }

  function updateCardManualLevel(deckId, cardKey, rawStepVal) {
    const srs = getSrs();
    const st = getStorage();
    const item = findProgressItem(deckId, cardKey);
    const curEntry = item ? item.progress : srs.makeEmptyEntry();

    const parts = String(rawStepVal || "0:0").split(":");
    const targetLv = Number(parts[0]) || 0;
    const targetRep = parts.length > 1 ? Number(parts[1]) || 0 : 0;

    const nextEntry = srs.setManualLevel(curEntry, targetLv, {
      rep: targetRep,
      nowSec: nowSec(),
    });

    if (App.data && typeof App.data.setCardProgress === "function") {
      App.data.setCardProgress(
        deckId,
        item ? item.card : cardKey,
        nextEntry,
        { source: "progress-manual" }
      );
    } else {
      const appState = getAppState();
      if (!appState.progress || typeof appState.progress !== "object") {
        appState.progress = {};
      }
      if (!appState.progress[deckId]) appState.progress[deckId] = {};
      appState.progress[deckId][cardKey] = nextEntry;
      if (st && typeof st.markDeckDirty === "function") {
        st.markDeckDirty(deckId);
      }
      if (st && typeof st.saveState === "function") {
        st.saveState(appState);
      }
      window.dispatchEvent(
        new CustomEvent("app:progress-changed", {
          detail: { source: "progress-manual", deckId, cardKey },
        })
      );
    }

    if (item) item.progress = nextEntry;
    renderProgress();
    getUi() &&
      getUi().toast(
        "Đã chuyển sang " + srs.formatLevelBadge(nextEntry) + ".",
        "info"
      );
  }

  function startFilteredProgressQuiz() {
    const filtered = getFilteredProgressItems();
    if (filtered.length === 0) {
      getUi() && getUi().toast("Không có từ nào trong danh sách để ôn.", "info");
      return;
    }
    const payload = filtered.map((it) => ({
      deckId: it.deckId,
      card: it.card,
      progress: it.progress,
    }));

    if (App.quiz) {
      if (typeof App.quiz.startFiltered === "function") {
        App.quiz.startFiltered(payload, state.progressScope.title);
        return;
      }
      if (typeof App.quiz.startCards === "function") {
        App.quiz.startCards(payload, { title: state.progressScope.title });
        return;
      }
      if (typeof App.quiz.startCustom === "function") {
        App.quiz.startCustom(payload, state.progressScope.title);
        return;
      }
      if (typeof App.quiz.start === "function") {
        App.quiz.start({
          type: "custom",
          items: payload,
          title: state.progressScope.title || "Ôn danh sách lọc",
        });
        return;
      }
    }
    getUi() && getUi().toast("Module ôn danh sách chưa sẵn sàng.", "info");
  }

  function playWordAudio(item) {
    if (!item) return;
    const text = item.kana || item.front || "";
    if (App.audio) {
      if (typeof App.audio.playText === "function") {
        App.audio.playText(text, "ja-JP");
        return;
      }
      if (typeof App.audio.speak === "function") {
        App.audio.speak(text);
        return;
      }
    }
    if ("speechSynthesis" in window && text) {
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(text);
        utt.lang = "ja-JP";
        window.speechSynthesis.speak(utt);
      } catch (_err) {
        // Bỏ qua lỗi TTS trình duyệt
      }
    }
  }

  function openWordEditor(item) {
    if (!item) return;
    if (App.edit && typeof App.edit.open === "function") {
      App.edit.open({
        deckId: item.deckId,
        cardKey: item.cardKey,
        card: item.card,
        front: item.front,
        back: item.back,
        onSaved: () => {
          rebuildProgressItemsFromCache();
          renderProgress();
        },
      });
      return;
    }
    if (App.audio && typeof App.audio.openEditModal === "function") {
      App.audio.openEditModal(item.deckId, item.card);
      return;
    }
    getUi() && getUi().toast("Hộp thoại sửa từ chưa sẵn sàng.", "info");
  }

  // ===== LÀM TƯƠI & SỰ KIỆN ĐỒNG BỘ / RELOAD =====
  function refreshVisibleScreen() {
    const progEl = document.getElementById("screen-progress");
    const lobbyEl = document.getElementById("screen-lobby");

    if (progEl && !progEl.classList.contains("hidden")) {
      rebuildProgressItemsFromCache();
      renderProgress();
    }
    if (lobbyEl && !lobbyEl.classList.contains("hidden")) {
      renderLobby();
    }
  }

  function handleExternalStateChange(reason) {
    const st = getStorage();
    if (
      reason === "storage" ||
      reason === "pageshow" ||
      reason === "visibility"
    ) {
      if (st && typeof st.loadState === "function") {
        st.loadState();
      }
    }
    if (
      (reason === "sync" || reason === "card-edited" || reason === "data") &&
      App.data &&
      typeof App.data.refreshAllLoadedEdits === "function"
    ) {
      App.data.refreshAllLoadedEdits();
    }
    if (reason === "decks-changed") {
      populateProgressScopeSelect();
    }
    refreshVisibleScreen();
    scheduleBackgroundPreload(80);
  }

  // ===== GẮN SỰ KIỆN DOM =====
  function bindEvents() {
    const lobbyEl = document.getElementById("screen-lobby");
    if (lobbyEl && lobbyEl.dataset.lobbyBound !== "1") {
      lobbyEl.dataset.lobbyBound = "1";

      lobbyEl.addEventListener("click", (e) => {
        const crumbBtn = e.target.closest("[data-crumb-path]");
        if (crumbBtn) {
          e.stopPropagation();
          openFolder(crumbBtn.getAttribute("data-crumb-path") || "");
          return;
        }

        const actionBtn = e.target.closest("[data-action]");
        if (actionBtn) {
          e.stopPropagation();
          const action = actionBtn.getAttribute("data-action");
          const fPath = actionBtn.getAttribute("data-folder-path") || "";
          const dId = actionBtn.getAttribute("data-deck-id") || "";
          if (action === "go-up") openFolder(fPath);
          else if (action === "folder-study") startFolderQuiz(fPath, false);
          else if (action === "folder-progress") {
            openProgress({
              type: "folder",
              path: fPath,
              title: fPath || "Thư mục",
            });
          } else if (action === "deck-study") startDeckQuiz(dId);
          else if (action === "deck-progress") openProgress(dId);
          else if (action === "deck-delete") deleteCustomDeck(dId);
          return;
        }

        // Nút con hoặc input bên trong card không được kích hoạt mở card
        if (e.target.closest("button, a, input, select, textarea, label")) {
          return;
        }

        const folderCard = e.target.closest(".folder-card[data-folder-path]");
        if (folderCard) {
          openFolder(folderCard.getAttribute("data-folder-path") || "");
          return;
        }

        const deckCard = e.target.closest(".deck-card[data-deck-id]");
        if (deckCard) {
          startDeckQuiz(deckCard.getAttribute("data-deck-id") || "");
        }
      });

      lobbyEl.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        const target = e.target;
        if (!target || target.matches("button, a, input, select, textarea")) {
          return;
        }
        if (target.classList.contains("folder-card")) {
          e.preventDefault();
          openFolder(target.getAttribute("data-folder-path") || "");
        } else if (target.classList.contains("deck-card")) {
          e.preventDefault();
          startDeckQuiz(target.getAttribute("data-deck-id") || "");
        }
      });
    }

    const bindClick = (id, fn) => {
      const el = document.getElementById(id);
      if (el && el.dataset.lobbyBound !== "1") {
        el.dataset.lobbyBound = "1";
        el.addEventListener("click", fn);
      }
    };

    bindClick("btn-review-global-due", () => startGlobalDueQuiz());
    bindClick("btn-review-folder", () => {
      if (state.currentPath) startFolderQuiz(state.currentPath, false);
    });
    bindClick("btn-review-folder-due", () => {
      if (state.currentPath) startFolderQuiz(state.currentPath, true);
    });
    bindClick("btn-open-progress", () => {
      openProgress({
        type: "all",
        path: "",
        deckId: "",
        title: "Tất cả từ vựng",
      });
    });

    const searchInput = document.getElementById("lobby-search");
    if (searchInput && searchInput.dataset.lobbyBound !== "1") {
      searchInput.dataset.lobbyBound = "1";
      searchInput.addEventListener("input", () => {
        state.searchQuery = searchInput.value || "";
        renderLobby();
      });
    }
    bindClick("btn-lobby-search-clear", () => {
      state.searchQuery = "";
      if (searchInput) {
        searchInput.value = "";
        searchInput.focus();
      }
      renderLobby();
    });

    const sortSelect = document.getElementById("lobby-sort");
    if (sortSelect && sortSelect.dataset.lobbyBound !== "1") {
      sortSelect.dataset.lobbyBound = "1";
      sortSelect.addEventListener("change", () => {
        state.sortMode = sortSelect.value || "due_first";
        const st = getStorage();
        if (st && typeof st.updateSettings === "function") {
          st.updateSettings({ sortMode: state.sortMode });
        }
        renderLobby();
      });
    }

    const dueOnlyEl = document.getElementById("lobby-due-only");
    if (dueOnlyEl && dueOnlyEl.dataset.lobbyBound !== "1") {
      dueOnlyEl.dataset.lobbyBound = "1";
      dueOnlyEl.addEventListener("change", () => {
        state.dueOnly = Boolean(dueOnlyEl.checked);
        renderLobby();
      });
    }

    // Gắn sự kiện màn Tiến độ
    const progEl = document.getElementById("screen-progress");
    if (progEl && progEl.dataset.progressBound !== "1") {
      progEl.dataset.progressBound = "1";

      progEl.addEventListener("click", (e) => {
        if (e.target.closest("#btn-progress-back")) {
          closeProgress();
          return;
        }
        if (e.target.closest("#btn-progress-quiz-filtered")) {
          startFilteredProgressQuiz();
          return;
        }
        if (e.target.closest("#btn-progress-more")) {
          state.progressPageLimit += PROGRESS_PAGE_SIZE;
          renderProgress();
          return;
        }
        if (e.target.closest("#btn-progress-search-clear")) {
          state.progressSearch = "";
          state.progressPageLimit = PROGRESS_PAGE_SIZE;
          const inp = document.getElementById("progress-search");
          if (inp) {
            inp.value = "";
            inp.focus();
          }
          renderProgress();
          return;
        }

        const lvChip = e.target.closest("[data-lv-filter]");
        if (lvChip) {
          state.progressLevelFilter =
            lvChip.getAttribute("data-lv-filter") || "all";
          // Tránh giao cắt vô nghĩa giữa dropdown trạng thái và pill mức SRS
          if (state.progressLevelFilter !== "all") {
            state.progressStatusFilter = "all";
            const stSel = document.getElementById("progress-status");
            if (stSel) stSel.value = "all";
          }
          state.progressPageLimit = PROGRESS_PAGE_SIZE;
          renderProgress();
          return;
        }

        const actionBtn = e.target.closest("[data-action]");
        if (!actionBtn) return;
        const action = actionBtn.getAttribute("data-action");
        const row = actionBtn.closest(".word-row");
        if (!row) return;
        const item = findProgressItem(
          row.getAttribute("data-deck-id") || "",
          row.getAttribute("data-card-key") || ""
        );
        if (action === "word-audio") playWordAudio(item);
        else if (action === "word-edit") openWordEditor(item);
      });

      progEl.addEventListener("change", (e) => {
        const target = e.target;
        if (!target) return;

        if (target.matches("[data-action='word-level']")) {
          const row = target.closest(".word-row");
          if (!row) return;
          updateCardManualLevel(
            row.getAttribute("data-deck-id") || "",
            row.getAttribute("data-card-key") || "",
            target.value
          );
          return;
        }

        if (target.id === "progress-scope") {
          const val = target.value || "all";
          let nextScope = {
            type: "all",
            path: "",
            deckId: "",
            title: "Tất cả từ vựng",
          };
          if (val.startsWith("folder:")) {
            const p = val.slice("folder:".length);
            nextScope = { type: "folder", path: p, deckId: "", title: p };
          } else if (val.startsWith("deck:")) {
            const dId = val.slice("deck:".length);
            const meta = findDeckMeta(dId);
            nextScope = {
              type: "deck",
              deckId: meta ? getDeckId(meta) : dId,
              path: meta ? getDeckFolderPath(meta) : "",
              title: meta ? getDeckTitle(meta) : dId,
            };
          }
          state.progressScope = nextScope;
          state.progressPageLimit = PROGRESS_PAGE_SIZE;
          loadScopeData(nextScope);
          return;
        }

        if (target.id === "progress-status") {
          state.progressStatusFilter = target.value || "all";
          if (state.progressStatusFilter !== "all") {
            state.progressLevelFilter = "all";
          }
          state.progressPageLimit = PROGRESS_PAGE_SIZE;
          renderProgress();
          return;
        }

        if (target.id === "progress-sort") {
          state.progressSort = target.value || "due_first";
          renderProgress();
        }
      });

      const progSearch = document.getElementById("progress-search");
      if (progSearch) {
        progSearch.addEventListener("input", () => {
          state.progressSearch = progSearch.value || "";
          state.progressPageLimit = PROGRESS_PAGE_SIZE;
          renderProgress();
        });
      }
    }

    if (!state.initialized) {
      window.addEventListener("app:progress-changed", () =>
        handleExternalStateChange("progress")
      );
      window.addEventListener("app:sync-done", () =>
        handleExternalStateChange("sync")
      );
      window.addEventListener("app:data-synced", () =>
        handleExternalStateChange("sync")
      );
      window.addEventListener("app:card-edited", () =>
        handleExternalStateChange("card-edited")
      );
      window.addEventListener("app:decks-changed", () =>
        handleExternalStateChange("decks-changed")
      );
      window.addEventListener("app:data-updated", () =>
        handleExternalStateChange("data")
      );
      window.addEventListener("pageshow", () =>
        handleExternalStateChange("pageshow")
      );
      window.addEventListener("storage", (e) => {
        const key =
          (getCfg() && getCfg().STORAGE_KEY) || "knowt_web_srs_state_v1";
        if (!e || e.key === key || e.key === null) {
          handleExternalStateChange("storage");
        }
      });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          handleExternalStateChange("visibility");
        }
      });
    }
  }

  function init() {
    const st = getStorage();
    const appState =
      st && typeof st.getState === "function" ? st.getState() : getAppState();
    if (appState && appState.settings && appState.settings.sortMode) {
      state.sortMode = appState.settings.sortMode;
    }

    bindEvents();
    state.initialized = true;
    renderLobby();
    scheduleBackgroundPreload(60);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    setTimeout(init, 0);
  }

  App.lobby = {
    init,
    render: renderLobby,
    renderLobby,
    refresh: refreshVisibleScreen,
    openFolder,
    goUp,
    getCurrentPath: () => state.currentPath,
    preloadProgressDecks,
    scheduleBackgroundPreload,
    getLoadedCardsMap: () => buildCombinedLoadedCardsMap(getAllDecks()),
    setLoadedCards,
    invalidateLoadedCards,
    buildProgressBarHtml,
    getDeckStats,
    getFolderStats,
    getGlobalStats,
  };

  App.progress = {
    init: bindEvents,
    open: openProgress,
    openProgressScreen: openProgress,
    close: closeProgress,
    refresh: renderProgress,
    loadScopeData,
    setLevelFilter(lv) {
      state.progressLevelFilter = String(lv || "all");
      state.progressPageLimit = PROGRESS_PAGE_SIZE;
      renderProgress();
    },
    setStatusFilter(st) {
      state.progressStatusFilter = String(st || "all");
      state.progressPageLimit = PROGRESS_PAGE_SIZE;
      renderProgress();
    },
    setSearchQuery(q) {
      state.progressSearch = String(q || "");
      state.progressPageLimit = PROGRESS_PAGE_SIZE;
      renderProgress();
    },
    setSortMode(mode) {
      state.progressSort = String(mode || "due_first");
      renderProgress();
    },
  };
})();
