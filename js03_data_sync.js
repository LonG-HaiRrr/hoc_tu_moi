/*
 * js03_data_sync.js
 * - Chuẩn hóa DECK_INDEX / DECKS_INDEX (tương thích cả decks_index.js cũ lẫn script Python mới)
 * - Gom cây thư mục cha -> con (vd: nihongo bao gồm cả nihongo/back_nihongo)
 * - Cache chung _deckCache theo cleanDeckKey, xuất getCachedDeckCards / getLoadedCards
 * - loadDeckCards nhận cả boolean lẫn { force: boolean }, decode trước khi encode tránh %2520
 * - Chuẩn hóa NFC + gạch chéo `/`, chống đè WORD_EDITS khi 2 bài trùng tên ngắn (basename)
 * - Đồng bộ 2 chiều Google Sheets (Code.gs) qua text/plain tránh CORS preflight, bắt lỗi HTML rõ ràng
 * - Dùng App.normalize.mergeCardEntry và App.srs.computeFolderStats (khớp Phần 1 & Phần 2)
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});
  const utils = App.utils;
  const normalize = App.normalize;

  const LIST_KEYS = ["cards", "items", "words", "data", "flashcards"];

  const _deckCache = new Map(); // cleanDeckKey -> cards[] đã parse
  const _inFlightLoads = new Map(); // cleanDeckKey -> Promise<cards[]>
  let _syncTimer = null;
  let _isSyncing = false;

  function emit(eventName, detail) {
    try {
      window.dispatchEvent(new CustomEvent(eventName, { detail: detail || {} }));
    } catch (_err) {
      // Bỏ qua trình duyệt quá cũ
    }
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

  function normDeckId(rawDeckId) {
    return utils.normalizePath(utils.normalizeUnicode(rawDeckId || ""));
  }

  function normCardKey(rawCardKey) {
    return utils.normalizeUnicode(rawCardKey || "");
  }

  function getDeckBasename(cleanedKey) {
    const s = String(cleanedKey || "");
    const idx = s.lastIndexOf("/");
    return idx >= 0 ? s.slice(idx + 1) : s;
  }

  function getEmptyEntry() {
    if (App.srs) {
      if (typeof App.srs.emptyEntry === "function") return App.srs.emptyEntry();
      if (typeof App.srs.makeEmptyEntry === "function") return App.srs.makeEmptyEntry();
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

  function mergeCardEntrySafe(existing, incoming) {
    if (normalize && typeof normalize.mergeCardEntry === "function") {
      return normalize.mergeCardEntry(existing, incoming);
    }
    return incoming || existing || null;
  }

  // Đọc danh sách raw ID không đệ quy (tránh vòng lặp khi findWordEdit chạy lúc dựng customDecks)
  function getRawAllDeckIds() {
    const ids = [];
    const seen = new Set();
    const push = (rawId) => {
      const ck = cleanDeckKey(rawId);
      if (!ck || seen.has(ck)) return;
      seen.add(ck);
      ids.push(ck);
    };

    const idx = window.DECK_INDEX || window.DECKS_INDEX || {};
    if (Array.isArray(idx.decks)) {
      idx.decks.forEach((d) => {
        if (d && d.id) push(d.id);
      });
    } else if (Array.isArray(window.DECKS_INDEX)) {
      window.DECKS_INDEX.forEach((d) => {
        if (d && d.id) push(d.id);
      });
    }

    const st = App.storage.getState();
    if (Array.isArray(st.customDecks)) {
      st.customDecks.forEach((d) => {
        if (d && d.id) push(d.id);
      });
    }
    return ids;
  }

  function isDuplicateBasename(shortNameLower) {
    if (!shortNameLower) return true;
    const ids = getRawAllDeckIds();
    let count = 0;
    for (let i = 0; i < ids.length; i += 1) {
      if (getDeckBasename(ids[i]).toLowerCase() === shortNameLower) {
        count += 1;
        if (count > 1) return true;
      }
    }
    return false;
  }

  function resolveFetchUrl(rawPath, versionTag) {
    const cleaned = utils.normalizePath(rawPath);
    if (!cleaned) return "";
    if (/^https?:\/\//i.test(cleaned)) {
      return (
        cleaned +
        (versionTag
          ? (cleaned.includes("?") ? "&" : "?") +
            "v=" +
            encodeURIComponent(versionTag)
          : "")
      );
    }
    const withData = /^data\//i.test(cleaned) ? cleaned : "data/" + cleaned;
    const encoded = withData
      .split("/")
      .filter(Boolean)
      .map((seg) => {
        let decoded = seg;
        try {
          decoded = decodeURIComponent(seg);
        } catch (_err) {
          decoded = seg;
        }
        return encodeURIComponent(decoded);
      })
      .join("/");
    return encoded + (versionTag ? "?v=" + encodeURIComponent(versionTag) : "");
  }

  function normalizeDeckMeta(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = normDeckId(raw.id || "");
    if (!id) return null;
    const ck = cleanDeckKey(id);

    let groupPath = "";
    if (raw.groupPath !== undefined) {
      groupPath = utils.normalizePath(raw.groupPath);
    } else if (raw.folder !== undefined) {
      groupPath = utils.normalizePath(raw.folder);
    } else if (id.includes("/")) {
      const parts = id.split("/");
      parts.pop();
      groupPath = parts.join("/");
    }

    const name = utils.normalizeText(
      raw.name || raw.title || id.split("/").pop() || id
    );
    const groupName =
      typeof raw.group === "string" && raw.group.trim()
        ? raw.group.trim()
        : groupPath
        ? groupPath.replace(/\//g, " / ")
        : "Chung";

    const rawFile =
      raw.path ||
      raw.file ||
      raw.relPath ||
      (/\.json$/i.test(id) ? id : id + ".json");
    const updatedAt = utils.toUnixSec(
      raw.updatedAt || raw.mtime || raw.birthtime || 0
    );
    const version = String(raw.version || updatedAt || "1");
    const count = Math.max(
      0,
      Math.floor(Number(raw.count || raw.cardCount || raw.total || 0))
    );

    return {
      id,
      name,
      group: groupName,
      groupPath,
      file: utils.normalizePath(rawFile),
      fetchUrl: resolveFetchUrl(rawFile, version),
      count,
      cardCount: count,
      updatedAt,
      version,
      isCustom: false,
      cards: _deckCache.get(ck) || null,
    };
  }

  function getStaticDecks() {
    const idx = window.DECK_INDEX || window.DECKS_INDEX || {};
    const rawList = Array.isArray(idx)
      ? idx
      : Array.isArray(idx.decks)
      ? idx.decks
      : [];
    const list = [];
    rawList.forEach((item) => {
      const d = normalizeDeckMeta(item);
      if (d) list.push(d);
    });
    return list;
  }

  function getCustomDecksMeta() {
    const st = App.storage.getState();
    return (st.customDecks || []).map((d) => {
      const id = normDeckId(d.id);
      const ck = cleanDeckKey(id);
      const rawCount = Array.isArray(d.cards) ? d.cards.length : 0;
      return {
        id,
        name: d.name,
        group: d.groupPath ? d.groupPath.replace(/\//g, " / ") : "Tự nhập",
        groupPath: utils.normalizePath(d.groupPath || ""),
        file: "",
        fetchUrl: "",
        source: d.source || "import",
        count: rawCount,
        cardCount: rawCount,
        updatedAt: d.updatedAt || 0,
        version: String(d.updatedAt || "1"),
        isCustom: true,
        cards: _deckCache.get(ck) || null,
      };
    });
  }

  function getAllDecks() {
    const combined = getStaticDecks().concat(getCustomDecksMeta());
    const out = [];
    const seen = new Set();
    combined.forEach((d) => {
      const ck = cleanDeckKey(d.id);
      if (!ck || seen.has(ck)) return;
      seen.add(ck);
      out.push(d);
    });
    return out;
  }

  function getDeckById(deckId) {
    const target = normDeckId(deckId);
    const targetCk = cleanDeckKey(target);
    if (!targetCk) return null;

    const all = getAllDecks();
    for (let i = 0; i < all.length; i += 1) {
      if (all[i].id === target) return all[i];
    }
    for (let i = 0; i < all.length; i += 1) {
      if (cleanDeckKey(all[i].id) === targetCk) return all[i];
    }
    const lowerCk = targetCk.toLowerCase();
    for (let i = 0; i < all.length; i += 1) {
      if (cleanDeckKey(all[i].id).toLowerCase() === lowerCk) return all[i];
    }
    const lowerName = target.toLowerCase();
    for (let i = 0; i < all.length; i += 1) {
      if (all[i].name.toLowerCase() === lowerName) return all[i];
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

  /* ==================== SCHEMA & PARSE THẺ ==================== */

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
        note: card[2] ? utils.normalizeText(card[2]) : "",
      };
    }
    if (!card || typeof card !== "object") {
      return { front: "", back: "", hira: "", kanji: "", note: "" };
    }
    const note = utils.normalizeText(
      card.note || card.example || card.hint || ""
    );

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
      const back = utils.normalizeText(
        card.meaning || card.definition || card.back || ""
      );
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

    const strKeys = Object.keys(card).filter(
      (k) =>
        !["id", "key", "card_key", "note", "tag"].includes(k) &&
        typeof card[k] === "string"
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
      for (let i = 0; i < LIST_KEYS.length; i += 1) {
        if (Array.isArray(rawJson[LIST_KEYS[i]])) return rawJson[LIST_KEYS[i]];
      }
    }
    return [];
  }

  function buildCardAliases(deckCardObj) {
    const set = new Set();
    const add = (v) => {
      const s = normCardKey(v);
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
    card.kana = split.main;
    card.kanji = split.sub;
    card.speechText = split.main || front;
    card.isEdited = Boolean(
      edit &&
        ((edit.front &&
          edit.front.trim() &&
          utils.normalizeText(edit.front) !== card.origFront) ||
          (edit.back &&
            edit.back.trim() &&
            utils.normalizeText(edit.back) !== card.origBack))
    );
    card.editRecord = edit || null;
  }

  function parseRawCardsArray(deckId, rawList) {
    const canonDeckId = normDeckId(deckId);
    const rawCount = new Map();
    const intermediates = [];

    (rawList || []).forEach((raw, index) => {
      const schema = detectCardSchema(raw);
      const ex = extractRawFrontBack(raw, schema);
      if (!ex.front && !ex.back) return;

      const explicitId =
        raw && !Array.isArray(raw) && typeof raw === "object"
          ? normCardKey(raw.id || raw.key || raw.card_key || "")
          : "";
      const naturalBase = normCardKey(
        explicitId || ex.hira || ex.front || "idx:" + index
      );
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

    return intermediates.map((it) => {
      const dup = (rawCount.get(it.naturalBase.toLowerCase()) || 0) > 1;
      const key = it.explicitId
        ? it.explicitId
        : dup
        ? "idx:" + it.index
        : it.naturalBase;

      const card = {
        deckId: canonDeckId,
        index: it.index,
        key,
        cardKey: key,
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
        kana: "",
        kanji: "",
        speechText: "",
        isEdited: false,
        editRecord: null,
        aliases: [],
      };
      card.aliases = buildCardAliases(card);
      const edit = findWordEdit(canonDeckId, card);
      applyEditFieldsToCard(card, edit);
      return card;
    });
  }

  /* ==================== TRA CỨU TIẾN ĐỘ & SỬA TỪ ==================== */

  function findProgressBucketKey(deckId) {
    const st = App.storage.getState();
    const prog = st.progress || {};
    const canon = normDeckId(deckId);
    if (prog[canon]) return canon;

    if (App.srs && typeof App.srs.resolveDeckProgressKeys === "function") {
      const matches = App.srs.resolveDeckProgressKeys(
        canon,
        prog,
        getAllDecks()
      );
      if (matches.length > 0) return matches[0];
    }

    const targetCk = cleanDeckKey(canon);
    const keys = Object.keys(prog);
    for (let i = 0; i < keys.length; i += 1) {
      if (cleanDeckKey(keys[i]) === targetCk) return keys[i];
    }
    return canon;
  }

  function findProgressKey(deckId, cardOrKey) {
    const st = App.storage.getState();
    const bucketKey = findProgressBucketKey(deckId);
    const map = (st.progress && st.progress[bucketKey]) || null;

    if (typeof cardOrKey === "string") {
      return normCardKey(cardOrKey);
    }
    const primary = normCardKey(cardOrKey && cardOrKey.key);
    if (!map) return primary;

    const aliases = Array.isArray(cardOrKey && cardOrKey.aliases)
      ? cardOrKey.aliases
      : [primary];
    for (let i = 0; i < aliases.length; i += 1) {
      const ak = normCardKey(aliases[i]);
      if (ak && Object.prototype.hasOwnProperty.call(map, ak)) {
        return ak;
      }
    }
    return primary;
  }

  function getCardProgress(deckId, cardOrKey) {
    const st = App.storage.getState();
    const prog = st.progress || {};

    if (App.srs && typeof App.srs.getMergedDeckProgress === "function") {
      const mergedMap = App.srs.getMergedDeckProgress(
        deckId,
        prog,
        getAllDecks()
      );
      if (typeof App.srs.resolveCardEntryFromMap === "function") {
        const found = App.srs.resolveCardEntryFromMap(mergedMap, cardOrKey);
        return found || getEmptyEntry();
      }
    }

    const bucketKey = findProgressBucketKey(deckId);
    const map = prog[bucketKey];
    if (!map) return getEmptyEntry();
    const k = findProgressKey(deckId, cardOrKey);
    return App.srs && typeof App.srs.safeEntry === "function"
      ? App.srs.safeEntry(map[k])
      : normalize.normalizeCardEntry(map[k]) || getEmptyEntry();
  }

  function setCardProgress(deckId, cardOrKey, entry, options) {
    const st = App.storage.getState();
    const deck = getDeckById(deckId);
    const canonDeckId = deck ? deck.id : normDeckId(deckId);
    if (!canonDeckId) return getEmptyEntry();

    if (!st.progress || typeof st.progress !== "object") st.progress = {};
    if (!st.progress[canonDeckId]) st.progress[canonDeckId] = {};

    const key = findProgressKey(canonDeckId, cardOrKey);
    const clean =
      normalize.normalizeCardEntry(entry) || getEmptyEntry();
    st.progress[canonDeckId][key] = clean;

    App.storage.markDeckDirty(canonDeckId);
    App.storage.saveState(st);

    emit("app:progress-changed", {
      source: (options && options.source) || "data",
      deckId: canonDeckId,
      cardKey: key,
      entry: clean,
    });

    if (!options || options.autoSync !== false) {
      scheduleAutoSync();
    }
    return clean;
  }

  function findWordEdit(deckId, cardOrKey) {
    const st = App.storage.getState();
    const edits = st.wordEdits || {};
    const canonDeckId = normDeckId(deckId);
    const targetCk = cleanDeckKey(canonDeckId);
    const targetBaseLower = getDeckBasename(targetCk).toLowerCase();
    const allowBasenameFallback =
      Boolean(targetBaseLower) && !isDuplicateBasename(targetBaseLower);

    const aliases =
      typeof cardOrKey === "string"
        ? [normCardKey(cardOrKey)]
        : (cardOrKey.aliases || [cardOrKey.key]).map(normCardKey).filter(Boolean);
    const aliasSet = new Set(aliases);

    // 1. Khớp chính xác deckId || cardKey
    for (let i = 0; i < aliases.length; i += 1) {
      const mk = utils.makeEditKey(canonDeckId, aliases[i]);
      if (edits[mk]) return edits[mk];
    }

    // 2. Quét an toàn theo cleanDeckKey + NFC (chỉ fallback tên ngắn khi không trùng tên bài)
    let best = null;
    const keys = Object.keys(edits);
    for (let i = 0; i < keys.length; i += 1) {
      const rec = edits[keys[i]];
      if (!rec) continue;
      const recCk = cleanDeckKey(rec.deck_id);
      const recCardKey = normCardKey(rec.card_key);
      if (!aliasSet.has(recCardKey)) continue;

      const isExact = recCk === targetCk;
      const isSafeBase =
        allowBasenameFallback &&
        recCk.indexOf("/") === -1 &&
        recCk.toLowerCase() === targetBaseLower;

      if (isExact || isSafeBase) {
        if (
          !best ||
          (rec.updated_at || 0) >= (best.updated_at || 0) ||
          (isExact && cleanDeckKey(best.deck_id) !== targetCk)
        ) {
          best = rec;
        }
      }
    }
    return best;
  }

  function refreshLoadedEditsForDeck(deckId) {
    const ck = cleanDeckKey(deckId);
    const cards = _deckCache.get(ck);
    if (!cards) return;
    cards.forEach((card) => {
      const edit = findWordEdit(card.deckId || deckId, card);
      applyEditFieldsToCard(card, edit);
    });
  }

  function refreshAllLoadedEdits() {
    _deckCache.forEach((cards, ck) => {
      cards.forEach((card) => {
        const edit = findWordEdit(card.deckId || ck, card);
        applyEditFieldsToCard(card, edit);
      });
    });
  }

  /* ==================== TẢI & CACHE DỮ LIỆU BÀI HỌC ==================== */

  function getCachedDeckCards(deckId) {
    const ck = cleanDeckKey(deckId);
    if (!ck) return null;
    if (_deckCache.has(ck)) {
      return _deckCache.get(ck);
    }
    return null;
  }

  function loadDeckCards(deckId, forceReload) {
    const force =
      typeof forceReload === "object" && forceReload !== null
        ? Boolean(forceReload.force)
        : Boolean(forceReload);

    const deck = getDeckById(deckId);
    if (!deck) return Promise.resolve([]);
    const ck = cleanDeckKey(deck.id);

    if (deck.isCustom) {
      if (!force && _deckCache.has(ck)) {
        refreshLoadedEditsForDeck(ck);
        return Promise.resolve(_deckCache.get(ck));
      }
      const st = App.storage.getState();
      const rawDeck = (st.customDecks || []).find(
        (d) => cleanDeckKey(d.id) === ck
      );
      const parsed = parseRawCardsArray(
        deck.id,
        rawDeck && Array.isArray(rawDeck.cards) ? rawDeck.cards : []
      );
      _deckCache.set(ck, parsed);
      return Promise.resolve(parsed);
    }

    if (!force && _deckCache.has(ck)) {
      refreshLoadedEditsForDeck(ck);
      return Promise.resolve(_deckCache.get(ck));
    }

    if (!force && _inFlightLoads.has(ck)) {
      return _inFlightLoads.get(ck);
    }

    const promise = fetch(deck.fetchUrl, {
      cache: force ? "no-cache" : "default",
    })
      .then((res) => {
        if (!res.ok) {
          throw new Error("HTTP " + res.status + " khi tải " + deck.fetchUrl);
        }
        return res.json();
      })
      .then((rawJson) => {
        const rawList = extractCardsListFromJson(rawJson);
        const cards = parseRawCardsArray(deck.id, rawList);
        _deckCache.set(ck, cards);
        _inFlightLoads.delete(ck);
        return cards;
      })
      .catch((err) => {
        _inFlightLoads.delete(ck);
        console.error("[Data] Lỗi tải bài:", deck.id, err);
        throw err;
      });

    _inFlightLoads.set(ck, promise);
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

  /* ==================== QUẢN LÝ BÀI TỰ NHẬP ==================== */

  function addCustomDeck(payload) {
    const st = App.storage.getState();
    const cleanName = utils.normalizeText(payload.name || "Bài tự nhập");
    const slug =
      cleanName
        .toLowerCase()
        .replace(/[^a-z0-9\u00c0-\u024f\u1e00-\u1eff]+/gi, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 40) || "custom";
    const id = normDeckId("custom/" + slug + "_" + utils.nowSec());
    const cards = (payload.cards || [])
      .map((c) => ({
        front: utils.normalizeText(c.front || ""),
        back: utils.normalizeText(c.back || ""),
      }))
      .filter((c) => c.front && c.back);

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

    _deckCache.set(cleanDeckKey(id), parseRawCardsArray(id, cards));
    emit("app:decks-changed", { deckId: id, action: "add" });
    emit("app:data-updated", { source: "custom-deck-add", deckId: id });
    return getDeckById(id);
  }

  function deleteCustomDeck(deckId) {
    const st = App.storage.getState();
    const targetCk = cleanDeckKey(deckId);
    const before = st.customDecks.length;
    st.customDecks = st.customDecks.filter(
      (d) => cleanDeckKey(d.id) !== targetCk
    );
    if (st.customDecks.length === before) return false;

    Object.keys(st.progress || {}).forEach((k) => {
      if (cleanDeckKey(k) === targetCk) delete st.progress[k];
    });
    Object.keys(st.dirtyDecks || {}).forEach((k) => {
      if (cleanDeckKey(k) === targetCk) delete st.dirtyDecks[k];
    });
    _deckCache.delete(targetCk);
    App.storage.saveState(st);

    emit("app:decks-changed", { deckId, action: "delete" });
    emit("app:data-updated", { source: "custom-deck-delete", deckId });
    return true;
  }

  /* ==================== ĐỒNG BỘ GOOGLE SHEETS (Code.gs) ==================== */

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
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(
          () => controller.abort(),
          timeoutMs || App.CFG.SYNC_TIMEOUT_MS
        )
      : null;

    const opts = Object.assign({}, options || {});
    if (controller) opts.signal = controller.signal;

    return fetch(url, opts).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  function parseJsonResponse(res) {
    return res.text().then((text) => {
      if (!res.ok) {
        throw new Error(
          "HTTP " + res.status + (text ? ": " + text.slice(0, 120) : "")
        );
      }
      const parsed = utils.safeJsonParse(text, null);
      if (parsed === null || typeof parsed !== "object") {
        if (/<!doctype|<html/i.test(text || "")) {
          throw new Error(
            "Apps Script trả về trang HTML thay vì JSON (kiểm tra quyền Deploy 'Anyone' hoặc URL)."
          );
        }
        throw new Error("Phản hồi máy chủ không phải JSON hợp lệ.");
      }
      return parsed;
    });
  }

  function apiGet(params) {
    const baseUrl = App.storage.getEffectiveSyncUrl();
    if (!baseUrl) {
      return Promise.reject(new Error("Chưa cấu hình URL Google Apps Script."));
    }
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
    }).then(parseJsonResponse);
  }

  // Dùng text/plain để tránh CORS preflight OPTIONS trên Apps Script
  function apiPost(payload) {
    const baseUrl = App.storage.getEffectiveSyncUrl();
    if (!baseUrl) {
      return Promise.reject(new Error("Chưa cấu hình URL Google Apps Script."));
    }
    const body = Object.assign({}, payload || {});
    const token = App.storage.getEffectiveSyncToken();
    if (token) body.token = token;
    return fetchWithTimeout(baseUrl, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
    }).then(parseJsonResponse);
  }

  function buildPushDecksPayload(onlyDirty) {
    const st = App.storage.getState();
    const out = {};
    const prog = st.progress || {};
    const dirtyKeys = Object.keys(st.dirtyDecks || {}).filter(
      (k) => st.dirtyDecks[k]
    );
    const dirtyCleanSet = new Set(dirtyKeys.map(cleanDeckKey).filter(Boolean));

    const targetIds = onlyDirty
      ? Object.keys(prog).filter((k) => dirtyCleanSet.has(cleanDeckKey(k)))
      : Object.keys(prog);

    targetIds.forEach((rawDeckId) => {
      const cards = prog[rawDeckId];
      if (!cards || typeof cards !== "object") return;
      const canonDeckId = normDeckId(rawDeckId);
      if (!canonDeckId) return;

      const cleanCards = out[canonDeckId] || {};
      Object.keys(cards).forEach((rawCardKey) => {
        const cKey = normCardKey(rawCardKey);
        if (!cKey) return;
        const e = normalize.normalizeCardEntry(cards[rawCardKey]);
        if (e && e.lv >= 1) {
          cleanCards[cKey] = cleanCards[cKey]
            ? mergeCardEntrySafe(cleanCards[cKey], e)
            : e;
        }
      });
      if (Object.keys(cleanCards).length > 0) {
        out[canonDeckId] = cleanCards;
      }
    });
    return out;
  }

  function mergeRemoteResponse(resp) {
    const st = App.storage.getState();
    let changedCards = 0;

    if (resp.decks && typeof resp.decks === "object") {
      Object.keys(resp.decks).forEach((rawDeckId) => {
        const deckId = normDeckId(rawDeckId);
        if (!deckId) return;
        const remoteDeck = resp.decks[rawDeckId];
        const remoteCards =
          remoteDeck &&
          remoteDeck.cards &&
          typeof remoteDeck.cards === "object"
            ? remoteDeck.cards
            : remoteDeck;
        if (!remoteCards || typeof remoteCards !== "object") return;

        if (!st.progress[deckId]) st.progress[deckId] = {};
        Object.keys(remoteCards).forEach((rawCardKey) => {
          const cardKey = normCardKey(rawCardKey);
          if (!cardKey) return;
          const cur = st.progress[deckId][cardKey];
          const merged = mergeCardEntrySafe(cur, remoteCards[rawCardKey]);
          if (
            merged &&
            (!cur || JSON.stringify(cur) !== JSON.stringify(merged))
          ) {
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
        const dId = normDeckId(rec.deck_id);
        const cKey = normCardKey(rec.card_key);
        const cleanRec = Object.assign({}, rec, {
          deck_id: dId,
          card_key: cKey,
        });
        const mk = utils.makeEditKey(dId, cKey);
        const cur = st.wordEdits[mk];
        if (!cur || cleanRec.updated_at >= (cur.updated_at || 0)) {
          st.wordEdits[mk] = cur
            ? Object.assign({}, cur, cleanRec)
            : cleanRec;
        }
      });
    }

    App.storage.saveState(st);
    refreshAllLoadedEdits();
    return changedCards;
  }

  function clearDirtyByCleanMatch(pushedIds) {
    if (!Array.isArray(pushedIds) || pushedIds.length === 0) return;
    const st = App.storage.getState();
    const pushedClean = new Set(pushedIds.map(cleanDeckKey).filter(Boolean));
    const toRemove = Object.keys(st.dirtyDecks || {}).filter((k) =>
      pushedClean.has(cleanDeckKey(k))
    );
    if (toRemove.length > 0) {
      App.storage.clearDirtyDecks(toRemove);
      App.storage.saveState(st);
    }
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
        const detail = { mode: "pull", changed };
        emit("app:data-synced", detail);
        emit("app:sync-done", detail);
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
        if (pushedIds.length > 0) clearDirtyByCleanMatch(pushedIds);
        const changed = opts.includePull ? mergeRemoteResponse(resp) : 0;
        setSyncState("ok", "", resp.serverTime || utils.nowSec());
        const detail = {
          mode: "push",
          changed,
          mergedCards: resp.mergedCards || 0,
        };
        emit("app:data-synced", detail);
        emit("app:sync-done", detail);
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
    const since =
      opts.full || !st.lastSyncAt ? 0 : Math.max(0, st.lastSyncAt - 60);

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
        console.warn("[Sync] Tự động đồng bộ lỗi:", err.message || err);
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

    const deck = getDeckById(deckId);
    const canonDeckId = deck ? deck.id : normDeckId(deckId);
    const cardKey = normCardKey(card.key);
    const editKey = utils.makeEditKey(canonDeckId, cardKey);
    const rec = {
      deck_id: canonDeckId,
      card_key: cardKey,
      front: f,
      back: b,
      updated_at: utils.nowSec(),
      status: "pending",
    };

    const st = App.storage.getState();
    st.wordEdits[editKey] = rec;
    App.storage.saveState(st);

    applyEditFieldsToCard(card, rec);
    refreshLoadedEditsForDeck(canonDeckId);
    emit("app:card-edited", { deckId: canonDeckId, cardKey, edit: rec });
    emit("app:data-updated", { source: "word-edit", deckId: canonDeckId, cardKey });

    return saveWordEditToServer(rec)
      .then((resp) => ({ rec, synced: Boolean(resp && resp.ok), resp }))
      .catch((err) => ({ rec, synced: false, error: err }));
  }

  function revertEdit(deckId, card) {
    const st = App.storage.getState();
    const deck = getDeckById(deckId);
    const canonDeckId = deck ? deck.id : normDeckId(deckId);
    const targetCk = cleanDeckKey(canonDeckId);
    const targetBaseLower = getDeckBasename(targetCk).toLowerCase();
    const allowBasenameFallback =
      Boolean(targetBaseLower) && !isDuplicateBasename(targetBaseLower);

    const aliasSet = new Set(
      (card.aliases || [card.key]).map(normCardKey).filter(Boolean)
    );
    let removedKey = normCardKey(card.key);

    Object.keys(st.wordEdits || {}).forEach((k) => {
      const rec = st.wordEdits[k];
      if (!rec) return;
      const recCk = cleanDeckKey(rec.deck_id);
      const recCardKey = normCardKey(rec.card_key);
      const sameDeck =
        recCk === targetCk ||
        (allowBasenameFallback &&
          recCk.indexOf("/") === -1 &&
          recCk.toLowerCase() === targetBaseLower);

      if (sameDeck && aliasSet.has(recCardKey)) {
        removedKey = recCardKey;
        delete st.wordEdits[k];
      }
    });

    App.storage.saveState(st);
    applyEditFieldsToCard(card, null);
    refreshLoadedEditsForDeck(canonDeckId);
    emit("app:card-edited", {
      deckId: canonDeckId,
      cardKey: normCardKey(card.key),
      edit: null,
    });
    emit("app:data-updated", {
      source: "word-edit-revert",
      deckId: canonDeckId,
      cardKey: normCardKey(card.key),
    });

    return deleteWordEditOnServer(canonDeckId, removedKey)
      .then((resp) => ({ synced: Boolean(resp && resp.ok), resp }))
      .catch((err) => ({ synced: false, error: err }));
  }

  /* ==================== THỐNG KÊ NHANH ==================== */

  function getDeckStats(deckId, nowInput) {
    const deck = getDeckById(deckId);
    if (!deck) return App.srs.computeDeckStatsFromMeta(null, {}, nowInput);
    return App.srs.computeDeckStatsFromMeta(deck, App.storage.getState().progress, {
      nowSec: nowInput,
      allDecks: getAllDecks(),
    });
  }

  function getFolderStats(folderPath, nowInput) {
    const allDecks = getAllDecks();
    const decks = getDecksInFolderTree(folderPath);
    return App.srs.computeFolderStats(decks, App.storage.getState().progress, {
      nowSec: nowInput,
      allDecks,
    });
  }

  function getGlobalStats(nowInput) {
    const allDecks = getAllDecks();
    return App.srs.computeFolderStats(allDecks, App.storage.getState().progress, {
      nowSec: nowInput,
      allDecks,
    });
  }

  App.data = {
    cleanDeckKey,
    getAllDecks,
    getDeckById,
    getChildEntries,
    getDecksInFolderTree,
    getCachedDeckCards,
    getLoadedCards: getCachedDeckCards,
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
    refreshLoadedEditsForDeck,
  };
})();
