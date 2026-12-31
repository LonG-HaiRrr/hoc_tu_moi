/*
 * js04_audio_edit.js
 * - App.audio: Google TTS (referrerPolicy no-referrer, gán playbackRate sau load()/loadedmetadata/play(),
 *              sửa race condition unlockAudio() ngắt tiếng lần đầu, chống chồng tiếng khi timeout,
 *              sửa lỗi đọc lặp [Kanji]) + fallback Web Speech API + mở khóa iOS/Safari
 * - App.edit : hộp thoại sửa từ (#edit-modal), đồng bộ WORD_EDITS với Code.gs
 *              Xuất cả openEditModal(deckId, card, onSaved) lẫn alias open(...) cho js05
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

  function clampNum(val, min, max) {
    if (App.utils && typeof App.utils.clamp === "function") {
      return App.utils.clamp(val, min, max);
    }
    const n = Number(val);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function getAudioEl() {
    if (!audioState.el) {
      const a = new Audio();
      a.preload = "none";
      a.referrerPolicy = "no-referrer";
      audioState.el = a;
    }
    return audioState.el;
  }

  function clearAudioHandlers(el) {
    if (!el) return;
    el.onended = null;
    el.onerror = null;
    el.onloadedmetadata = null;
  }

  // Làm sạch chữ trước khi đọc TTS để không đọc dấu ngoặc / chú thích / cụm [Kanji] trùng
  function cleanTextForSpeech(rawText, lang) {
    let text = String(rawText || "").trim();
    if (!text) return "";

    text = text
      .replace(/\\n/g, " ")
      .replace(/[\r\n]+/g, " ")
      .replace(/^[-•*]+\s*/, "");

    const isJa = !lang || String(lang).toLowerCase().startsWith("ja");
    if (isJa) {
      text = text.replace(/（[^）]*）/g, " ").replace(/\([^)]*\)/g, " ");
      text = text.replace(/[「」『』【】〜～・／/]/g, " ");
      // Cụm [駅に] hoặc ［駅に］ chứa Kanji/々 -> bỏ tránh đọc lặp; chỉ giữ cụm thuần kana như [えきに]
      text = text.replace(/[\[\［]([^\]\］]+)[\]\］]/g, (_m, inner) => {
        if (/[\u3400-\u4dbf\u4e00-\u9faf\u3005]/.test(inner)) return " ";
        return /[\u3040-\u30ff]/.test(inner) ? inner : " ";
      });
      text = text.replace(/\s+/g, " ").trim();
      if (!text) {
        text = String(rawText || "")
          .replace(/[\r\n]+/g, " ")
          .replace(/[\[\]\［\］]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      }
    } else {
      text = text
        .replace(/[\[\［][^\]\］]*[\]\］]/g, " ")
        .replace(/\([^)]*\)/g, " ")
        .replace(/[~〜／/]/g, " ")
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
        // Bỏ qua lỗi trạng thái Safari
      }
      clearAudioHandlers(audioState.el);
    }
    try {
      if (window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    } catch (_err) {
      // Bỏ qua
    }
    setButtonPlaying(null, false);
  }

  function unlockAudio() {
    if (audioState.unlocked) return;
    const el = getAudioEl();
    const token = audioState.playToken;
    try {
      el.muted = true;
      el.src = SILENT_WAV;
      const p = el.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          // Chỉ pause khi chưa có lệnh speak() nào chen vào cùng phần tử Audio
          if (audioState.playToken === token && el.src === SILENT_WAV) {
            try {
              el.pause();
            } catch (_err) {
              // Bỏ qua lỗi trạng thái Safari
            }
            el.muted = false;
          }
          audioState.unlocked = true;
        }).catch(() => {
          if (audioState.playToken === token) {
            el.muted = false;
          }
        });
      } else {
        el.muted = false;
        audioState.unlocked = true;
      }
    } catch (_err) {
      el.muted = false;
    }
  }

  function resolveGoogleTtsLang(lang) {
    const low = String(lang || "ja-JP").toLowerCase();
    if (low.startsWith("vi")) return "vi";
    if (low.startsWith("en")) return "en";
    return "ja";
  }

  function speakChunkViaGoogleTts(chunk, lang, rate, token) {
    return new Promise((resolve, reject) => {
      if (token !== audioState.playToken) return resolve(false);

      const el = getAudioEl();
      const safeRate = clampNum(rate || 1.0, 0.6, 1.5);
      const tl = resolveGoogleTtsLang(lang);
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
        clearAudioHandlers(el);
        if (!ok && token === audioState.playToken) {
          try {
            el.pause();
          } catch (_e) {
            // Bỏ qua lỗi trạng thái Safari
          }
        }
        if (ok) resolve(true);
        else reject(err || new Error("Google TTS lỗi"));
      };

      el.onended = () => finish(true);
      el.onerror = () =>
        finish(false, new Error("Không tải được luồng Google TTS"));
      el.onloadedmetadata = () => {
        if (token === audioState.playToken) {
          el.playbackRate = safeRate;
        }
      };

      try {
        el.pause();
        el.muted = false;
        el.referrerPolicy = "no-referrer";
        el.src = url;
        // Gán tốc độ sau load() vì load() trên một số trình duyệt reset playbackRate về 1.0
        el.load();
        el.defaultPlaybackRate = safeRate;
        el.playbackRate = safeRate;

        audioState.safetyTimer = setTimeout(() => {
          finish(false, new Error("Quá thời gian phát Google TTS"));
        }, 9000);

        const playPromise = el.play();
        if (playPromise && typeof playPromise.then === "function") {
          playPromise
            .then(() => {
              if (token === audioState.playToken) {
                el.playbackRate = safeRate;
              }
            })
            .catch((err) => finish(false, err));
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
      chain = chain.then((prevOk) => {
        if (!prevOk || token !== audioState.playToken) return false;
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
      /google|kyoko|otoya|haruka|nanami|microsoft|linh|\ban\b/i.test(v.name || "")
    );
    return preferred || matching[0];
  }

  function speakViaWebSpeech(cleanText, lang, rate, token) {
    return new Promise((resolve, reject) => {
      if (token !== audioState.playToken) return resolve(false);
      if (
        !window.speechSynthesis ||
        typeof SpeechSynthesisUtterance !== "function"
      ) {
        return reject(new Error("Trình duyệt không hỗ trợ Web Speech."));
      }

      let settled = false;
      let utt = null;
      const finish = (ok, err) => {
        if (settled) return;
        settled = true;
        clearSafetyTimer();
        if (utt) {
          utt.onend = null;
          utt.onerror = null;
        }
        if (ok) resolve(true);
        else reject(err || new Error("Web Speech lỗi"));
      };

      try {
        window.speechSynthesis.cancel();
        utt = new SpeechSynthesisUtterance(cleanText);
        utt.lang = lang || "ja-JP";
        utt.rate = clampNum(rate || 1.0, 0.6, 1.5);
        const voice = pickVoice(utt.lang);
        if (voice) utt.voice = voice;

        utt.onend = () => finish(true);
        utt.onerror = (ev) =>
          finish(
            false,
            new Error(ev && ev.error ? ev.error : "speech_error")
          );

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
    const rate =
      opts.rate !== undefined ? opts.rate : st.settings.ttsRate || 1.0;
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
          if (!silentFail && App.ui) {
            App.ui.toast("Không phát được âm thanh trên thiết bị này.", "error");
          }
          console.warn("[Audio]", err);
        }
        return false;
      });
  }

  /* ==================== MODAL SỬA TỪ VỰNG ==================== */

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

  function clearEditState() {
    editState.deckId = null;
    editState.card = null;
    editState.onSaved = null;
  }

  function bindEditModalEvents() {
    if (editState.bound) return;
    const els = getEditEls();
    if (!els.modal) return;
    editState.bound = true;

    const close = () => {
      clearEditState();
      App.ui.closeModal("edit-modal");
    };

    if (els.btnClose) els.btnClose.addEventListener("click", close);
    if (els.btnCancel) els.btnCancel.addEventListener("click", close);

    els.modal.addEventListener("click", (ev) => {
      if (
        ev.target === els.modal ||
        ev.target.classList.contains("modal-backdrop")
      ) {
        close();
      }
    });

    if (els.btnSave) {
      els.btnSave.addEventListener("click", () => {
        if (!editState.deckId || !editState.card) return;
        const targetDeckId = editState.deckId;
        const targetCard = editState.card;
        const callback = editState.onSaved;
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
              targetDeckId,
              targetCard,
              newFront,
              newBack
            )
          )
          .then((res) => {
            if (res && res.trial) {
              App.ui.toast(
                "Đã sửa tạm trong chế độ Học thử (không lưu về máy/Sheets).",
                "info"
              );
            } else {
              App.ui.toast(
                res && res.synced
                  ? "Đã lưu & gửi lên Google Sheets (WORD_EDITS)."
                  : "Đã lưu cục bộ (chưa gửi được lên Sheets).",
                res && res.synced ? "ok" : "info"
              );
            }
            if (typeof callback === "function") {
              callback(targetCard);
            }
            close();
          })
          .catch((err) => {
            App.ui.toast(
              (err && err.message) || "Không lưu được bản sửa.",
              "error"
            );
          })
          .finally(() => {
            els.btnSave.disabled = false;
          });
      });
    }

    if (els.btnRevert) {
      els.btnRevert.addEventListener("click", () => {
        if (!editState.deckId || !editState.card) return;
        const targetDeckId = editState.deckId;
        const targetCard = editState.card;
        const callback = editState.onSaved;

        els.btnRevert.disabled = true;
        Promise.resolve()
          .then(() => App.data.revertEdit(targetDeckId, targetCard))
          .then((res) => {
            if (res && res.trial) {
              App.ui.toast(
                "Đã khôi phục gốc trong chế độ Học thử.",
                "info"
              );
            } else {
              App.ui.toast(
                res && res.synced
                  ? "Đã khôi phục gốc và xóa bản chờ trên Sheets."
                  : "Đã khôi phục gốc trên máy.",
                "info"
              );
            }
            if (typeof callback === "function") {
              callback(targetCard);
            }
            close();
          })
          .catch((err) => {
            App.ui.toast(
              (err && err.message) || "Không khôi phục được bản gốc.",
              "error"
            );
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
      els.meta.textContent = deckId + " • key: " + (card.key || card.cardKey || "");
    }
    if (els.front) els.front.value = card.front || card.origFront || "";
    if (els.back) els.back.value = card.back || card.origBack || "";
    if (els.btnRevert) {
      els.btnRevert.classList.toggle(
        "hidden",
        !card.isEdited && !card.editRecord
      );
    }

    App.ui.openModal("edit-modal");
    if (els.front) {
      setTimeout(() => els.front.focus(), 40);
    }
  }

  // Hỗ trợ cả App.edit.open({ deckId, card, onSaved }) từ js05 lẫn tham số rời
  function open(arg1, cardArg, onSavedArg) {
    if (arg1 && typeof arg1 === "object" && arg1.deckId) {
      return openEditModal(arg1.deckId, arg1.card, arg1.onSaved);
    }
    return openEditModal(arg1, cardArg, onSavedArg);
  }

  App.audio = {
    cleanTextForSpeech,
    unlockAudio,
    speak,
    playText: (text, lang, options) =>
      speak(text, Object.assign({ lang: lang || "ja-JP" }, options || {})),
    stop: stopAudio,
  };

  App.edit = {
    open,
    openEditModal,
    bindEditModalEvents,
  };
})();
