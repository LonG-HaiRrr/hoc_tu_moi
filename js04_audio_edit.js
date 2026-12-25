/*
 * js04_audio_edit.js
 * - App.audio: Google TTS (referrerPolicy no-referrer, khong goi currentTime=0 truoc metadata)
 *              + fallback Web Speech API + mo khoa am thanh an toan tren iOS/Safari
 * - App.edit: hop thoai sua tu (#edit-modal), dong bo WORD_EDITS voi Code.gs
 */
(function () {
  "use strict";

  const App = (window.App = window.App || {});

  const SILENT_WAV =
    "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

  const audioState = {
    unlocked: false,
    el: null,
    playToken: 0,
    activeBtn: null,
    safetyTimer: null,
  };

  function getAudioEl() {
    if (!audioState.el) {
      const a = new Audio();
      a.preload = "none";
      a.referrerPolicy = "no-referrer";
      audioState.el = a;
    }
    return audioState.el;
  }

  // Lam sach chu truoc khi doc TTS de khong doc dau ngoac / chu thich ngu phap
  function cleanTextForSpeech(rawText, lang) {
    let text = String(rawText || "").trim();
    if (!text) return "";

    text = text
      .replace(/\\n/g, " ")
      .replace(/[\r\n]+/g, " ")
      .replace(/^[-•*]+\s*/, "");

    const isJa = !lang || String(lang).toLowerCase().startsWith("ja");
    if (isJa) {
      // Lay dong dau neu con lan ca 2 dong
      text = text.replace(/（[^）]*）/g, " ").replace(/\([^)]*\)/g, " ");
      text = text.replace(/[「」『』【】〜～・]/g, " ");
      // Neu la "[えきに]つきます[駅に] 着きます" -> giu phan kana dau tien truoc khoang trang kanji lap
      text = text.replace(/\[([^\]]+)\]/g, (m, inner) =>
        /[\u3040-\u30ff]/.test(inner) ? inner : " "
      );
      text = text.replace(/\s+/g, " ").trim();
      // Neu phan con lai qua ngan/rong thi quay ve chuoi goc da bo xuong dong
      if (!text) {
        text = String(rawText || "").replace(/[\r\n]+/g, " ").trim();
      }
    } else {
      text = text
        .replace(/\[[^\]]*\]/g, " ")
        .replace(/\([^)]*\)/g, " ")
        .replace(/[~〜]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }
    return text;
  }

  function splitSpeechChunks(text, maxLen) {
    const limit = maxLen || 170;
    if (text.length <= limit) return [text];
    const parts = [];
    let rest = text;
    while (rest.length > limit) {
      let cut = rest.lastIndexOf("。", limit);
      if (cut < 20) cut = rest.lastIndexOf(",", limit);
      if (cut < 20) cut = rest.lastIndexOf(" ", limit);
      if (cut < 20) cut = limit;
      parts.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) parts.push(rest);
    return parts.filter(Boolean);
  }

  function setButtonPlaying(btn, isPlaying) {
    if (audioState.activeBtn && audioState.activeBtn !== btn) {
      audioState.activeBtn.classList.remove("is-playing");
      audioState.activeBtn = null;
    }
    if (!btn) return;
    btn.classList.toggle("is-playing", Boolean(isPlaying));
    audioState.activeBtn = isPlaying ? btn : null;
  }

  function clearSafetyTimer() {
    if (audioState.safetyTimer) {
      clearTimeout(audioState.safetyTimer);
      audioState.safetyTimer = null;
    }
  }

  function stopAudio() {
    audioState.playToken += 1;
    clearSafetyTimer();
    if (audioState.el) {
      try {
        audioState.el.pause();
        if (audioState.el.readyState >= 1) {
          audioState.el.currentTime = 0;
        }
      } catch (_err) {
        // Bo qua loi trang thai Safari
      }
      audioState.el.onended = null;
      audioState.el.onerror = null;
    }
    try {
      if (window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    } catch (_err) {
      // Bo qua
    }
    setButtonPlaying(null, false);
  }

  // Chi dat unlocked = true khi trinh duyet thuc su cho phep play() thanh cong
  function unlockAudio() {
    if (audioState.unlocked) return;
    const el = getAudioEl();
    try {
      el.muted = true;
      el.src = SILENT_WAV;
      const p = el.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          el.pause();
          el.muted = false;
          audioState.unlocked = true;
        }).catch(() => {
          el.muted = false;
        });
      } else {
        el.muted = false;
        audioState.unlocked = true;
      }
    } catch (_err) {
      el.muted = false;
    }
  }

  function speakChunkViaGoogleTts(chunk, lang, rate, token) {
    return new Promise((resolve, reject) => {
      if (token !== audioState.playToken) return resolve(false);

      const el = getAudioEl();
      const tl = String(lang || "ja-JP").toLowerCase().startsWith("vi")
        ? "vi"
        : "ja";
      const url =
        "https://translate.google.com/translate_tts?ie=UTF-8&tl=" +
        tl +
        "&client=tw-ob&q=" +
        encodeURIComponent(chunk);

      let settled = false;
      const finish = (ok, err) => {
        if (settled) return;
        settled = true;
        clearSafetyTimer();
        el.onended = null;
        el.onerror = null;
        if (ok) resolve(true);
        else reject(err || new Error("Google TTS lỗi"));
      };

      el.onended = () => finish(true);
      el.onerror = () => finish(false, new Error("Không tải được luồng Google TTS"));

      try {
        el.pause();
        el.muted = false;
        el.referrerPolicy = "no-referrer";
        el.src = url;
        el.playbackRate = App.utils.clamp(rate || 1.0, 0.6, 1.5);
        // KHONG goi el.currentTime = 0 ngay sau khi doi src de tranh InvalidStateError tren Safari/iOS
        el.load();

        audioState.safetyTimer = setTimeout(() => {
          finish(false, new Error("Quá thời gian phát Google TTS"));
        }, 9000);

        const playPromise = el.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch((err) => finish(false, err));
        }
      } catch (err) {
        finish(false, err);
      }
    });
  }

  function speakViaGoogleTts(cleanText, lang, rate, token) {
    const chunks = splitSpeechChunks(cleanText, 170);
    let chain = Promise.resolve(true);
    chunks.forEach((ch) => {
      chain = chain.then(() => {
        if (token !== audioState.playToken) return false;
        return speakChunkViaGoogleTts(ch, lang, rate, token);
      });
    });
    return chain;
  }

  function pickVoice(lang) {
    if (!window.speechSynthesis) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    const targetPrefix = String(lang || "ja-JP").toLowerCase().slice(0, 2);
    const matching = voices.filter((v) =>
      String(v.lang || "").toLowerCase().startsWith(targetPrefix)
    );
    if (matching.length === 0) return null;

    const preferred = matching.find((v) =>
      /google|kyoko|otoya|haruka|nanami|microsoft|linh|an/i.test(v.name || "")
    );
    return preferred || matching[0];
  }

  function speakViaWebSpeech(cleanText, lang, rate, token) {
    return new Promise((resolve, reject) => {
      if (token !== audioState.playToken) return resolve(false);
      if (!window.speechSynthesis || typeof SpeechSynthesisUtterance !== "function") {
        return reject(new Error("Trình duyệt không hỗ trợ Web Speech."));
      }

      let settled = false;
      const finish = (ok, err) => {
        if (settled) return;
        settled = true;
        clearSafetyTimer();
        if (ok) resolve(true);
        else reject(err || new Error("Web Speech lỗi"));
      };

      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(cleanText);
        utt.lang = lang || "ja-JP";
        utt.rate = App.utils.clamp(rate || 1.0, 0.6, 1.5);
        const voice = pickVoice(utt.lang);
        if (voice) utt.voice = voice;

        utt.onend = () => finish(true);
        utt.onerror = (ev) => finish(false, new Error(ev && ev.error ? ev.error : "speech_error"));

        audioState.safetyTimer = setTimeout(() => {
          finish(true);
        }, Math.max(6000, cleanText.length * 260));

        window.speechSynthesis.speak(utt);
      } catch (err) {
        finish(false, err);
      }
    });
  }

  function speak(rawText, options) {
    const opts = options || {};
    const lang = opts.lang || "ja-JP";
    const st = App.storage.getState();
    const rate = opts.rate !== undefined ? opts.rate : st.settings.ttsRate || 1.0;
    const engine = opts.engine || st.settings.ttsEngine || "auto";
    const btn = opts.button || null;
    const silentFail = Boolean(opts.silentFail);

    const clean = cleanTextForSpeech(rawText, lang);
    if (!clean) {
      setButtonPlaying(null, false);
      return Promise.resolve(false);
    }

    stopAudio();
    const token = audioState.playToken;
    setButtonPlaying(btn, true);

    let job;
    if (engine === "google") {
      job = speakViaGoogleTts(clean, lang, rate, token);
    } else if (engine === "webspeech") {
      job = speakViaWebSpeech(clean, lang, rate, token);
    } else {
      job = speakViaGoogleTts(clean, lang, rate, token).catch(() => {
        if (token !== audioState.playToken) return false;
        return speakViaWebSpeech(clean, lang, rate, token);
      });
    }

    return job
      .then((ok) => {
        if (token === audioState.playToken) {
          setButtonPlaying(null, false);
        }
        return Boolean(ok);
      })
      .catch((err) => {
        if (token === audioState.playToken) {
          setButtonPlaying(null, false);
          if (!silentFail) {
            App.ui.toast("Không phát được âm thanh trên thiết bị này.", "error");
          }
          console.warn("[Audio]", err);
        }
        return false;
      });
  }

  /* ==================== MODAL SUA TU VUNG ==================== */

  const editState = {
    deckId: null,
    card: null,
    bound: false,
    onSaved: null,
  };

  function getEditEls() {
    return {
      modal: document.getElementById("edit-modal"),
      meta: document.getElementById("edit-meta"),
      front: document.getElementById("edit-front"),
      back: document.getElementById("edit-back"),
      btnSave: document.getElementById("btn-edit-save"),
      btnCancel: document.getElementById("btn-edit-cancel"),
      btnRevert: document.getElementById("btn-edit-revert"),
      btnClose: document.getElementById("btn-close-edit"),
    };
  }

  function bindEditModalEvents() {
    if (editState.bound) return;
    const els = getEditEls();
    if (!els.modal) return;
    editState.bound = true;

    const close = () => App.ui.closeModal("edit-modal");

    if (els.btnClose) els.btnClose.addEventListener("click", close);
    if (els.btnCancel) els.btnCancel.addEventListener("click", close);

    els.modal.addEventListener("click", (ev) => {
      if (ev.target === els.modal || ev.target.classList.contains("modal-backdrop")) {
        close();
      }
    });

    if (els.btnSave) {
      els.btnSave.addEventListener("click", () => {
        if (!editState.deckId || !editState.card) return;
        const newFront = els.front ? els.front.value : "";
        const newBack = els.back ? els.back.value : "";

        if (!newFront.trim() || !newBack.trim()) {
          App.ui.toast("Không được để trống mặt trước hoặc mặt sau.", "error");
          return;
        }

        els.btnSave.disabled = true;
        Promise.resolve()
          .then(() =>
            App.data.applyAndSaveEdit(
              editState.deckId,
              editState.card,
              newFront,
              newBack
            )
          )
          .then((res) => {
            App.ui.toast(
              res.synced
                ? "Đã lưu & gửi lên Google Sheets (WORD_EDITS)."
                : "Đã lưu cục bộ (chưa gửi được lên Sheets).",
              res.synced ? "ok" : "info"
            );
            if (typeof editState.onSaved === "function") {
              editState.onSaved(editState.card);
            }
            close();
          })
          .catch((err) => {
            App.ui.toast(err.message || "Không lưu được bản sửa.", "error");
          })
          .finally(() => {
            els.btnSave.disabled = false;
          });
      });
    }

    if (els.btnRevert) {
      els.btnRevert.addEventListener("click", () => {
        if (!editState.deckId || !editState.card) return;
        els.btnRevert.disabled = true;
        App.data
          .revertEdit(editState.deckId, editState.card)
          .then((res) => {
            App.ui.toast(
              res.synced
                ? "Đã khôi phục gốc và xóa bản chờ trên Sheets."
                : "Đã khôi phục gốc trên máy.",
              "info"
            );
            if (typeof editState.onSaved === "function") {
              editState.onSaved(editState.card);
            }
            close();
          })
          .finally(() => {
            els.btnRevert.disabled = false;
          });
      });
    }
  }

  function openEditModal(deckId, card, onSaved) {
    if (!deckId || !card) return;
    bindEditModalEvents();
    const els = getEditEls();
    if (!els.modal) {
      App.ui.toast("Thiếu hộp thoại #edit-modal trong index.html.", "error");
      return;
    }

    editState.deckId = deckId;
    editState.card = card;
    editState.onSaved = typeof onSaved === "function" ? onSaved : null;

    if (els.meta) {
      els.meta.textContent = deckId + " • key: " + card.key;
    }
    if (els.front) els.front.value = card.front || card.origFront || "";
    if (els.back) els.back.value = card.back || card.origBack || "";
    if (els.btnRevert) {
      els.btnRevert.classList.toggle("hidden", !card.isEdited && !card.editRecord);
    }

    App.ui.openModal("edit-modal");
    if (els.front) {
      setTimeout(() => els.front.focus(), 40);
    }
  }

  App.audio = {
    cleanTextForSpeech,
    unlockAudio,
    speak,
    stop: stopAudio,
  };

  App.edit = {
    openEditModal,
    bindEditModalEvents,
  };
})();
