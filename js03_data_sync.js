/*
 * js03_data_sync.js
 * - Chuan hoa DECK_INDEX (tuong thich ca decks_index.js cu lan script Python moi)
 * - Gom cay thu muc cha -> con (vd: nihongo bao gom ca nihongo/back_nihongo)
 * - Fetch & cache JSON bai hoc (tu them tien to data/, encode dung ten tieng Viet co dau)
 * - Detect schema the & anh xa key khop Python find_card_index
 * - Ap dung WORD_EDITS khong bao gio xoa trang front/back
 * - Dong bo 2 chieu Google Sheets (Code.gs) qua Content-Type text/plain tranh CORS preflight
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});
  const utils = App.utils;
  const normalize = App.normalize;

  const LIST_KEYS = ["cards", "items", "words", "data", "flashcards"];

  const _deckCache = new Map(); // deckId -> cards[] da parse
  const _inFlightLoads = new Map(); // deckId -> Promise<cards[]>
  let _syncTimer = null;
  let _isSyncing = false;

  function emit(eventName, detail) {
    try {
      window.dispatchEvent(new CustomEvent(eventName, { detail: detail || {} }));
    } catch (_err) {
      // Bo qua trinh duyet rat cu
    }
  }

  function resolveFetchUrl(rawPath, versionTag) {
    const cleaned = utils.normalizePath(rawPath);
    if (!cleaned) return "";
    if (/^https?:\/\//i.test(cleaned)) {
      return cleaned + (versionTag ? (cleaned.includes("?") ? "&" : "?") + "v=" + encodeURIComponent(versionTag) : "");
    }
    const withData = cleaned.startsWith("data/") ? cleaned : "data/" + cleaned;
    const encoded = withData
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return encoded + (versionTag ? "?v=" + encodeURIComponent(versionTag) : "");
  }

  function normalizeDeckMeta(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.id || "").trim();
    if (!id) return null;

    let groupPath = "";
    if (raw.groupPath !== undefined) {
      groupPath = utils.normalizePath(raw.groupPath);
    } else if (raw.folder !== undefined) {
      groupPath = utils.normalizePath(raw.folder);
    } else if (id.includes("/")) {
      const parts = utils.normalizePath(id).split("/");
      parts.pop();
      groupPath = parts.join("/");
    }

    const name = utils.normalizeText(raw.name || raw.title || id.split("/").pop() || id);
    const groupName =
      typeof raw.group === "string" && raw.group.trim()
        ? raw.group.trim()
        : groupPath
        ? groupPath.replace(/\//g, " / ")
        : "Chung";

    const rawFile = raw.path || raw.file || raw.relPath || (id.endsWith(".json") ? id : id + ".json");
    const updatedAt = utils.toUnixSec(raw.updatedAt || raw.mtime || raw.birthtime || 0);
    const version = String(raw.version || updatedAt || "1");
    const count = Math.max(0, Math.floor(Number(raw.count || raw.cardCount || 0)));

    return {
      id,
      name,
      group: groupName,
      groupPath,
      file: utils.normalizePath(rawFile),
      fetchUrl: resolveFetchUrl(rawFile, version),
      count,
      updatedAt,
      version,
      isCustom: false,
      cards: _deckCache.get(id) || null,
    };
  }

  function getStaticDecks() {
    const idx = window.DECK_INDEX || window.DECKS_INDEX || {};
    const rawList = Array.isArray(idx.decks) ? idx.decks : [];
    const list = [];
    rawList.forEach((item) => {
      const d = normalizeDeckMeta(item);
      if (d) list.push(d);
    });
    return list;
  }

  function getCustomDecksMeta() {
    const st = App.storage.getState();
    return (st.customDecks || []).map((d) => ({
      id: d.id,
      name: d.name,
      group: d.groupPath ? d.groupPath.replace(/\//g, " / ") : "Tự nhập",
      groupPath: d.groupPath || "",
      file: "",
      fetchUrl: "",
      count: Array.isArray(d.cards) ? d.cards.length : 0,
      updatedAt: d.updatedAt || 0,
      version: String(d.updatedAt || "1"),
      isCustom: true,
      cards: parseRawCardsArray(d.id, d.cards || []),
    }));
  }

  function getAllDecks() {
    return getStaticDecks().concat(getCustomDecksMeta());
  }

  function getDeckById(deckId) {
    const target = String(deckId || "").trim();
    if (!target) return null;
    const lower = target.toLowerCase();
    const all = getAllDecks();
    for (let i = 0; i < all.length; i++) {
      if (all[i].id === target) return all[i];
    }
    for (let i = 0; i < all.length; i++) {
      if (all[i].id.toLowerCase() === lower || all[i].name.toLowerCase() === lower) {
        return all[i];
      }
    }
    return null;
  }

  function getChildEntries(parentPath) {
    const parent = utils.normalizePath(parentPath || "");
    const prefix = parent ? parent + "/" : "";
    const all = getAllDecks();
    const folderMap = new Map();
    const directDecks = [];

    all.forEach((deck) => {
      const gp = utils.normalizePath(deck.groupPath || "");
      if (parent) {
        if (gp === parent) {
          directDecks.push(deck);
          return;
        }
        if (gp.startsWith(prefix)) {
          const rest = gp.slice(prefix.length);
          const firstSeg = rest.split("/")[0];
          const childPath = prefix + firstSeg;
          if (!folderMap.has(childPath)) {
            folderMap.set(childPath, {
              path: childPath,
              name: firstSeg,
              decks: [],
            });
          }
          folderMap.get(childPath).decks.push(deck);
        }
      } else {
        if (!gp) {
          directDecks.push(deck);
        } else {
          const firstSeg = gp.split("/")[0];
          if (!folderMap.has(firstSeg)) {
            folderMap.set(firstSeg, {
              path: firstSeg,
              name: firstSeg,
              decks: [],
            });
          }
          folderMap.get(firstSeg).decks.push(deck);
        }
      }
    });

    const folders = Array.from(folderMap.values()).sort((a, b) =>
      utils.naturalCompare(a.name, b.name)
    );
    return { folders, decks: directDecks };
  }

  function getDecksInFolderTree(folderPath) {
    const p = utils.normalizePath(folderPath || "");
    const all = getAllDecks();
    if (!p) return all;
    const prefix = p + "/";
    return all.filter((d) => {
      const gp = utils.normalizePath(d.groupPath || "");
      return gp === p || gp.startsWith(prefix);
    });
  }

  /* ==================== SCHEMA & PARSE THE ==================== */

  function detectCardSchema(card) {
    if (Array.isArray(card)) return "pair_list";
    if (!card || typeof card !== "object") return "unknown";
    if ("hira_kata" in card) return "hira_kata_kanji";
    if ("front" in card || "back" in card) return "front_back";
    if ("term" in card || "definition" in card) return "term_def";
    if ("word" in card || "meaning" in card) return "word_meaning";
    if ("question" in card || "answer" in card) return "question_answer";
    if ("q" in card || "a" in card) return "q_a";
    if ("jp" in card || "vi" in card) return "jp_vi";
    if ("hiragana" in card || "kanji" in card) return "hira_kanji";
    return "unknown";
  }

  function extractRawFrontBack(card, schema) {
    if (schema === "pair_list") {
      return {
        front: utils.normalizeText(card[0] || ""),
        back: utils.normalizeText(card[1] || ""),
        hira: "",
        kanji: "",
        note: "",
      };
    }
    if (!card || typeof card !== "object") {
      return { front: "", back: "", hira: "", kanji: "", note: "" };
    }
    const note = utils.normalizeText(card.note || card.example || card.hint || "");

    if (schema === "hira_kata_kanji") {
      const hira = utils.normalizeText(card.hira_kata || "");
      const kanji = utils.normalizeText(card.kanji || "");
      const front = kanji ? hira + "\n" + kanji : hira;
      const backVal =
        card.meaning !== undefined
          ? card.meaning
          : card.definition !== undefined
          ? card.definition
          : card.back || "";
      return { front, back: utils.normalizeText(backVal), hira, kanji, note };
    }
    if (schema === "hira_kanji") {
      const hira = utils.normalizeText(card.hiragana || "");
      const kanji = utils.normalizeText(card.kanji || "");
      const front = kanji ? hira + "\n" + kanji : hira;
      const back = utils.normalizeText(card.meaning || card.definition || card.back || "");
      return { front, back, hira, kanji, note };
    }
    if (schema === "front_back") {
      return {
        front: utils.normalizeText(card.front || ""),
        back: utils.normalizeText(card.back || ""),
        hira: "",
        kanji: utils.normalizeText(card.kanji || ""),
        note,
      };
    }
    if (schema === "term_def") {
      return {
        front: utils.normalizeText(card.term || ""),
        back: utils.normalizeText(card.definition || ""),
        hira: "",
        kanji: utils.normalizeText(card.kanji || ""),
        note,
      };
    }
    if (schema === "word_meaning") {
      return {
        front: utils.normalizeText(card.word || ""),
        back: utils.normalizeText(card.meaning || ""),
        hira: "",
        kanji: utils.normalizeText(card.kanji || ""),
        note,
      };
    }
    if (schema === "question_answer") {
      return {
        front: utils.normalizeText(card.question || ""),
        back: utils.normalizeText(card.answer || ""),
        hira: "",
        kanji: "",
        note,
      };
    }
    if (schema === "q_a") {
      return {
        front: utils.normalizeText(card.q || ""),
        back: utils.normalizeText(card.a || ""),
        hira: "",
        kanji: "",
        note,
      };
    }
    if (schema === "jp_vi") {
      return {
        front: utils.normalizeText(card.jp || ""),
        back: utils.normalizeText(card.vi || ""),
        hira: "",
        kanji: utils.normalizeText(card.kanji || ""),
        note,
      };
    }

    // Du phong neu JSON dung ten key la: lay 2 truong chuoi dau tien khong phai id
    const strKeys = Object.keys(card).filter(
      (k) => !["id", "key", "card_key", "note", "tag"].includes(k) && typeof card[k] === "string"
    );
    return {
      front: strKeys[0] ? utils.normalizeText(card[strKeys[0]]) : "",
      back: strKeys[1] ? utils.normalizeText(card[strKeys[1]]) : "",
      hira: "",
      kanji: "",
      note,
    };
  }

  function splitDisplayFront(frontText, fallbackKanji) {
    const clean = utils.normalizeText(frontText || "");
    if (!clean) return { main: "", sub: fallbackKanji || "" };
    if (clean.includes("\n")) {
      const lines = clean
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      return {
        main: lines[0] || "",
        sub: lines.slice(1).join(" • ") || fallbackKanji || "",
      };
    }
    return { main: clean, sub: fallbackKanji || "" };
  }

  function extractCardsListFromJson(rawJson) {
    if (Array.isArray(rawJson)) return rawJson;
    if (rawJson && typeof rawJson === "object") {
      for (let i = 0; i < LIST_KEYS.length; i++) {
        if (Array.isArray(rawJson[LIST_KEYS[i]])) return rawJson[LIST_KEYS[i]];
      }
    }
    return [];
  }

  function buildCardAliases(deckCardObj) {
    const set = new Set();
    const add = (v) => {
      const s = String(v || "").trim();
      if (s) set.add(s);
    };
    add(deckCardObj.key);
    add(deckCardObj.explicitId);
    add("idx:" + deckCardObj.index);
    add(String(deckCardObj.index));
    add(deckCardObj.origHira);
    add(deckCardObj.origFront);
    add(utils.normalizeKeyText(deckCardObj.origHira));
    add(utils.normalizeKeyText(deckCardObj.origFront));
    if (deckCardObj.origFront && deckCardObj.origBack) {
      add(deckCardObj.origFront + "||" + deckCardObj.origBack);
      add(deckCardObj.origFront + "::" + deckCardObj.origBack);
    }
    return Array.from(set);
  }

  function applyEditFieldsToCard(card, edit) {
    const front =
      edit && typeof edit.front === "string" && edit.front.trim().length > 0
        ? utils.normalizeText(edit.front)
        : card.origFront;
    const back =
      edit && typeof edit.back === "string" && edit.back.trim().length > 0
        ? utils.normalizeText(edit.back)
        : card.origBack;

    const split = splitDisplayFront(
      front,
      front === card.origFront ? card.origKanji : ""
    );

    card.front = front;
    card.back = back;
    card.displayMain = split.main;
    card.displaySub = split.sub;
    card.speechText = split.main || front;
    card.isEdited = Boolean(
      edit &&
        ((edit.front && edit.front.trim() && utils.normalizeText(edit.front) !== card.origFront) ||
          (edit.back && edit.back.trim() && utils.normalizeText(edit.back) !== card.origBack))
    );
    card.editRecord = edit || null;
  }

  function parseRawCardsArray(deckId, rawList) {
    const rawCount = new Map();
    const intermediates = [];

    (rawList || []).forEach((raw, index) => {
      const schema = detectCardSchema(raw);
      const ex = extractRawFrontBack(raw, schema);
      if (!ex.front && !ex.back) return;

      const explicitId =
        raw && !Array.isArray(raw) && typeof raw === "object"
          ? String(raw.id || raw.key || raw.card_key || "").trim()
          : "";
      const naturalBase = explicitId || ex.hira || ex.front || "idx:" + index;
      const countKey = naturalBase.toLowerCase();
      rawCount.set(countKey, (rawCount.get(countKey) || 0) + 1);

      intermediates.push({
        raw,
        index,
        schema,
        ex,
        explicitId,
        naturalBase,
      });
    });

    const cards = intermediates.map((it) => {
      const dup = (rawCount.get(it.naturalBase.toLowerCase()) || 0) > 1;
      const key = it.explicitId
        ? it.explicitId
        : dup
        ? "idx:" + it.index
        : it.naturalBase;

      const card = {
        deckId,
        index: it.index,
        key,
        explicitId: it.explicitId,
        schema: it.schema,
        origFront: it.ex.front,
        origBack: it.ex.back,
        origHira: it.ex.hira,
        origKanji: it.ex.kanji,
        note: it.ex.note,
        front: it.ex.front,
        back: it.ex.back,
        displayMain: "",
        displaySub: "",
        speechText: "",
        isEdited: false,
        editRecord: null,
        aliases: [],
      };
      card.aliases = buildCardAliases(card);
      const edit = findWordEdit(deckId, card);
      applyEditFieldsToCard(card, edit);
      return card;
    });

    return cards;
  }

  /* ==================== TRA CUU TIEN DO & SUA TU ==================== */

  function resolveDeckProgressMap(deckId) {
    const st = App.storage.getState();
    const prog = st.progress || {};
    if (prog[deckId]) return prog[deckId];
    const targetLower = String(deckId || "").toLowerCase();
    const found = Object.keys(prog).find((k) => k.toLowerCase() === targetLower);
    return found ? prog[found] : null;
  }

  function findProgressKey(deckId, cardOrKey) {
    const map = resolveDeckProgressMap(deckId);
    if (!map) return typeof cardOrKey === "string" ? cardOrKey : cardOrKey.key;

    if (typeof cardOrKey === "string") {
      return cardOrKey;
    }
    const aliases = cardOrKey.aliases || [cardOrKey.key];
    for (let i = 0; i < aliases.length; i++) {
      if (Object.prototype.hasOwnProperty.call(map, aliases[i])) {
        return aliases[i];
      }
    }
    return cardOrKey.key;
  }

  function getCardProgress(deckId, cardOrKey) {
    const map = resolveDeckProgressMap(deckId);
    if (!map) return App.srs.emptyEntry();
    const k = findProgressKey(deckId, cardOrKey);
    return App.srs.safeEntry(map[k]);
  }

  function setCardProgress(deckId, cardOrKey, entry, options) {
    const st = App.storage.getState();
    if (!st.progress[deckId]) st.progress[deckId] = {};
    const key = findProgressKey(deckId, cardOrKey);
    const clean = normalize.normalizeCardEntry(entry) || App.srs.emptyEntry();
    st.progress[deckId][key] = clean;
    App.storage.markDeckDirty(deckId);
    App.storage.saveState(st);

    if (!options || options.autoSync !== false) {
      scheduleAutoSync();
    }
    return clean;
  }

  function findWordEdit(deckId, cardOrKey) {
    const st = App.storage.getState();
    const edits = st.wordEdits || {};
    const aliases =
      typeof cardOrKey === "string"
        ? [cardOrKey]
        : cardOrKey.aliases || [cardOrKey.key];

    // Thu khop chinh xac deckId truoc
    for (let i = 0; i < aliases.length; i++) {
      const mk = utils.makeEditKey(deckId, aliases[i]);
      if (edits[mk]) return edits[mk];
    }

    // Du phong neu WORD_EDITS luu theo ten ngan (vd "riki 26-40" thay vi "nihongo/riki 26-40")
    const shortName = String(deckId || "").split("/").pop().toLowerCase();
    const keys = Object.keys(edits);
    for (let i = 0; i < keys.length; i++) {
      const rec = edits[keys[i]];
      if (!rec) continue;
      const recDeckLower = String(rec.deck_id || "").toLowerCase();
      const recShort = recDeckLower.split("/").pop();
      if (recDeckLower === String(deckId || "").toLowerCase() || recShort === shortName) {
        if (aliases.includes(rec.card_key)) return rec;
      }
    }
    return null;
  }

  function refreshLoadedEditsForDeck(deckId) {
    const cards = _deckCache.get(deckId);
    if (!cards) return;
    cards.forEach((card) => {
      const edit = findWordEdit(deckId, card);
      applyEditFieldsToCard(card, edit);
    });
  }

  function refreshAllLoadedEdits() {
    _deckCache.forEach((_cards, deckId) => refreshLoadedEditsForDeck(deckId));
  }

  /* ==================== TAI DU LIEU BAI HOC ==================== */

  function loadDeckCards(deckId, forceReload) {
    const deck = getDeckById(deckId);
    if (!deck) return Promise.resolve([]);

    if (deck.isCustom) {
      return Promise.resolve(deck.cards || []);
    }

    if (!forceReload && _deckCache.has(deck.id)) {
      refreshLoadedEditsForDeck(deck.id);
      return Promise.resolve(_deckCache.get(deck.id));
    }

    if (!forceReload && _inFlightLoads.has(deck.id)) {
      return _inFlightLoads.get(deck.id);
    }

    const promise = fetch(deck.fetchUrl, { cache: forceReload ? "no-cache" : "default" })
      .then((res) => {
        if (!res.ok) throw new Error("HTTP " + res.status + " khi tải " + deck.fetchUrl);
        return res.json();
      })
      .then((rawJson) => {
        const rawList = extractCardsListFromJson(rawJson);
        const cards = parseRawCardsArray(deck.id, rawList);
        _deckCache.set(deck.id, cards);
        _inFlightLoads.delete(deck.id);
        return cards;
      })
      .catch((err) => {
        _inFlightLoads.delete(deck.id);
        console.error("[Data] Loi tai bai:", deck.id, err);
        throw err;
      });

    _inFlightLoads.set(deck.id, promise);
    return promise;
  }

  function loadMultipleDecks(deckIds, forceReload) {
    const unique = Array.from(new Set((deckIds || []).filter(Boolean)));
    return Promise.all(
      unique.map((id) =>
        loadDeckCards(id, forceReload).then(
          (cards) => ({ deckId: id, cards, error: null }),
          (err) => ({ deckId: id, cards: [], error: err })
        )
      )
    );
  }

  /* ==================== QUAN LY BAI TU NHAP ==================== */

  function addCustomDeck(payload) {
    const st = App.storage.getState();
    const cleanName = utils.normalizeText(payload.name || "Bài tự nhập");
    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9\u00c0-\u024f\u1e00-\u1eff]+/gi, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "custom";
    const id = "custom/" + slug + "_" + utils.nowSec();
    const cards = (payload.cards || []).map((c) => ({
      front: utils.normalizeText(c.front || ""),
      back: utils.normalizeText(c.back || ""),
    })).filter((c) => c.front && c.back);

    if (cards.length === 0) return null;

    const record = {
      id,
      name: cleanName,
      groupPath: utils.normalizePath(payload.groupPath || "Tự nhập"),
      source: "import",
      updatedAt: utils.nowSec(),
      cards,
    };
    st.customDecks.push(record);
    App.storage.saveState(st);
    emit("app:decks-changed", { deckId: id, action: "add" });
    return getDeckById(id);
  }

  function deleteCustomDeck(deckId) {
    const st = App.storage.getState();
    const before = st.customDecks.length;
    st.customDecks = st.customDecks.filter((d) => d.id !== deckId);
    if (st.customDecks.length === before) return false;
    delete st.progress[deckId];
    delete st.dirtyDecks[deckId];
    _deckCache.delete(deckId);
    App.storage.saveState(st);
    emit("app:decks-changed", { deckId, action: "delete" });
    return true;
  }

  /* ==================== DONG BO GOOGLE SHEETS (Code.gs) ==================== */

  function setSyncState(status, errMsg, serverTimeSec) {
    const st = App.storage.getState();
    st.lastSyncStatus = status;
    st.lastSyncError = errMsg || "";
    if (serverTimeSec) st.lastSyncAt = utils.toUnixSec(serverTimeSec);
    App.storage.saveState(st);
    emit("app:sync-status", {
      status: st.lastSyncStatus,
      error: st.lastSyncError,
      lastSyncAt: st.lastSyncAt,
    });
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), timeoutMs || App.CFG.SYNC_TIMEOUT_MS)
      : null;

    const opts = Object.assign({}, options || {});
    if (controller) opts.signal = controller.signal;

    return fetch(url, opts).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  function apiGet(params) {
    const baseUrl = App.storage.getEffectiveSyncUrl();
    if (!baseUrl) return Promise.reject(new Error("Chưa cấu hình URL Google Apps Script."));
    const token = App.storage.getEffectiveSyncToken();
    const qs = new URLSearchParams();
    Object.keys(params || {}).forEach((k) => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== "") {
        qs.set(k, String(params[k]));
      }
    });
    if (token) qs.set("token", token);
    const sep = baseUrl.includes("?") ? "&" : "?";
    return fetchWithTimeout(baseUrl + sep + qs.toString(), {
      method: "GET",
      redirect: "follow",
    }).then((res) => {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    });
  }

  // Dung text/plain de khong bi CORS preflight OPTIONS tren Apps Script
  function apiPost(payload) {
    const baseUrl = App.storage.getEffectiveSyncUrl();
    if (!baseUrl) return Promise.reject(new Error("Chưa cấu hình URL Google Apps Script."));
    const body = Object.assign({}, payload || {});
    const token = App.storage.getEffectiveSyncToken();
    if (token) body.token = token;
    return fetchWithTimeout(baseUrl, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
    }).then((res) => {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    });
  }

  function buildPushDecksPayload(onlyDirty) {
    const st = App.storage.getState();
    const out = {};
    const targetIds = onlyDirty
      ? Object.keys(st.dirtyDecks || {}).filter((k) => st.dirtyDecks[k])
      : Object.keys(st.progress || {});

    targetIds.forEach((deckId) => {
      const cards = st.progress[deckId];
      if (!cards || typeof cards !== "object") return;
      const cleanCards = {};
      Object.keys(cards).forEach((cardKey) => {
        const e = normalize.normalizeCardEntry(cards[cardKey]);
        if (e && e.lv >= 1) {
          cleanCards[cardKey] = e;
        }
      });
      if (Object.keys(cleanCards).length > 0) {
        out[deckId] = cleanCards;
      }
    });
    return out;
  }

  function mergeRemoteResponse(resp) {
    const st = App.storage.getState();
    let changedCards = 0;

    if (resp.decks && typeof resp.decks === "object") {
      Object.keys(resp.decks).forEach((deckId) => {
        const remoteDeck = resp.decks[deckId];
        const remoteCards =
          remoteDeck && remoteDeck.cards && typeof remoteDeck.cards === "object"
            ? remoteDeck.cards
            : remoteDeck;
        if (!remoteCards || typeof remoteCards !== "object") return;

        if (!st.progress[deckId]) st.progress[deckId] = {};
        Object.keys(remoteCards).forEach((cardKey) => {
          const cur = st.progress[deckId][cardKey];
          const merged = App.srs.mergeCardEntry(cur, remoteCards[cardKey]);
          if (merged && (!cur || JSON.stringify(cur) !== JSON.stringify(merged))) {
            st.progress[deckId][cardKey] = merged;
            changedCards += 1;
          }
        });
      });
    }

    if (Array.isArray(resp.edits)) {
      resp.edits.forEach((raw) => {
        const rec = normalize.normalizeWordEditRecord(raw);
        if (!rec) return;
        const mk = utils.makeEditKey(rec.deck_id, rec.card_key);
        const cur = st.wordEdits[mk];
        if (!cur || rec.updated_at >= cur.updated_at) {
          st.wordEdits[mk] = cur ? Object.assign({}, cur, rec) : rec;
        }
      });
    }

    App.storage.saveState(st);
    refreshAllLoadedEdits();
    return changedCards;
  }

  function testSync() {
    return apiGet({ action: "ping" }).then((resp) => {
      if (!resp || !resp.ok) {
        throw new Error((resp && resp.error) || "Phản hồi không hợp lệ.");
      }
      return resp;
    });
  }

  function pullAllFromSheets(options) {
    const opts = options || {};
    const st = App.storage.getState();
    const since = opts.full ? 0 : Math.max(0, (st.lastSyncAt || 0) - 60);

    setSyncState("syncing", "", 0);
    return apiGet({ action: "pull", since, includeEdits: "1" })
      .then((resp) => {
        if (!resp || !resp.ok) {
          throw new Error((resp && resp.error) || "Không kéo được dữ liệu.");
        }
        const changed = mergeRemoteResponse(resp);
        setSyncState("ok", "", resp.serverTime || utils.nowSec());
        emit("app:data-synced", { mode: "pull", changed });
        return { resp, changed };
      })
      .catch((err) => {
        setSyncState("error", err.message || String(err), 0);
        throw err;
      });
  }

  function pushAllToSheets(options) {
    const opts = options || {};
    const decksPayload = buildPushDecksPayload(Boolean(opts.onlyDirty));
    const pushedIds = Object.keys(decksPayload);

    setSyncState("syncing", "", 0);
    return apiPost({
      action: "push",
      decks: decksPayload,
      includePull: Boolean(opts.includePull),
      since: opts.since !== undefined ? opts.since : 0,
    })
      .then((resp) => {
        if (!resp || !resp.ok) {
          throw new Error((resp && resp.error) || "Không đẩy được dữ liệu.");
        }
        if (pushedIds.length > 0) App.storage.clearDirtyDecks(pushedIds);
        const changed = opts.includePull ? mergeRemoteResponse(resp) : 0;
        setSyncState("ok", "", resp.serverTime || utils.nowSec());
        emit("app:data-synced", { mode: "push", changed, mergedCards: resp.mergedCards || 0 });
        return { resp, changed };
      })
      .catch((err) => {
        setSyncState("error", err.message || String(err), 0);
        throw err;
      });
  }

  function syncNow(options) {
    const opts = options || {};
    if (_isSyncing) return Promise.resolve(null);
    if (!App.storage.getEffectiveSyncUrl()) return Promise.resolve(null);

    _isSyncing = true;
    const st = App.storage.getState();
    const dirtyPayload = buildPushDecksPayload(true);
    const hasDirty = Object.keys(dirtyPayload).length > 0;
    const since = opts.full || !st.lastSyncAt ? 0 : Math.max(0, st.lastSyncAt - 60);

    const job = hasDirty
      ? pushAllToSheets({ onlyDirty: true, includePull: true, since })
      : pullAllFromSheets({ full: opts.full });

    return job.finally(() => {
      _isSyncing = false;
    });
  }

  function scheduleAutoSync() {
    const st = App.storage.getState();
    if (!st.settings.autoSync || !App.storage.getEffectiveSyncUrl()) return;
    if (_syncTimer) clearTimeout(_syncTimer);
    _syncTimer = setTimeout(() => {
      syncNow({ full: false }).catch((err) => {
        console.warn("[Sync] Tu dong dong bo loi:", err.message || err);
      });
    }, 1800);
  }

  function saveWordEditToServer(editRecord) {
    if (!App.storage.getEffectiveSyncUrl()) {
      return Promise.resolve({ ok: false, offline: true });
    }
    return apiPost({
      action: "save_edit",
      edit: {
        deck_id: editRecord.deck_id,
        card_key: editRecord.card_key,
        front: editRecord.front,
        back: editRecord.back,
        updated_at: editRecord.updated_at,
      },
    });
  }

  function deleteWordEditOnServer(deckId, cardKey) {
    if (!App.storage.getEffectiveSyncUrl()) {
      return Promise.resolve({ ok: false, offline: true });
    }
    return apiPost({
      action: "delete_edit",
      deck_id: deckId,
      card_key: cardKey,
    });
  }

  function applyAndSaveEdit(deckId, card, newFront, newBack) {
    const f = utils.normalizeText(newFront);
    const b = utils.normalizeText(newBack);
    if (!f || !b) {
      throw new Error("Cả mặt trước và mặt sau đều không được để trống.");
    }

    const editKey = utils.makeEditKey(deckId, card.key);
    const rec = {
      deck_id: deckId,
      card_key: card.key,
      front: f,
      back: b,
      updated_at: utils.nowSec(),
      status: "pending",
    };

    const st = App.storage.getState();
    st.wordEdits[editKey] = rec;
    App.storage.saveState(st);

    applyEditFieldsToCard(card, rec);
    refreshLoadedEditsForDeck(deckId);
    emit("app:card-edited", { deckId, cardKey: card.key, edit: rec });

    return saveWordEditToServer(rec)
      .then((resp) => ({ rec, synced: Boolean(resp && resp.ok), resp }))
      .catch((err) => ({ rec, synced: false, error: err }));
  }

  function revertEdit(deckId, card) {
    const st = App.storage.getState();
    const aliases = card.aliases || [card.key];
    let removedKey = card.key;

    Object.keys(st.wordEdits).forEach((k) => {
      const rec = st.wordEdits[k];
      if (!rec) return;
      if (rec.deck_id === deckId && aliases.includes(rec.card_key)) {
        removedKey = rec.card_key;
        delete st.wordEdits[k];
      }
    });
    App.storage.saveState(st);
    applyEditFieldsToCard(card, null);
    refreshLoadedEditsForDeck(deckId);
    emit("app:card-edited", { deckId, cardKey: card.key, edit: null });

    return deleteWordEditOnServer(deckId, removedKey)
      .then((resp) => ({ synced: Boolean(resp && resp.ok), resp }))
      .catch((err) => ({ synced: false, error: err }));
  }

  /* ==================== THONG KE NHANH ==================== */

  function getDeckStats(deckId, nowInput) {
    const deck = getDeckById(deckId);
    if (!deck) return App.srs.computeDeckStatsFromMeta(null, {}, nowInput);
    return App.srs.computeDeckStatsFromMeta(deck, App.storage.getState().progress, nowInput);
  }

  function getFolderStats(folderPath, nowInput) {
    const decks = getDecksInFolderTree(folderPath);
    return App.srs.computeFolderStats(decks, App.storage.getState().progress, nowInput);
  }

  function getGlobalStats(nowInput) {
    return App.srs.computeGlobalStats(getAllDecks(), App.storage.getState().progress, nowInput);
  }

  App.data = {
    getAllDecks,
    getDeckById,
    getChildEntries,
    getDecksInFolderTree,
    loadDeckCards,
    loadMultipleDecks,
    getCardProgress,
    setCardProgress,
    findWordEdit,
    applyAndSaveEdit,
    revertEdit,
    addCustomDeck,
    deleteCustomDeck,
    testSync,
    pullAllFromSheets,
    pushAllToSheets,
    syncNow,
    scheduleAutoSync,
    saveWordEditToServer,
    deleteWordEditOnServer,
    getDeckStats,
    getFolderStats,
    getGlobalStats,
    refreshAllLoadedEdits,
  };
})();
