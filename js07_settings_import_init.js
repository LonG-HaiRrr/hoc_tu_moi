/*
 * js07_settings_import_init.js
 * - Khoi dong toan bo ung dung & tu dong dong bo an toan (startup / online / visibilitychange)
 * - Dieu khien #settings-modal (che do hoi, SRS/Quiz, TTS, 4 thanh co chu, Google Sheets, backup/reset)
 * - Dieu khien #import-modal (ho tro Quizlet ++/**, Knowt Tab/newline, JSON da schema & doc file)
 * - Phim tat Escape dong modal tren cung
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});
  const utils = App.utils;
  const ui = App.ui;

  /* ==================== PHAN TICH DU LIEU NHAP BAI MOI ==================== */

  function parseJsonDeckCards(rawText) {
    const parsed = JSON.parse(rawText);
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
        b = utils.normalizeText(item.meaning || item.definition || item.back || "");
      } else if ("hiragana" in item || "kanji" in item && !("front" in item || "term" in item || "word" in item || "jp" in item)) {
        const hira = utils.normalizeText(item.hiragana || "");
        f = extraKanji ? (hira ? hira + "\n" + extraKanji : extraKanji) : hira;
        b = utils.normalizeText(item.meaning || item.definition || item.back || "");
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
      }
      if (f && b) out.push({ front: f, back: b });
    });
    return out;
  }

  function parseDelimitedCards(text, cardSep, fieldSep) {
    const chunks = cardSep ? text.split(cardSep) : text.split("\n");
    const out = [];
    chunks.forEach((rawChunk) => {
      const chunk = String(rawChunk || "").trim();
      if (!chunk) return;
      const idx = chunk.indexOf(fieldSep);
      if (idx <= 0) return;
      const front = utils.normalizeText(chunk.slice(0, idx));
      const back = utils.normalizeText(chunk.slice(idx + fieldSep.length));
      if (front && back) out.push({ front, back });
    });
    return out;
  }

  function parseKnowtText(text) {
    const lines = text.split("\n");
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

  function parseImportText(rawText, formatMode) {
    const text = String(rawText || "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .trim();
    if (!text) return { cards: [], detected: "empty" };

    if (formatMode === "json") {
      try {
        return { cards: parseJsonDeckCards(text), detected: "JSON" };
      } catch (_err) {
        return { cards: [], detected: "JSON lỗi cú pháp" };
      }
    }

    if (formatMode === "quizlet") {
      if (text.includes("**")) {
        return {
          cards: parseDelimitedCards(text, "**", "++"),
          detected: "Quizlet (++ / **)",
        };
      }
      return {
        cards: parseDelimitedCards(text, "", "++"),
        detected: "Quizlet (++ / xuống dòng)",
      };
    }

    if (formatMode === "knowt") {
      return { cards: parseKnowtText(text), detected: "Knowt (Tab / ký hiệu)" };
    }

    // auto
    if (text.startsWith("[") || text.startsWith("{")) {
      try {
        return { cards: parseJsonDeckCards(text), detected: "JSON" };
      } catch (_err) {
        // Tiep tuc thu dinh dang van ban
      }
    }
    if (text.includes("++") && text.includes("**")) {
      return {
        cards: parseDelimitedCards(text, "**", "++"),
        detected: "Quizlet (++ / **)",
      };
    }
    // Uu tien nhan dien Knowt (Tab) truoc "++" de tranh nham tu nhu "C++"
    const nonEmptyLines = text.split("\n").filter((l) => l.trim().length > 0);
    const tabLineCount = nonEmptyLines.filter((l) => l.includes("\t")).length;
    if (tabLineCount > 0 && tabLineCount >= Math.ceil(nonEmptyLines.length * 0.5)) {
      return { cards: parseKnowtText(text), detected: "Knowt (Tab)" };
    }
    if (text.includes("++")) {
      return {
        cards: parseDelimitedCards(text, "", "++"),
        detected: "Quizlet (++ / xuống dòng)",
      };
    }
    return { cards: parseKnowtText(text), detected: "Knowt / Tab" };
  }

  /* ==================== CAI DAT (#settings-modal) ==================== */

  function getSettingsEls() {
    return {
      modal: document.getElementById("settings-modal"),
      btnClose: document.getElementById("btn-close-settings"),
      btnDone: document.getElementById("btn-settings-done"),
      quizMode: document.getElementById("set-quiz-mode"),
      sessionSize: document.getElementById("set-session-size"),
      crossCount: document.getElementById("set-cross-count"),
      crossCountVal: document.getElementById("set-cross-count-val"),
      shuffleOptions: document.getElementById("set-shuffle-options"),
      autoPlay: document.getElementById("set-auto-play"),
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
    const els = getSettingsEls();
    if (!els.syncStatusText) return;
    const st = App.storage.getState();
    const effUrl = App.storage.getEffectiveSyncUrl();

    if (!effUrl) {
      els.syncStatusText.textContent = "Chưa có URL đồng bộ.";
      return;
    }
    const modeNote = st.settings.syncUrl ? "URL riêng" : "URL mặc định từ cấu hình";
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
    if (els.crossCount) els.crossCount.value = String(s.crossCount);
    if (els.crossCountVal) els.crossCountVal.textContent = String(s.crossCount);
    if (els.shuffleOptions) els.shuffleOptions.checked = Boolean(s.shuffleOptions);
    if (els.autoPlay) els.autoPlay.checked = Boolean(s.autoPlayAudio);
    if (els.autoNext) els.autoNext.checked = Boolean(s.autoNext);
    if (els.autoNextDelay) els.autoNextDelay.value = String(s.autoNextDelayMs);
    if (els.autoNextDelayVal) {
      els.autoNextDelayVal.textContent = (s.autoNextDelayMs / 1000).toFixed(2) + "s";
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
    if (App.lobby) App.lobby.updateSyncBadge();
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
        const parsed = JSON.parse(String(reader.result || ""));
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

        // Chuan hoa truoc de dinh dang phang cu ("deckId::cardKey") van danh dau dung deckId dirty
        const normImportedProg = App.normalize.normalizeProgressMap(
          parsed.progress || parsed.decks || {}
        );
        const merged = App.storage.mergeStateInto(App.storage.getState(), parsed);
        Object.keys(normImportedProg).forEach((deckId) => {
          merged.dirtyDecks[deckId] = true;
        });
        App.storage.saveState(merged);
        ui.applyFontSizes(merged.settings);
        App.data.refreshAllLoadedEdits();
        populateSettingsForm();
        if (App.lobby) App.lobby.render();
        if (App.progress) App.progress.render();
        ui.toast("Đã gộp bản sao lưu thành công.", "ok");
      } catch (err) {
        ui.toast("Lỗi nhập sao lưu: " + (err.message || err), "error");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  function bindSettingsModal() {
    const els = getSettingsEls();
    if (!els.modal) return;

    const close = () => ui.closeModal("settings-modal");
    if (els.btnClose) els.btnClose.addEventListener("click", close);
    if (els.btnDone) els.btnDone.addEventListener("click", () => {
      saveSyncCredentialsFromInputs(true);
      close();
    });
    els.modal.addEventListener("click", (ev) => {
      if (ev.target === els.modal || ev.target.classList.contains("modal-backdrop")) {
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
    if (els.crossCount) {
      els.crossCount.addEventListener("input", () => {
        const val = Number(els.crossCount.value);
        if (els.crossCountVal) els.crossCountVal.textContent = String(val);
        App.storage.updateSettings({ crossCount: val });
      });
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

    if (els.btnResetFonts) {
      els.btnResetFonts.addEventListener("click", () => {
        App.storage.updateSettings(Object.assign({}, App.CFG.FONT_DEFAULTS));
        populateSettingsForm();
        ui.toast("Đã đặt lại cỡ chữ mặc định.", "info");
      });
    }

    if (els.autoSync) {
      els.autoSync.addEventListener("change", () => {
        App.storage.updateSettings({ autoSync: els.autoSync.checked });
      });
    }
    if (els.syncUrl) {
      els.syncUrl.addEventListener("blur", () => saveSyncCredentialsFromInputs(true));
    }
    if (els.syncToken) {
      els.syncToken.addEventListener("blur", () => saveSyncCredentialsFromInputs(true));
    }
    if (els.btnSyncSave) {
      els.btnSyncSave.addEventListener("click", () => saveSyncCredentialsFromInputs(false));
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
              "Đã kéo toàn bộ từ Sheets (cập nhật " + (res.changed || 0) + " thẻ).",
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
        App.storage.resetLocalProgress({ includeEdits: false, includeCustomDecks: false });
        if (App.lobby) App.lobby.render();
        if (App.progress) App.progress.render();
        updateSyncStatusInModal();
        ui.toast("Đã đặt lại tiến độ trên trình duyệt.", "info");
      });
    }

    window.addEventListener("app:sync-status", updateSyncStatusInModal);
  }

  /* ==================== NHAP BAI MOI (#import-modal) ==================== */

  function getImportEls() {
    return {
      modal: document.getElementById("import-modal"),
      btnClose: document.getElementById("btn-close-import"),
      btnCancel: document.getElementById("btn-import-cancel"),
      btnSubmit: document.getElementById("btn-import-submit"),
      nameInput: document.getElementById("import-deck-name"),
      folderInput: document.getElementById("import-folder"),
      formatSelect: document.getElementById("import-format"),
      fileInput: document.getElementById("import-file"),
      textarea: document.getElementById("import-textarea"),
      preview: document.getElementById("import-preview"),
    };
  }

  function updateImportPreview() {
    const els = getImportEls();
    if (!els.preview || !els.textarea) return;
    const mode = els.formatSelect ? els.formatSelect.value : "auto";
    const raw = els.textarea.value || "";
    if (!raw.trim()) {
      els.preview.textContent = "Chưa có dữ liệu.";
      els.preview.className = "import-preview";
      return;
    }
    const parsed = parseImportText(raw, mode);
    if (parsed.cards.length === 0) {
      els.preview.textContent =
        "Chưa tách được thẻ nào (" + parsed.detected + "). Kiểm tra dấu phân cách.";
      els.preview.className = "import-preview is-warn";
      return;
    }
    const sample = parsed.cards
      .slice(0, 2)
      .map((c) => c.front.replace(/\n/g, " / ") + " → " + c.back)
      .join(" | ");
    els.preview.textContent =
      "Nhận diện " +
      parsed.cards.length +
      " thẻ (" +
      parsed.detected +
      "). Ví dụ: " +
      sample;
    els.preview.className = "import-preview is-ok";
  }

  function resetImportForm() {
    const els = getImportEls();
    if (!els.modal) return;
    if (els.nameInput) els.nameInput.value = "";
    if (els.folderInput && !els.folderInput.value) els.folderInput.value = "Tự nhập";
    if (els.fileInput) els.fileInput.value = "";
    if (els.textarea) els.textarea.value = "";
    updateImportPreview();
  }

  function bindImportModal() {
    const els = getImportEls();
    if (!els.modal) return;

    const close = () => ui.closeModal("import-modal");
    if (els.btnClose) els.btnClose.addEventListener("click", close);
    if (els.btnCancel) els.btnCancel.addEventListener("click", close);
    els.modal.addEventListener("click", (ev) => {
      if (ev.target === els.modal || ev.target.classList.contains("modal-backdrop")) {
        close();
      }
    });

    if (els.textarea) {
      els.textarea.addEventListener("input", updateImportPreview);
    }
    if (els.formatSelect) {
      els.formatSelect.addEventListener("change", updateImportPreview);
    }
    if (els.fileInput) {
      els.fileInput.addEventListener("change", () => {
        const f = els.fileInput.files && els.fileInput.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          if (els.textarea) els.textarea.value = String(reader.result || "");
          if (els.nameInput && !els.nameInput.value.trim()) {
            els.nameInput.value = f.name.replace(/\.(json|txt|csv|tsv)$/i, "");
          }
          if (els.formatSelect && /\.json$/i.test(f.name)) {
            els.formatSelect.value = "json";
          }
          updateImportPreview();
        };
        reader.readAsText(f, "utf-8");
      });
    }

    if (els.btnSubmit) {
      els.btnSubmit.addEventListener("click", () => {
        const mode = els.formatSelect ? els.formatSelect.value : "auto";
        const raw = els.textarea ? els.textarea.value : "";
        const parsed = parseImportText(raw, mode);

        if (parsed.cards.length === 0) {
          ui.toast("Chưa có thẻ hợp lệ để thêm.", "error");
          return;
        }
        const deckName =
          (els.nameInput && els.nameInput.value.trim()) ||
          "Bài mới " + new Date().toLocaleDateString("vi-VN");
        const folderPath =
          (els.folderInput && els.folderInput.value.trim()) || "Tự nhập";

        const created = App.data.addCustomDeck({
          name: deckName,
          groupPath: folderPath,
          cards: parsed.cards,
        });
        if (!created) {
          ui.toast("Không tạo được bài học mới.", "error");
          return;
        }
        ui.toast(
          'Đã thêm "' + deckName + '" (' + parsed.cards.length + " từ).",
          "ok"
        );
        resetImportForm();
        close();
        if (App.lobby) App.lobby.render();
      });
    }
  }

  /* ==================== TU DONG CAP NHAT FORM KHI MO MODAL ==================== */

  function hookOpenModalRefresh() {
    const origOpen = ui.openModal;
    ui.openModal = function (modalId) {
      if (modalId === "settings-modal") populateSettingsForm();
      if (modalId === "import-modal") updateImportPreview();
      return origOpen.call(ui, modalId);
    };
  }

  /* ==================== KHOI DONG CHINH ==================== */

  function runBackgroundSyncOnStartup() {
    const st = App.storage.getState();
    if (!st.settings.autoSync || !App.storage.getEffectiveSyncUrl()) return;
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
      if (st.settings.autoSync && App.storage.getEffectiveSyncUrl()) {
        App.data.syncNow({ full: false }).catch(() => {});
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        const st = App.storage.getState();
        const hasDirty = Object.keys(st.dirtyDecks || {}).some(
          (k) => st.dirtyDecks[k]
        );
        if (hasDirty && st.settings.autoSync && App.storage.getEffectiveSyncUrl()) {
          App.data.syncNow({ full: false }).catch(() => {});
        }
      }
    });
  }

  function bootstrap() {
    const st = App.storage.loadState();
    ui.applyFontSizes(st.settings);

    hookOpenModalRefresh();
    bindSettingsModal();
    bindImportModal();
    bindGlobalEvents();

    if (App.edit && typeof App.edit.bindEditModalEvents === "function") {
      App.edit.bindEditModalEvents();
    }
    if (App.lobby) App.lobby.init();
    if (App.progress) App.progress.init();
    if (App.quiz) App.quiz.init();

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
