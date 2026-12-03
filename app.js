(() => {
  const els = {
    videoUrls: document.getElementById("videoUrls"),
    btnPaste: document.getElementById("btnPaste"),
    btnClear: document.getElementById("btnClear"),
    viewerCount: document.getElementById("viewerCount"),
    countPresets: document.getElementById("countPresets"),
    gridCols: document.getElementById("gridCols"),
    launchMode: document.getElementById("launchMode"),
    delaySec: document.getElementById("delaySec"),
    startPosMode: document.getElementById("startPosMode"),
    muteAll: document.getElementById("muteAll"),
    hidePreview: document.getElementById("hidePreview"),
    loopVideos: document.getElementById("loopVideos"),
    btnStart: document.getElementById("btnStart"),
    btnPauseAll: document.getElementById("btnPauseAll"),
    btnResumeAll: document.getElementById("btnResumeAll"),
    btnStop: document.getElementById("btnStop"),
    btnToggleMuteLive: document.getElementById("btnToggleMuteLive"),
    btnTogglePreviewLive: document.getElementById("btnTogglePreviewLive"),
    proxyListInput: document.getElementById("proxyListInput"),
    proxyFileInput: document.getElementById("proxyFileInput"),
    btnClearProxies: document.getElementById("btnClearProxies"),
    proxyCountLabel: document.getElementById("proxyCountLabel"),
    proxyAssignMode: document.getElementById("proxyAssignMode"),
    proxyBrowser: document.getElementById("proxyBrowser"),
    proxyHeadless: document.getElementById("proxyHeadless"),
    btnLaunchProxy: document.getElementById("btnLaunchProxy"),
    btnStopProxy: document.getElementById("btnStopProxy"),
    proxyRunningCount: document.getElementById("proxyRunningCount"),
    proxyMonitor: document.getElementById("proxyMonitor"),
    pmRunning: document.getElementById("pmRunning"),
    pmRotations: document.getElementById("pmRotations"),
    pmList: document.getElementById("pmList"),
    alertBox: document.getElementById("alertBox"),
    emptyState: document.getElementById("emptyState"),
    viewerGrid: document.getElementById("viewerGrid"),
    statTotal: document.getElementById("statTotal"),
    statPlaying: document.getElementById("statPlaying"),
    statPaused: document.getElementById("statPaused"),
  };

  let ytApiReady = false;
  let pendingStart = false;
  let viewers = []; // { id, index, videoId, player, state, muted, previewHidden, card, badge, timeEl, maskMetaEl, btnMute, btnPlay, randomSeekDone }
  let scheduledTimers = [];
  let telemetryTimer = null;
  let proxyStatusTimer = null;
  let globalMuted = true;
  let globalPreviewHidden = false;

  function parseProxies(text) {
    if (!text) return [];
    const tokens = text
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const valid = [];
    for (const token of tokens) {
      // Accept ip:port, host:port, or scheme://ip:port
      const cleaned = token.replace(/\s+/g, "");
      if (/^([a-zA-Z0-9]+:\/\/)?([^:\s]+):(\d{1,5})$/.test(cleaned)) {
        valid.push(cleaned);
      }
    }
    return valid;
  }

  function refreshProxyCounter() {
    const list = parseProxies(els.proxyListInput.value);
    els.proxyCountLabel.textContent = `${list.length} шт.`;
    return list;
  }

  function pickProxyForIndex(proxies, index, mode) {
    if (!proxies.length) return null;
    if (mode === "random") {
      return proxies[Math.floor(Math.random() * proxies.length)];
    }
    return proxies[index % proxies.length];
  }

  // YouTube IFrame API global callback
  window.onYouTubeIframeAPIReady = () => {
    ytApiReady = true;
    if (pendingStart) {
      pendingStart = false;
      startSession();
    }
  };

  // Fallback check in case API loaded before script
  if (window.YT && window.YT.Player) {
    ytApiReady = true;
  }

  function showAlert(msg) {
    if (!msg) {
      els.alertBox.classList.add("hidden");
      els.alertBox.textContent = "";
      return;
    }
    els.alertBox.textContent = msg;
    els.alertBox.classList.remove("hidden");
  }

  function extractYouTubeId(raw) {
    const input = raw.trim();
    if (!input) return null;

    if (/^[a-zA-Z0-9_-]{11}$/.test(input)) {
      return input;
    }

    try {
      const url = new URL(input.startsWith("http") ? input : `https://${input}`);
      const host = url.hostname.replace(/^www\./, "");

      if (host === "youtu.be") {
        const id = url.pathname.split("/").filter(Boolean)[0];
        return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      }

      if (host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
        const vParam = url.searchParams.get("v");
        if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) {
          return vParam;
        }
        const parts = url.pathname.split("/").filter(Boolean);
        // /shorts/ID, /live/ID, /embed/ID, /v/ID
        if (parts.length >= 2 && ["shorts", "live", "embed", "v"].includes(parts[0])) {
          const id = parts[1];
          return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
        }
      }
    } catch {
      return null;
    }

    return null;
  }

  function parseVideoIds(text) {
    const tokens = text
      .split(/[\n,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const ids = [];
    for (const token of tokens) {
      const id = extractYouTubeId(token);
      if (id) ids.push(id);
    }
    return ids;
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    return `${mins}:${String(secs).padStart(2, "0")}`;
  }

  function shuffleArray(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function applyGridColumns() {
    const val = els.gridCols.value;
    const count = viewers.length || Number(els.viewerCount.value) || 12;
    let cols = 4;

    if (val === "auto") {
      if (count <= 1) cols = 1;
      else if (count <= 4) cols = 2;
      else if (count <= 9) cols = 3;
      else if (count <= 16) cols = 4;
      else if (count <= 25) cols = 5;
      else cols = 6;
    } else {
      cols = Number(val) || 4;
    }

    els.viewerGrid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  }

  function updatePresetButtons(count) {
    els.countPresets.querySelectorAll("button").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.count) === Number(count));
    });
  }

  function clearScheduledTimers() {
    for (const t of scheduledTimers) clearTimeout(t);
    scheduledTimers = [];
  }

  function stopSession() {
    clearScheduledTimers();
    if (telemetryTimer) {
      clearInterval(telemetryTimer);
      telemetryTimer = null;
    }

    for (const v of viewers) {
      try {
        if (v.player && typeof v.player.destroy === "function") {
          v.player.destroy();
        }
      } catch {
        // ignore cleanup errors
      }
    }
    viewers = [];
    els.viewerGrid.innerHTML = "";
    els.emptyState.classList.remove("hidden");

    els.btnPauseAll.disabled = true;
    els.btnResumeAll.disabled = true;
    els.btnStop.disabled = true;
    updateStats();
  }

  function updateStats() {
    let playing = 0;
    let paused = 0;

    for (const v of viewers) {
      if (v.state === "playing") playing++;
      else if (v.state === "paused" || v.state === "buffering" || v.state === "queued") paused++;
    }

    els.statTotal.textContent = String(viewers.length);
    els.statPlaying.textContent = String(playing);
    els.statPaused.textContent = String(paused);
  }

  function setBadge(viewer, state, label) {
    viewer.state = state;
    viewer.badge.className = `badge ${state}`;
    viewer.badge.textContent = label;
    updateStats();
  }

  function applyRandomSeek(viewer) {
    if (!viewer.player || typeof viewer.player.getDuration !== "function") return;
    const duration = viewer.player.getDuration();
    if (Number.isFinite(duration) && duration > 10) {
      // Pick between 5% and 75% of video length so it doesn't immediately end
      const minT = Math.floor(duration * 0.05);
      const maxT = Math.max(minT + 1, Math.floor(duration * 0.75));
      const target = minT + Math.floor(Math.random() * (maxT - minT));
      viewer.player.seekTo(target, true);
      viewer.randomSeekDone = true;
    }
  }

  function createViewerCard(index, videoId, isMuted, isPreviewHidden, assignedProxy) {
    const mountId = `yt-player-${index}-${Date.now()}`;
    const card = document.createElement("div");
    card.className = `viewer-card${isPreviewHidden ? " preview-hidden" : ""}`;

    const proxyLabel = assignedProxy ? assignedProxy : `ID: ${videoId}`;

    card.innerHTML = `
      <div class="viewer-head">
        <div class="viewer-title">
          <span>#${index + 1}</span>
          <span class="badge queued">Ожидание</span>
        </div>
        <div class="viewer-tools">
          <button type="button" class="icon-btn btn-mute" title="Звук">${isMuted ? "🔇" : "🔊"}</button>
          <button type="button" class="icon-btn btn-play" title="Пауза / Старт">⏯</button>
          <button type="button" class="icon-btn btn-eye" title="Скрыть / Показать превью">${isPreviewHidden ? "🙈" : "👁"}</button>
        </div>
      </div>
      <div class="viewer-stage">
        <div id="${mountId}" class="yt-mount"></div>
        <div class="preview-mask">
          <div class="mask-title">Предпросмотр отключён (#${index + 1})</div>
          <div class="mask-meta">Воспроизведение активно в фоне</div>
        </div>
      </div>
      <div class="viewer-foot">
        <span class="${assignedProxy ? "foot-proxy" : "foot-id"}" title="${proxyLabel}">${assignedProxy ? `Proxy: ${assignedProxy}` : proxyLabel}</span>
        <span class="foot-time">0:00 / 0:00</span>
      </div>
    `;

    const viewer = {
      id: mountId,
      index,
      videoId,
      player: null,
      state: "queued",
      muted: isMuted,
      previewHidden: isPreviewHidden,
      randomSeekDone: false,
      card,
      badge: card.querySelector(".badge"),
      timeEl: card.querySelector(".foot-time"),
      maskMetaEl: card.querySelector(".mask-meta"),
      btnMute: card.querySelector(".btn-mute"),
      btnPlay: card.querySelector(".btn-play"),
      btnEye: card.querySelector(".btn-eye"),
    };

    viewer.btnMute.addEventListener("click", () => {
      if (!viewer.player) return;
      if (viewer.muted) {
        viewer.player.unMute();
        viewer.muted = false;
        viewer.btnMute.textContent = "🔊";
      } else {
        viewer.player.mute();
        viewer.muted = true;
        viewer.btnMute.textContent = "🔇";
      }
    });

    viewer.btnPlay.addEventListener("click", () => {
      if (!viewer.player || typeof viewer.player.getPlayerState !== "function") return;
      const st = viewer.player.getPlayerState();
      if (st === window.YT.PlayerState.PLAYING) {
        viewer.player.pauseVideo();
      } else {
        viewer.player.playVideo();
      }
    });

    viewer.btnEye.addEventListener("click", () => {
      viewer.previewHidden = !viewer.previewHidden;
      viewer.card.classList.toggle("preview-hidden", viewer.previewHidden);
      viewer.btnEye.textContent = viewer.previewHidden ? "🙈" : "👁";
    });

    els.viewerGrid.appendChild(card);
    return viewer;
  }

  function mountPlayer(viewer, options) {
    setBadge(viewer, "buffering", "Запуск...");

    viewer.player = new window.YT.Player(viewer.id, {
      videoId: viewer.videoId,
      playerVars: {
        autoplay: 1,
        mute: viewer.muted ? 1 : 0,
        controls: 1,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        origin: window.location.origin,
      },
      events: {
        onReady: (event) => {
          if (viewer.muted) event.target.mute();
          else event.target.unMute();

          if (options.startPosMode === "random") {
            // Seek after playback begins or immediately if duration is available
            applyRandomSeek(viewer);
          }
          event.target.playVideo();
        },
        onStateChange: (event) => {
          const PS = window.YT.PlayerState;
          if (event.data === PS.PLAYING) {
            if (options.startPosMode === "random" && !viewer.randomSeekDone) {
              applyRandomSeek(viewer);
            }
            setBadge(viewer, "playing", "Играет");
          } else if (event.data === PS.PAUSED) {
            setBadge(viewer, "paused", "Пауза");
          } else if (event.data === PS.BUFFERING) {
            setBadge(viewer, "buffering", "Буфер");
          } else if (event.data === PS.ENDED) {
            if (options.loopVideos) {
              viewer.randomSeekDone = false;
              if (options.startPosMode === "random") {
                applyRandomSeek(viewer);
              } else {
                event.target.seekTo(0, true);
              }
              event.target.playVideo();
            } else {
              setBadge(viewer, "paused", "Завершено");
            }
          }
        },
        onError: (event) => {
          setBadge(viewer, "error", `Ошибка ${event.data}`);
        },
      },
    });
  }

  function startSession() {
    showAlert("");
    const videoIds = parseVideoIds(els.videoUrls.value);
    if (videoIds.length === 0) {
      showAlert("Вставьте хотя бы одну корректную ссылку на YouTube (например, https://www.youtube.com/watch?v=...)");
      return;
    }

    if (!ytApiReady) {
      pendingStart = true;
      showAlert("Загрузка YouTube Player API... подождите пару секунд.");
      return;
    }

    stopSession();

    const count = Math.max(1, Math.floor(Number(els.viewerCount.value) || 12));
    els.viewerCount.value = String(count);
    updatePresetButtons(count);

    const launchMode = els.launchMode.value;
    const delayMs = Math.max(0, (Number(els.delaySec.value) || 0) * 1000);
    const startPosMode = els.startPosMode.value;
    const loopVideos = els.loopVideos.checked;
    const proxies = refreshProxyCounter();
    const proxyAssignMode = els.proxyAssignMode.value;

    globalMuted = els.muteAll.checked;
    globalPreviewHidden = els.hidePreview.checked;
    syncLiveButtons();

    els.emptyState.classList.add("hidden");
    applyGridColumns();

    // Create cards
    for (let i = 0; i < count; i++) {
      const chosenId =
        launchMode === "random"
          ? videoIds[Math.floor(Math.random() * videoIds.length)]
          : videoIds[i % videoIds.length];

      const assignedProxy = pickProxyForIndex(proxies, i, proxyAssignMode);
      const viewer = createViewerCard(i, chosenId, globalMuted, globalPreviewHidden, assignedProxy);
      viewers.push(viewer);
    }

    updateStats();
    els.btnPauseAll.disabled = false;
    els.btnResumeAll.disabled = false;
    els.btnStop.disabled = false;

    // Determine launch order & delays
    let order = viewers.map((_, idx) => idx);
    if (launchMode === "random") {
      order = shuffleArray(order);
    }

    let accumulatedDelay = 0;
    order.forEach((viewerIdx, step) => {
      if (launchMode === "simultaneous") {
        accumulatedDelay = 0;
      } else if (launchMode === "sequential") {
        accumulatedDelay = step * delayMs;
      } else {
        // random delay between 0.3x and 1.7x of configured delay
        const jitter = step === 0 ? 0 : delayMs * (0.3 + Math.random() * 1.4);
        accumulatedDelay += jitter;
      }

      const timer = setTimeout(() => {
        const v = viewers[viewerIdx];
        if (v) {
          mountPlayer(v, { startPosMode, loopVideos });
        }
      }, Math.round(accumulatedDelay));

      scheduledTimers.push(timer);
    });

    telemetryTimer = setInterval(() => {
      for (const v of viewers) {
        if (!v.player || typeof v.player.getCurrentTime !== "function") continue;
        try {
          const cur = v.player.getCurrentTime();
          const dur = v.player.getDuration();
          const text = `${formatTime(cur)} / ${formatTime(dur)}`;
          v.timeEl.textContent = text;
          if (v.previewHidden) {
            v.maskMetaEl.textContent = `${v.badge.textContent} • ${text} • ${v.muted ? "Без звука" : "Со звуком"}`;
          }
        } catch {
          // ignore while initializing
        }
      }
    }, 1000);
  }

  function syncLiveButtons() {
    els.btnToggleMuteLive.textContent = globalMuted ? "🔊 Включить звук всем" : "🔇 Выключить звук всем";
    els.btnTogglePreviewLive.textContent = globalPreviewHidden ? "👁 Показать предпросмотр" : "🙈 Скрыть предпросмотр";
  }

  // Event listeners
  els.btnPaste.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        els.videoUrls.value = els.videoUrls.value ? `${els.videoUrls.value.trim()}\n${text}` : text;
      }
    } catch {
      showAlert("Не удалось прочитать буфер обмена. Вставьте ссылку вручную (Ctrl+V).");
    }
  });

  els.btnClear.addEventListener("click", () => {
    els.videoUrls.value = "";
  });

  els.countPresets.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-count]");
    if (!btn) return;
    els.viewerCount.value = btn.dataset.count;
    updatePresetButtons(btn.dataset.count);
    applyGridColumns();
  });

  els.viewerCount.addEventListener("input", () => {
    updatePresetButtons(els.viewerCount.value);
    applyGridColumns();
  });

  els.gridCols.addEventListener("change", applyGridColumns);

  els.btnStart.addEventListener("click", startSession);
  els.btnStop.addEventListener("click", stopSession);

  els.btnPauseAll.addEventListener("click", () => {
    for (const v of viewers) {
      try {
        v.player?.pauseVideo?.();
      } catch {}
    }
  });

  els.btnResumeAll.addEventListener("click", () => {
    for (const v of viewers) {
      try {
        v.player?.playVideo?.();
      } catch {}
    }
  });

  els.btnToggleMuteLive.addEventListener("click", () => {
    globalMuted = !globalMuted;
    els.muteAll.checked = globalMuted;
    for (const v of viewers) {
      v.muted = globalMuted;
      v.btnMute.textContent = globalMuted ? "🔇" : "🔊";
      try {
        if (globalMuted) v.player?.mute?.();
        else v.player?.unMute?.();
      } catch {}
    }
    syncLiveButtons();
  });

  els.btnTogglePreviewLive.addEventListener("click", () => {
    globalPreviewHidden = !globalPreviewHidden;
    els.hidePreview.checked = globalPreviewHidden;
    for (const v of viewers) {
      v.previewHidden = globalPreviewHidden;
      v.card.classList.toggle("preview-hidden", globalPreviewHidden);
      v.btnEye.textContent = globalPreviewHidden ? "🙈" : "👁";
    }
    syncLiveButtons();
  });

  els.proxyListInput.addEventListener("input", refreshProxyCounter);

  els.btnClearProxies.addEventListener("click", () => {
    els.proxyListInput.value = "";
    els.proxyFileInput.value = "";
    refreshProxyCounter();
  });

  els.proxyFileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || "");
      els.proxyListInput.value = els.proxyListInput.value
        ? `${els.proxyListInput.value.trim()}\n${content}`
        : content;
      refreshProxyCounter();
    };
    reader.readAsText(file);
  });

  async function refreshProxyWindowStatus() {
    try {
      const res = await fetch("/api/proxy-status");
      if (!res.ok) return;
      const data = await res.json();
      const running = Number(data.running || 0);
      const totalRotations = Number(data.totalRotations || 0);
      const slots = Array.isArray(data.slots) ? data.slots : [];

      els.proxyRunningCount.textContent = String(running);
      els.btnStopProxy.disabled = running === 0;

      if (running > 0) {
        els.proxyMonitor.classList.remove("hidden");
        els.pmRunning.textContent = String(running);
        els.pmRotations.textContent = String(totalRotations);
        els.pmList.innerHTML = slots
          .map((s) => `<span class="pm-chip">#${s.slot}: ${s.proxy} (смен: ${s.rotations})</span>`)
          .join("");
      } else {
        els.proxyMonitor.classList.add("hidden");
        els.pmList.innerHTML = "";
      }
    } catch {
      // server.py may not be active if opened via static server
    }
  }

  els.btnLaunchProxy.addEventListener("click", async () => {
    showAlert("");
    const videoIds = parseVideoIds(els.videoUrls.value);
    if (videoIds.length === 0) {
      showAlert("Вставьте хотя бы одну корректную ссылку на YouTube.");
      return;
    }

    const proxies = refreshProxyCounter();
    if (proxies.length === 0) {
      showAlert("Добавьте хотя бы один прокси в формате ip:port, ip:port (или загрузите proxy-lists.txt).");
      return;
    }

    const count = Math.max(1, Math.floor(Number(els.viewerCount.value) || 12));
    els.viewerCount.value = String(count);

    const payload = {
      videoIds,
      proxies,
      count,
      launchMode: els.launchMode.value,
      delaySec: Math.max(0, Number(els.delaySec.value) || 0),
      startPosMode: els.startPosMode.value,
      mute: els.muteAll.checked,
      hidePreview: els.hidePreview.checked,
      loop: els.loopVideos.checked,
      proxyAssignMode: els.proxyAssignMode.value,
      browser: els.proxyBrowser.value,
      headless: els.proxyHeadless.checked,
    };

    els.btnLaunchProxy.disabled = true;
    try {
      const res = await fetch("/api/launch-proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        showAlert(data.error || "Ошибка запуска прокси-окон.");
      } else {
        els.proxyRunningCount.textContent = String(data.launched || 0);
        els.btnStopProxy.disabled = false;
        if (!proxyStatusTimer) {
          proxyStatusTimer = setInterval(refreshProxyWindowStatus, 3000);
        }
      }
    } catch {
      showAlert("Не удалось связаться с локальным сервером (server.py). Запустите утилиту через start.bat.");
    } finally {
      els.btnLaunchProxy.disabled = false;
    }
  });

  els.btnStopProxy.addEventListener("click", async () => {
    try {
      await fetch("/api/stop-proxy", { method: "POST" });
    } catch {}
    await refreshProxyWindowStatus();
  });

  refreshProxyCounter();
  refreshProxyWindowStatus();
  syncLiveButtons();
})();
