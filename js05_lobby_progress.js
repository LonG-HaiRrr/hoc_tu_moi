/*
 * js05_lobby_progress.js
 * - App.lobby: Sanh Thu vien (cay thu muc, KPI tong, tim kiem, sap xep, thanh tien do 4 doan,
 *              on tap ca thu muc / toan cuc, trang thai dong bo)
 * - App.progress: Man Tien do tu vung (loc theo pham vi/trang thai/9 bac + buoc con 1/2 & 2/2
 *                 cho Lv3/Lv5/Lv6/Lv8, tim kiem khong lag, phan trang, nut +/- tang giam tung buoc,
 *                 loa, sua tu)
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});
  const utils = App.utils;
  const ui = App.ui;
  const srs = App.srs;

  const PAGE_SIZE = 80;

  function renderProgressBarHtml(stats, compact) {
    const seg = (stats && stats.segPcts) || srs.getProgressBarSegments(stats);
    const cls = compact ? "srs-bar srs-bar-sm" : "srs-bar";
    return (
      '<div class="' +
      cls +
      '" role="img" aria-label="Tiến độ học">' +
      '<span class="srs-seg seg-mastered" style="width:' +
      seg.mastered.toFixed(2) +
      '%"></span>' +
      '<span class="srs-seg seg-known" style="width:' +
      seg.known.toFixed(2) +
      '%"></span>' +
      '<span class="srs-seg seg-mid" style="width:' +
      seg.mid.toFixed(2) +
      '%"></span>' +
      '<span class="srs-seg seg-lv1" style="width:' +
      seg.lv1.toFixed(2) +
      '%"></span>' +
      "</div>"
    );
  }

  /* ==================== PHAN 1: SANH THU VIEN (App.lobby) ==================== */

  const lobbyState = {
    initialized: false,
    currentPath: "",
    searchQuery: "",
    dueOnly: false,
  };

  function getLobbyEls() {
    return {
      screen: document.getElementById("screen-lobby"),
      logo: document.getElementById("lobby-logo"),
      title: document.getElementById("lobby-title"),
      githubLink: document.getElementById("link-github"),
      syncBtn: document.getElementById("btn-lobby-sync"),
      syncText: document.getElementById("lobby-sync-text"),
      syncDot: document.getElementById("lobby-sync-dot"),
      btnOpenProgress: document.getElementById("btn-open-progress"),
      btnOpenSettings: document.getElementById("btn-open-settings"),
      btnOpenImport: document.getElementById("btn-open-import"),
      btnReviewGlobalDue: document.getElementById("btn-review-global-due"),
      btnReviewFolder: document.getElementById("btn-review-folder"),
      btnReviewFolderDue: document.getElementById("btn-review-folder-due"),
      globalTotal: document.getElementById("kpi-total"),
      globalDue: document.getElementById("kpi-due"),
      globalStudied: document.getElementById("kpi-studied"),
      globalMastered: document.getElementById("kpi-mastered"),
      globalBarWrap: document.getElementById("kpi-bar-wrap"),
      breadcrumb: document.getElementById("lobby-breadcrumb"),
      searchInput: document.getElementById("lobby-search"),
      searchClear: document.getElementById("btn-lobby-search-clear"),
      sortSelect: document.getElementById("lobby-sort"),
      dueOnlyToggle: document.getElementById("lobby-due-only"),
      folderSection: document.getElementById("lobby-folders-section"),
      foldersGrid: document.getElementById("lobby-folders-grid"),
      deckSection: document.getElementById("lobby-decks-section"),
      decksHeading: document.getElementById("lobby-decks-heading"),
      decksGrid: document.getElementById("lobby-decks-grid"),
      emptyState: document.getElementById("lobby-empty"),
    };
  }

  function applyBranding(els) {
    if (els.title && App.CFG.APP_TITLE) {
      els.title.textContent = App.CFG.APP_TITLE;
    }
    if (els.logo && App.CFG.LOGO_PATH) {
      els.logo.src = App.CFG.LOGO_PATH;
    }
    if (els.githubLink && App.CFG.GITHUB_URL) {
      els.githubLink.href = App.CFG.GITHUB_URL;
    }
  }

  function updateSyncBadge() {
    const els = getLobbyEls();
    const st = App.storage.getState();
    const hasUrl = Boolean(App.storage.getEffectiveSyncUrl());
    const status = st.lastSyncStatus || "idle";

    if (els.syncDot) {
      els.syncDot.className = "sync-dot dot-" + (hasUrl ? status : "offline");
    }
    if (els.syncText) {
      if (!hasUrl) {
        els.syncText.textContent = "Chưa gắn Sheets";
      } else if (status === "syncing") {
        els.syncText.textContent = "Đang đồng bộ...";
      } else if (status === "error") {
        els.syncText.textContent = "Lỗi đồng bộ";
      } else if (st.lastSyncAt > 0) {
        els.syncText.textContent = ui.formatRelativeTime(st.lastSyncAt);
      } else {
        els.syncText.textContent = "Đồng bộ";
      }
    }
    if (els.syncBtn) {
      els.syncBtn.disabled = status === "syncing";
      els.syncBtn.title =
        status === "error" && st.lastSyncError
          ? "Lỗi: " + st.lastSyncError
          : "Bấm để đồng bộ Google Sheets";
    }
  }

  function sortDeckItems(items, sortMode) {
    const arr = items.slice();
    arr.sort((a, b) => {
      if (sortMode === "name_asc") {
        return utils.naturalCompare(a.deck.name, b.deck.name);
      }
      if (sortMode === "progress_asc") {
        const pa = a.stats.total > 0 ? a.stats.studied / a.stats.total : 0;
        const pb = b.stats.total > 0 ? b.stats.studied / b.stats.total : 0;
        if (pa !== pb) return pa - pb;
        return utils.naturalCompare(a.deck.name, b.deck.name);
      }
      if (sortMode === "new_first") {
        if (b.stats.newCount !== a.stats.newCount) {
          return b.stats.newCount - a.stats.newCount;
        }
        return utils.naturalCompare(a.deck.name, b.deck.name);
      }
      // Mac dinh: due_first
      if (b.stats.due !== a.stats.due) return b.stats.due - a.stats.due;
      if (a.stats.masteredPct !== b.stats.masteredPct) {
        return a.stats.masteredPct - b.stats.masteredPct;
      }
      return utils.naturalCompare(a.deck.name, b.deck.name);
    });
    return arr;
  }

  function renderBreadcrumb(els) {
    if (!els.breadcrumb) return;
    const parts = lobbyState.currentPath
      ? utils.normalizePath(lobbyState.currentPath).split("/").filter(Boolean)
      : [];

    const crumbs = ['<button type="button" class="crumb-btn" data-path="">Thư viện</button>'];
    let acc = "";
    parts.forEach((seg, idx) => {
      acc = acc ? acc + "/" + seg : seg;
      const isLast = idx === parts.length - 1;
      crumbs.push('<span class="crumb-sep">/</span>');
      crumbs.push(
        '<button type="button" class="crumb-btn' +
          (isLast ? " is-active" : "") +
          '" data-path="' +
          ui.escapeHtml(acc) +
          '">' +
          ui.escapeHtml(seg) +
          "</button>"
      );
    });
    els.breadcrumb.innerHTML = crumbs.join("");
  }

  function renderFolderCardHtml(folder, stats) {
    const dueBadge =
      stats.due > 0
        ? '<span class="badge badge-due">' + stats.due + " đến hạn</span>"
        : '<span class="badge badge-neutral">0 đến hạn</span>';

    return (
      '<article class="folder-card" data-folder-path="' +
      ui.escapeHtml(folder.path) +
      '">' +
      '<div class="card-top">' +
      '<div class="card-title-wrap">' +
      '<span class="folder-icon" aria-hidden="true">📁</span>' +
      '<h3 class="card-title">' +
      ui.escapeHtml(folder.name) +
      "</h3>" +
      "</div>" +
      dueBadge +
      "</div>" +
      '<div class="card-meta">' +
      "<span>" +
      stats.deckCount +
      " bài</span>" +
      "<span>" +
      stats.total +
      " từ</span>" +
      "<span>" +
      stats.newCount +
      " mới</span>" +
      "<span>" +
      stats.masteredPct +
      "% vững</span>" +
      "</div>" +
      renderProgressBarHtml(stats, true) +
      '<div class="card-actions">' +
      '<button type="button" class="btn btn-sm btn-primary" data-action="study-folder" data-folder-path="' +
      ui.escapeHtml(folder.path) +
      '">Ôn thư mục</button>' +
      (stats.due > 0
        ? '<button type="button" class="btn btn-sm btn-warn" data-action="due-folder" data-folder-path="' +
          ui.escapeHtml(folder.path) +
          '">Đến hạn (' +
          stats.due +
          ")</button>"
        : "") +
      '<button type="button" class="btn btn-sm btn-ghost" data-action="progress-folder" data-folder-path="' +
      ui.escapeHtml(folder.path) +
      '">Tiến độ</button>' +
      "</div>" +
      "</article>"
    );
  }

  function renderDeckCardHtml(deck, stats, showGroupBadge) {
    const dueBadge =
      stats.due > 0
        ? '<span class="badge badge-due">' + stats.due + " đến hạn</span>"
        : stats.studied === 0
        ? '<span class="badge badge-new">Mới</span>'
        : '<span class="badge badge-ok">Đã ổn</span>';

    const subTags = [];
    if (showGroupBadge && deck.groupPath) {
      subTags.push(
        '<span class="deck-group-tag">' + ui.escapeHtml(deck.groupPath) + "</span>"
      );
    }
    if (deck.isCustom) {
      subTags.push('<span class="deck-custom-tag">Tự nhập</span>');
    }

    return (
      '<article class="deck-card" data-deck-id="' +
      ui.escapeHtml(deck.id) +
      '">' +
      '<div class="card-top">' +
      '<div class="card-title-wrap">' +
      '<h3 class="card-title">' +
      ui.escapeHtml(deck.name) +
      "</h3>" +
      (subTags.length ? '<div class="card-tags">' + subTags.join("") + "</div>" : "") +
      "</div>" +
      dueBadge +
      "</div>" +
      '<div class="card-meta">' +
      "<span>" +
      stats.total +
      " từ</span>" +
      "<span>" +
      stats.studied +
      " đã học</span>" +
      "<span>" +
      stats.newCount +
      " mới</span>" +
      "<span>" +
      stats.masteredPct +
      "% vững</span>" +
      "</div>" +
      renderProgressBarHtml(stats, true) +
      '<div class="card-actions">' +
      '<button type="button" class="btn btn-sm btn-primary" data-action="study-deck" data-deck-id="' +
      ui.escapeHtml(deck.id) +
      '">Học</button>' +
      (stats.due > 0
        ? '<button type="button" class="btn btn-sm btn-warn" data-action="due-deck" data-deck-id="' +
          ui.escapeHtml(deck.id) +
          '">Ôn hạn (' +
          stats.due +
          ")</button>"
        : "") +
      '<button type="button" class="btn btn-sm btn-ghost" data-action="progress-deck" data-deck-id="' +
      ui.escapeHtml(deck.id) +
      '">Tiến độ</button>' +
      (deck.isCustom
        ? '<button type="button" class="btn btn-sm btn-danger-ghost" data-action="delete-deck" data-deck-id="' +
          ui.escapeHtml(deck.id) +
          '" title="Xóa bài tự nhập">Xóa</button>'
        : "") +
      "</div>" +
      "</article>"
    );
  }

  function render() {
    const els = getLobbyEls();
    if (!els.screen) return;

    applyBranding(els);
    updateSyncBadge();

    const st = App.storage.getState();
    const nowSec = utils.nowSec();
    const globalStats = App.data.getGlobalStats(nowSec);
    const folderTreeStats = App.data.getFolderStats(lobbyState.currentPath, nowSec);

    if (els.globalTotal) els.globalTotal.textContent = String(globalStats.total);
    if (els.globalDue) els.globalDue.textContent = String(globalStats.due);
    if (els.globalStudied) els.globalStudied.textContent = String(globalStats.studied);
    if (els.globalMastered) els.globalMastered.textContent = globalStats.masteredPct + "%";
    if (els.globalBarWrap) {
      els.globalBarWrap.innerHTML = renderProgressBarHtml(globalStats, false);
    }

    if (els.btnReviewGlobalDue) {
      els.btnReviewGlobalDue.disabled = globalStats.due <= 0;
      els.btnReviewGlobalDue.textContent =
        globalStats.due > 0
          ? "Ôn tất cả đến hạn (" + globalStats.due + ")"
          : "Không có từ đến hạn";
    }

    if (els.btnReviewFolder) {
      const inRoot = !lobbyState.currentPath;
      els.btnReviewFolder.classList.toggle("hidden", inRoot);
      els.btnReviewFolder.textContent = "Ôn cả thư mục (" + folderTreeStats.total + " từ)";
    }
    if (els.btnReviewFolderDue) {
      const showFolderDue = Boolean(lobbyState.currentPath) && folderTreeStats.due > 0;
      els.btnReviewFolderDue.classList.toggle("hidden", !showFolderDue);
      els.btnReviewFolderDue.textContent = "Đến hạn thư mục (" + folderTreeStats.due + ")";
    }

    if (els.sortSelect) els.sortSelect.value = st.settings.sortMode || "due_first";
    if (els.searchInput && els.searchInput.value !== lobbyState.searchQuery) {
      els.searchInput.value = lobbyState.searchQuery;
    }
    if (els.searchClear) {
      els.searchClear.classList.toggle("hidden", !lobbyState.searchQuery);
    }
    if (els.dueOnlyToggle) {
      els.dueOnlyToggle.checked = lobbyState.dueOnly;
    }

    renderBreadcrumb(els);

    const queryNorm = utils.normalizeKeyText(lobbyState.searchQuery);
    const isSearching = queryNorm.length > 0;
    const progressByDeck = st.progress || {};

    let folderItems = [];
    let deckItems = [];

    if (isSearching) {
      const allDecks = App.data.getAllDecks();
      deckItems = allDecks
        .filter((d) => {
          const hay = utils.normalizeKeyText(
            d.name + " " + d.id + " " + (d.groupPath || "") + " " + (d.group || "")
          );
          return hay.includes(queryNorm);
        })
        .map((d) => ({
          deck: d,
          stats: srs.computeDeckStatsFromMeta(d, progressByDeck, nowSec),
        }));
    } else {
      const children = App.data.getChildEntries(lobbyState.currentPath);
      folderItems = children.folders.map((folder) => ({
        folder,
        stats: srs.computeFolderStats(folder.decks, progressByDeck, nowSec),
      }));
      deckItems = children.decks.map((d) => ({
        deck: d,
        stats: srs.computeDeckStatsFromMeta(d, progressByDeck, nowSec),
      }));
    }

    if (lobbyState.dueOnly) {
      folderItems = folderItems.filter((it) => it.stats.due > 0);
      deckItems = deckItems.filter((it) => it.stats.due > 0);
    }

    deckItems = sortDeckItems(deckItems, st.settings.sortMode || "due_first");

    if (els.folderSection && els.foldersGrid) {
      const showFolders = !isSearching && folderItems.length > 0;
      els.folderSection.classList.toggle("hidden", !showFolders);
      els.foldersGrid.innerHTML = showFolders
        ? folderItems.map((it) => renderFolderCardHtml(it.folder, it.stats)).join("")
        : "";
    }

    if (els.deckSection && els.decksGrid) {
      const showDecks = deckItems.length > 0;
      els.deckSection.classList.toggle("hidden", !showDecks);
      if (els.decksHeading) {
        els.decksHeading.textContent = isSearching
          ? "Kết quả tìm kiếm (" + deckItems.length + ")"
          : lobbyState.currentPath
          ? "Bài học trong thư mục (" + deckItems.length + ")"
          : "Bài học (" + deckItems.length + ")";
      }
      els.decksGrid.innerHTML = showDecks
        ? deckItems
            .map((it) => renderDeckCardHtml(it.deck, it.stats, isSearching))
            .join("")
        : "";
    }

    if (els.emptyState) {
      const isEmpty = folderItems.length === 0 && deckItems.length === 0;
      els.emptyState.classList.toggle("hidden", !isEmpty);
      if (isEmpty) {
        els.emptyState.textContent = lobbyState.dueOnly
          ? "Không có bài nào đang đến hạn ôn."
          : isSearching
          ? 'Không tìm thấy bài học khớp với "' + lobbyState.searchQuery + '".'
          : "Thư mục này chưa có bài học.";
      }
    }
  }

  function navigateTo(folderPath) {
    lobbyState.currentPath = utils.normalizePath(folderPath || "");
    lobbyState.searchQuery = "";
    render();
    window.scrollTo(0, 0);
  }

  function startFolderReview(folderPath, mode) {
    if (!App.quiz) return;
    App.audio.unlockAudio();
    App.quiz.startFolder(utils.normalizePath(folderPath || ""), {
      mode: mode || "smart",
    });
  }

  function startGlobalDueReview() {
    if (!App.quiz) return;
    App.audio.unlockAudio();
    App.quiz.startGlobalDue();
  }

  function handleLobbyClick(ev) {
    const crumbBtn = ev.target.closest(".crumb-btn");
    if (crumbBtn) {
      navigateTo(crumbBtn.getAttribute("data-path") || "");
      return;
    }

    // 1) Uu tien xu ly cac nut chuc nang (co data-action)
    const actionEl = ev.target.closest("[data-action]");
    if (actionEl) {
      const action = actionEl.getAttribute("data-action");
      const folderPath = actionEl.getAttribute("data-folder-path") || "";
      const deckId = actionEl.getAttribute("data-deck-id") || "";

      if (action === "open-folder") {
        navigateTo(folderPath);
      } else if (action === "study-folder") {
        startFolderReview(folderPath, "smart");
      } else if (action === "due-folder") {
        startFolderReview(folderPath, "due");
      } else if (action === "progress-folder") {
        progress.open({ folderPath });
      } else if (action === "study-deck") {
        App.audio.unlockAudio();
        if (App.quiz) App.quiz.startDeck(deckId, { mode: "smart" });
      } else if (action === "due-deck") {
        App.audio.unlockAudio();
        if (App.quiz) App.quiz.startDeck(deckId, { mode: "due" });
      } else if (action === "progress-deck") {
        progress.open({ deckId });
      } else if (action === "delete-deck") {
        const deck = App.data.getDeckById(deckId);
        if (!deck) return;
        if (window.confirm('Xóa bài tự nhập "' + deck.name + '" và tiến độ của bài này?')) {
          App.data.deleteCustomDeck(deckId);
          ui.toast("Đã xóa bài tự nhập.", "info");
          render();
        }
      }
      return;
    }

    // 2) Bo qua neu bam khe trong trong thanh nut hoac phan tu tuong tac khac
    if (ev.target.closest(".card-actions, button, a, input, select, textarea, label")) {
      return;
    }

    const sel = window.getSelection ? window.getSelection() : null;

    // 3) Bam vung noi dung / vung trong tren the thu muc -> mo thu muc
    const folderCard = ev.target.closest(".folder-card");
    if (folderCard) {
      if (sel && sel.toString().trim() && sel.anchorNode && folderCard.contains(sel.anchorNode)) {
        return;
      }
      const folderPath = folderCard.getAttribute("data-folder-path") || "";
      if (folderPath) navigateTo(folderPath);
      return;
    }

    // 4) Bam vung noi dung / vung trong tren the bai hoc -> bat dau hoc bai
    const deckCard = ev.target.closest(".deck-card");
    if (deckCard) {
      if (sel && sel.toString().trim() && sel.anchorNode && deckCard.contains(sel.anchorNode)) {
        return;
      }
      const deckId = deckCard.getAttribute("data-deck-id") || "";
      if (!deckId) return;
      App.audio.unlockAudio();
      if (App.quiz) App.quiz.startDeck(deckId, { mode: "smart" });
    }
  }

  function bindLobbyEvents() {
    const els = getLobbyEls();
    if (!els.screen) return;

    els.screen.addEventListener("click", handleLobbyClick);

    if (els.searchInput) {
      els.searchInput.addEventListener("input", () => {
        lobbyState.searchQuery = els.searchInput.value;
        render();
      });
    }
    if (els.searchClear) {
      els.searchClear.addEventListener("click", () => {
        lobbyState.searchQuery = "";
        if (els.searchInput) {
          els.searchInput.value = "";
          els.searchInput.focus();
        }
        render();
      });
    }
    if (els.sortSelect) {
      els.sortSelect.addEventListener("change", () => {
        App.storage.updateSettings({ sortMode: els.sortSelect.value });
        render();
      });
    }
    if (els.dueOnlyToggle) {
      els.dueOnlyToggle.addEventListener("change", () => {
        lobbyState.dueOnly = Boolean(els.dueOnlyToggle.checked);
        render();
      });
    }
    if (els.btnReviewGlobalDue) {
      els.btnReviewGlobalDue.addEventListener("click", startGlobalDueReview);
    }
    if (els.btnReviewFolder) {
      els.btnReviewFolder.addEventListener("click", () =>
        startFolderReview(lobbyState.currentPath, "smart")
      );
    }
    if (els.btnReviewFolderDue) {
      els.btnReviewFolderDue.addEventListener("click", () =>
        startFolderReview(lobbyState.currentPath, "due")
      );
    }
    if (els.btnOpenProgress) {
      els.btnOpenProgress.addEventListener("click", () =>
        progress.open({ folderPath: lobbyState.currentPath || "" })
      );
    }
    if (els.btnOpenSettings) {
      els.btnOpenSettings.addEventListener("click", () => {
        ui.openModal("settings-modal");
      });
    }
    if (els.btnOpenImport) {
      els.btnOpenImport.addEventListener("click", () => {
        ui.openModal("import-modal");
      });
    }
    if (els.syncBtn) {
      els.syncBtn.addEventListener("click", () => {
        if (!App.storage.getEffectiveSyncUrl()) {
          ui.openModal("settings-modal");
          ui.toast("Hãy dán URL Web App Google Apps Script để đồng bộ.", "info");
          return;
        }
        App.data
          .syncNow({ full: false })
          .then((res) => {
            if (!res) return;
            ui.toast("Đã đồng bộ dữ liệu Google Sheets.", "ok");
            render();
          })
          .catch((err) => {
            ui.toast("Lỗi đồng bộ: " + (err.message || err), "error");
          });
      });
    }

    window.addEventListener("app:sync-status", updateSyncBadge);
    window.addEventListener("app:data-synced", () => {
      if (els.screen && !els.screen.classList.contains("hidden")) render();
    });
    window.addEventListener("app:decks-changed", () => {
      if (els.screen && !els.screen.classList.contains("hidden")) render();
    });
    window.addEventListener("app:card-edited", () => {
      if (els.screen && !els.screen.classList.contains("hidden")) render();
    });
  }

  function initLobby() {
    if (lobbyState.initialized) return;
    lobbyState.initialized = true;
    bindLobbyEvents();
    render();
  }

  const lobby = {
    init: initLobby,
    render,
    navigateTo,
    openFolder: navigateTo,
    getCurrentPath: () => lobbyState.currentPath,
    updateSyncBadge,
    startFolderReview,
    startGlobalDueReview,
  };

  /* ==================== PHAN 2: MAN TIEN DO TU VUNG (App.progress) ==================== */

  function buildLevelPillSpecs() {
    const specs = [];
    srs.LEVELS.forEach((lv) => {
      if (srs.hasSubSteps(lv)) {
        specs.push({ key: lv + "_1", lv, label: "Lv" + lv + " 1/2" });
        specs.push({ key: lv + "_2", lv, label: "Lv" + lv + " 2/2" });
      } else {
        specs.push({ key: String(lv), lv, label: "Lv" + lv });
      }
    });
    return specs;
  }

  const LEVEL_PILL_SPECS = buildLevelPillSpecs();

  function getFilterKey(entry) {
    if (srs.hasSubSteps(entry.lv)) {
      const step = srs.getSubStep(entry);
      return entry.lv + "_" + (step >= 2 ? 2 : 1);
    }
    return String(entry.lv);
  }

  function matchesLevelFilter(entry, lvFilter) {
    if (!lvFilter || lvFilter === "all") return true;
    if (lvFilter.indexOf("_") >= 0) {
      const parts = lvFilter.split("_");
      const targetLv = Number(parts[0]);
      const targetStep = Number(parts[1]);
      return entry.lv === targetLv && srs.getSubStep(entry) === targetStep;
    }
    return String(entry.lv) === lvFilter;
  }

  const progState = {
    initialized: false,
    scopeValue: "all", // "all" | "folder:<path>" | "deck:<id>"
    searchQuery: "",
    statusFilter: "all", // "all" | "due" | "new" | "learning" | "known" | "mastered"
    levelFilter: "all", // "all" | "0" | "1" | "2" | "3_1" | "3_2" | "5_1" | "5_2" | "6_1" | "6_2" | "8_1" | "8_2" | "9" | "10" (hoac so nguyen "3", "5", "6", "8")
    loadedRows: [],
    filteredRows: [],
    renderLimit: PAGE_SIZE,
    loading: false,
    loadToken: 0,
  };

  function getProgEls() {
    return {
      screen: document.getElementById("screen-progress"),
      btnBack: document.getElementById("btn-progress-back"),
      btnQuizFiltered: document.getElementById("btn-progress-quiz-filtered"),
      scopeSelect: document.getElementById("progress-scope"),
      searchInput: document.getElementById("progress-search"),
      searchClear: document.getElementById("btn-progress-search-clear"),
      statusSelect: document.getElementById("progress-status"),
      levelPills: document.getElementById("progress-level-pills"),
      summaryWrap: document.getElementById("progress-summary"),
      countLabel: document.getElementById("progress-result-count"),
      loadingEl: document.getElementById("progress-loading"),
      listEl: document.getElementById("progress-list"),
      moreWrap: document.getElementById("progress-more-wrap"),
      btnMore: document.getElementById("btn-progress-more"),
    };
  }

  function collectFolderPaths() {
    const set = new Set();
    App.data.getAllDecks().forEach((d) => {
      const gp = utils.normalizePath(d.groupPath || "");
      if (!gp) return;
      const parts = gp.split("/");
      let acc = "";
      parts.forEach((p) => {
        acc = acc ? acc + "/" + p : p;
        set.add(acc);
      });
    });
    return Array.from(set).sort(utils.naturalCompare);
  }

  function populateScopeOptions(els) {
    if (!els.scopeSelect) return;
    const folders = collectFolderPaths();
    const decks = App.data
      .getAllDecks()
      .slice()
      .sort((a, b) => utils.naturalCompare(a.name, b.name));

    const html = ['<option value="all">Tất cả bài học (' + decks.length + ")</option>"];
    if (folders.length > 0) {
      html.push('<optgroup label="Thư mục">');
      folders.forEach((fp) => {
        const count = App.data.getDecksInFolderTree(fp).length;
        html.push(
          '<option value="folder:' +
            ui.escapeHtml(fp) +
            '">📁 ' +
            ui.escapeHtml(fp) +
            " (" +
            count +
            " bài)</option>"
        );
      });
      html.push("</optgroup>");
    }
    html.push('<optgroup label="Từng bài học">');
    decks.forEach((d) => {
      html.push(
        '<option value="deck:' +
          ui.escapeHtml(d.id) +
          '">' +
          ui.escapeHtml(d.name) +
          " (" +
          d.count +
          " từ)</option>"
      );
    });
    html.push("</optgroup>");

    els.scopeSelect.innerHTML = html.join("");
    const exists = Array.from(els.scopeSelect.options).some(
      (opt) => opt.value === progState.scopeValue
    );
    if (!exists) progState.scopeValue = "all";
    els.scopeSelect.value = progState.scopeValue;
  }

  function resolveScopeDecks() {
    if (progState.scopeValue.startsWith("deck:")) {
      const id = progState.scopeValue.slice(5);
      const d = App.data.getDeckById(id);
      return d ? [d] : [];
    }
    if (progState.scopeValue.startsWith("folder:")) {
      const fp = progState.scopeValue.slice(7);
      return App.data.getDecksInFolderTree(fp);
    }
    return App.data.getAllDecks();
  }

  function computeRowsSummary(rows, nowSec) {
    const byLevel = {};
    const byStep = {};
    srs.LEVELS.forEach((lv) => {
      byLevel[lv] = 0;
    });
    LEVEL_PILL_SPECS.forEach((spec) => {
      byStep[spec.key] = 0;
    });

    let due = 0;
    let studied = 0;
    let newCount = 0;
    let learningCount = 0;
    let knownCount = 0;
    let masteredCount = 0;

    rows.forEach((row) => {
      const p = App.data.getCardProgress(row.deckId, row.card);
      byLevel[p.lv] = (byLevel[p.lv] || 0) + 1;
      const stepKey = getFilterKey(p);
      byStep[stepKey] = (byStep[stepKey] || 0) + 1;

      if (p.lv <= 0) {
        newCount += 1;
      } else {
        studied += 1;
        if (p.lv <= 3) learningCount += 1;
        else if (p.lv <= 6) knownCount += 1;
        else masteredCount += 1;
        if (srs.isCardDue(p, nowSec)) due += 1;
      }
    });

    const stats = {
      total: rows.length,
      studied,
      due,
      newCount,
      learningCount,
      knownCount,
      masteredCount,
      masteredPct: rows.length > 0 ? Math.round((masteredCount / rows.length) * 100) : 0,
      byLevel,
      byStep,
    };
    stats.segPcts = srs.getProgressBarSegments(stats);
    return stats;
  }

  function renderSummaryAndPills(els, nowSec) {
    const stats = computeRowsSummary(progState.loadedRows, nowSec);

    if (els.summaryWrap) {
      els.summaryWrap.innerHTML =
        '<div class="prog-summary-top">' +
        "<span>Tổng: <b>" +
        stats.total +
        "</b></span>" +
        '<span>Đến hạn: <b class="txt-due">' +
        stats.due +
        "</b></span>" +
        "<span>Đã học: <b>" +
        stats.studied +
        "</b></span>" +
        "<span>Vững (Lv8–10): <b>" +
        stats.masteredCount +
        " (" +
        stats.masteredPct +
        "%)</b></span>" +
        "</div>" +
        renderProgressBarHtml(stats, false);
    }

    if (els.levelPills) {
      const pills = [
        '<button type="button" class="lv-pill' +
          (progState.levelFilter === "all" ? " is-active" : "") +
          '" data-lv="all">Tất cả (' +
          stats.total +
          ")</button>",
      ];
      LEVEL_PILL_SPECS.forEach((spec) => {
        const active = progState.levelFilter === spec.key;
        const count = (stats.byStep && stats.byStep[spec.key]) || 0;
        pills.push(
          '<button type="button" class="lv-pill lv-' +
            spec.lv +
            (active ? " is-active" : "") +
            '" data-lv="' +
            spec.key +
            '">' +
            spec.label +
            " (" +
            count +
            ")</button>"
        );
      });
      els.levelPills.innerHTML = pills.join("");
    }
  }

  function filterAndSortRows(nowSec) {
    const q = utils.normalizeKeyText(progState.searchQuery);
    const stFilter = progState.statusFilter;
    const lvFilter = progState.levelFilter;

    const out = progState.loadedRows.filter((row) => {
      const p = App.data.getCardProgress(row.deckId, row.card);
      if (!matchesLevelFilter(p, lvFilter)) return false;

      if (stFilter === "due" && !srs.isCardDue(p, nowSec)) return false;
      if (stFilter === "new" && p.lv !== 0) return false;
      if (stFilter === "learning" && (p.lv < 1 || p.lv > 3)) return false;
      if (stFilter === "known" && (p.lv < 5 || p.lv > 6)) return false;
      if (stFilter === "mastered" && p.lv < 8) return false;

      if (q) {
        const hay = utils.normalizeKeyText(
          row.card.displayMain +
            " " +
            row.card.displaySub +
            " " +
            row.card.back +
            " " +
            (row.card.note || "") +
            " " +
            row.deckName
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      const pa = App.data.getCardProgress(a.deckId, a.card);
      const pb = App.data.getCardProgress(b.deckId, b.card);
      const dueA = srs.isCardDue(pa, nowSec) ? 1 : 0;
      const dueB = srs.isCardDue(pb, nowSec) ? 1 : 0;
      if (dueB !== dueA) return dueB - dueA;
      if (dueA && dueB && pa.due !== pb.due) return pa.due - pb.due;
      if (pa.lv !== pb.lv) return pa.lv - pb.lv;
      const subA = srs.getSubStep(pa);
      const subB = srs.getSubStep(pb);
      if (subA !== subB) return subA - subB;
      return utils.naturalCompare(a.card.displayMain, b.card.displayMain);
    });

    progState.filteredRows = out;
    return out;
  }

  function buildProgressRowHtml(row, rowIdx, nowSec) {
    const p = App.data.getCardProgress(row.deckId, row.card);
    const isDue = srs.isCardDue(p, nowSec);
    const label = srs.getLevelLabel(p);
    const dueText = srs.formatDueText(p, nowSec);
    const intText = srs.formatIntervalShort(p.interval);
    const disableMinus = p.lv <= 0;

    return (
      '<article class="prog-row' +
      (isDue ? " is-due" : "") +
      '" data-row-idx="' +
      rowIdx +
      '">' +
      '<div class="prog-word">' +
      '<div class="prog-word-main">' +
      '<span class="prog-ja">' +
      ui.escapeHtml(row.card.displayMain) +
      "</span>" +
      (row.card.displaySub
        ? '<span class="prog-sub">' + ui.escapeHtml(row.card.displaySub) + "</span>"
        : "") +
      (row.card.isEdited ? '<span class="badge-edited">Đã sửa</span>' : "") +
      "</div>" +
      '<div class="prog-meaning">' +
      ui.escapeHtml(row.card.back) +
      "</div>" +
      '<div class="prog-meta">' +
      '<span class="prog-deck-tag">' +
      ui.escapeHtml(row.deckName) +
      "</span>" +
      '<span class="lv-badge lv-' +
      p.lv +
      '">' +
      ui.escapeHtml(label) +
      "</span>" +
      '<span class="prog-due-text' +
      (isDue ? " txt-due" : "") +
      '">' +
      ui.escapeHtml(dueText) +
      "</span>" +
      (p.lv > 0
        ? '<span class="prog-interval">Chu kỳ: ' + ui.escapeHtml(intText) + "</span>"
        : "") +
      '<span class="prog-counts">✓' +
      p.okCount +
      " / ✗" +
      p.wrongCount +
      "</span>" +
      "</div>" +
      "</div>" +
      '<div class="prog-actions">' +
      '<button type="button" class="btn-icon" data-p-action="speak" data-row-idx="' +
      rowIdx +
      '" title="Nghe phát âm" aria-label="Nghe phát âm">🔊</button>' +
      '<button type="button" class="btn-lv" data-p-action="lv-down" data-row-idx="' +
      rowIdx +
      '" title="Giảm bậc / bước (giữ tối thiểu Lv1 nếu đã học)"' +
      (disableMinus ? " disabled" : "") +
      ">−</button>" +
      '<button type="button" class="btn-lv" data-p-action="lv-up" data-row-idx="' +
      rowIdx +
      '" title="Tăng bậc / bước">+</button>' +
      '<button type="button" class="btn btn-sm btn-ghost" data-p-action="edit" data-row-idx="' +
      rowIdx +
      '">Sửa</button>' +
      "</div>" +
      "</article>"
    );
  }

  function renderList(resetLimit) {
    const els = getProgEls();
    if (!els.screen) return;

    if (resetLimit) progState.renderLimit = PAGE_SIZE;
    const nowSec = utils.nowSec();

    renderSummaryAndPills(els, nowSec);
    const rows = filterAndSortRows(nowSec);

    if (els.countLabel) {
      els.countLabel.textContent = "Hiển thị " + Math.min(rows.length, progState.renderLimit) + " / " + rows.length + " từ";
    }
    if (els.btnQuizFiltered) {
      els.btnQuizFiltered.disabled = rows.length === 0 || progState.loading;
      els.btnQuizFiltered.textContent = "Ôn tập danh sách (" + rows.length + ")";
    }

    if (els.loadingEl) {
      els.loadingEl.classList.toggle("hidden", !progState.loading);
    }

    if (!els.listEl) return;
    if (progState.loading) {
      els.listEl.innerHTML = "";
      if (els.moreWrap) els.moreWrap.classList.add("hidden");
      return;
    }

    if (rows.length === 0) {
      els.listEl.innerHTML = '<div class="empty-box">Không có từ nào khớp bộ lọc.</div>';
      if (els.moreWrap) els.moreWrap.classList.add("hidden");
      return;
    }

    const slice = rows.slice(0, progState.renderLimit);
    els.listEl.innerHTML = slice.map((r, i) => buildProgressRowHtml(r, i, nowSec)).join("");

    if (els.moreWrap && els.btnMore) {
      const remain = rows.length - slice.length;
      els.moreWrap.classList.toggle("hidden", remain <= 0);
      if (remain > 0) {
        els.btnMore.textContent = "Xem thêm (" + remain + " từ còn lại)";
      }
    }
  }

  function loadScopeData() {
    const token = ++progState.loadToken;
    const decks = resolveScopeDecks();
    progState.loading = true;
    renderList(true);

    App.data
      .loadMultipleDecks(decks.map((d) => d.id), false)
      .then((results) => {
        if (token !== progState.loadToken) return;
        const rows = [];
        results.forEach((res) => {
          const deck = App.data.getDeckById(res.deckId);
          const deckName = deck ? deck.name : res.deckId;
          (res.cards || []).forEach((card) => {
            rows.push({ deckId: res.deckId, deckName, card });
          });
        });
        progState.loadedRows = rows;
        progState.loading = false;
        renderList(true);
      })
      .catch((err) => {
        if (token !== progState.loadToken) return;
        progState.loading = false;
        ui.toast("Lỗi tải danh sách từ: " + (err.message || err), "error");
        renderList(true);
      });
  }

  function updateSingleRowDom(rowIdx) {
    const els = getProgEls();
    const row = progState.filteredRows[rowIdx];
    if (!row || !els.listEl) return;
    const nowSec = utils.nowSec();
    const existingEl = els.listEl.querySelector('[data-row-idx="' + rowIdx + '"]');
    if (existingEl) {
      existingEl.outerHTML = buildProgressRowHtml(row, rowIdx, nowSec);
    }
    renderSummaryAndPills(els, nowSec);
  }

  function handleProgressClick(ev) {
    const pill = ev.target.closest("[data-lv]");
    if (pill) {
      progState.levelFilter = pill.getAttribute("data-lv") || "all";
      renderList(true);
      return;
    }

    const btn = ev.target.closest("[data-p-action]");
    if (!btn) return;

    const action = btn.getAttribute("data-p-action");
    const rowIdx = Number(btn.getAttribute("data-row-idx"));
    const row = progState.filteredRows[rowIdx];
    if (!row) return;

    if (action === "speak") {
      App.audio.unlockAudio();
      App.audio.speak(row.card.speechText, { lang: "ja-JP", button: btn });
    } else if (action === "lv-up" || action === "lv-down") {
      const cur = App.data.getCardProgress(row.deckId, row.card);
      const next = srs.adjustCardLevel(cur, action === "lv-up" ? 1 : -1);
      App.data.setCardProgress(row.deckId, row.card, next);
      updateSingleRowDom(rowIdx);
      ui.toast(
        row.card.displayMain + " → " + srs.getLevelLabel(next),
        "info"
      );
    } else if (action === "edit") {
      App.edit.openEditModal(row.deckId, row.card, () => {
        updateSingleRowDom(rowIdx);
      });
    }
  }

  function bindProgressEvents() {
    const els = getProgEls();
    if (!els.screen) return;

    els.screen.addEventListener("click", handleProgressClick);

    if (els.btnBack) {
      els.btnBack.addEventListener("click", close);
    }
    if (els.scopeSelect) {
      els.scopeSelect.addEventListener("change", () => {
        progState.scopeValue = els.scopeSelect.value || "all";
        loadScopeData();
      });
    }
    if (els.searchInput) {
      els.searchInput.addEventListener("input", () => {
        progState.searchQuery = els.searchInput.value;
        if (els.searchClear) {
          els.searchClear.classList.toggle("hidden", !progState.searchQuery);
        }
        renderList(true);
      });
    }
    if (els.searchClear) {
      els.searchClear.addEventListener("click", () => {
        progState.searchQuery = "";
        if (els.searchInput) {
          els.searchInput.value = "";
          els.searchInput.focus();
        }
        els.searchClear.classList.add("hidden");
        renderList(true);
      });
    }
    if (els.statusSelect) {
      els.statusSelect.addEventListener("change", () => {
        progState.statusFilter = els.statusSelect.value || "all";
        renderList(true);
      });
    }
    if (els.btnMore) {
      els.btnMore.addEventListener("click", () => {
        progState.renderLimit += PAGE_SIZE;
        renderList(false);
      });
    }
    if (els.btnQuizFiltered) {
      els.btnQuizFiltered.addEventListener("click", () => {
        if (progState.filteredRows.length === 0 || !App.quiz) return;
        App.audio.unlockAudio();
        const items = progState.filteredRows.map((r) => ({
          deckId: r.deckId,
          deckName: r.deckName,
          card: r.card,
        }));
        App.quiz.startCustomItems(items, "Ôn theo bộ lọc (" + items.length + " từ)");
      });
    }

    window.addEventListener("app:data-synced", () => {
      if (els.screen && !els.screen.classList.contains("hidden")) {
        renderList(false);
      }
    });
  }

  function initProgress() {
    if (progState.initialized) return;
    progState.initialized = true;
    bindProgressEvents();
  }

  function open(opts) {
    initProgress();
    const o = opts || {};
    const els = getProgEls();

    if (o.deckId) progState.scopeValue = "deck:" + o.deckId;
    else if (o.folderPath) progState.scopeValue = "folder:" + utils.normalizePath(o.folderPath);
    else progState.scopeValue = "all";

    progState.statusFilter = o.status || "all";
    progState.levelFilter = o.level !== undefined ? String(o.level) : "all";
    progState.searchQuery = "";

    populateScopeOptions(els);
    if (els.statusSelect) els.statusSelect.value = progState.statusFilter;
    if (els.searchInput) els.searchInput.value = "";
    if (els.searchClear) els.searchClear.classList.add("hidden");

    ui.showScreen("screen-progress");
    loadScopeData();
  }

  function close() {
    App.audio.stop();
    ui.showScreen("screen-lobby");
    lobby.render();
  }

  const progress = {
    init: initProgress,
    open,
    close,
    render: () => renderList(false),
    refresh: loadScopeData,
  };

  App.lobby = lobby;
  App.progress = progress;
})();
