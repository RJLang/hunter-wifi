(() => {
  "use strict";

  const token = document.querySelector('meta[name="c90-token"]').content;
  const STREAM_ID = 1;
  const MAX_SLOTS = 9;
  const SETTINGS_KEY = "c90-dashboard-layout-v1";
  const ON_DEMAND_LIVE_MS = 60_000;
  const ON_DEMAND_REFRESH_MS = 60 * 60 * 1000;
  const liveOnly = new URLSearchParams(location.search).get("mode") === "live";
  if (liveOnly) document.documentElement.classList.add("live-only");

  const statusElement = document.querySelector("#connection-status");
  const grid = document.querySelector("#camera-grid");
  const layoutSelect = document.querySelector("#layout-select");
  const layoutButtons = [...document.querySelectorAll(".layout-button")];
  const layoutStatus = document.querySelector("#layout-status");
  const liveView = document.querySelector("#live-view");
  const recordingsView = document.querySelector("#recordings-view");
  const recordingResults = document.querySelector("#recording-results");
  const playbackGrid = document.querySelector("#playback-grid");
  const playbackStatus = document.querySelector("#playback-status");
  const downloadStatus = document.querySelector("#download-status");
  const stopPlaybackButton = document.querySelector("#stop-playback");
  const playbackPauseButton = document.querySelector("#pause-playback");
  const playbackSeek = document.querySelector("#playback-seek");
  const playbackTime = document.querySelector("#playback-time");
  const seekBackButton = document.querySelector("#seek-back");
  const seekForwardButton = document.querySelector("#seek-forward");
  const searchCamera = document.querySelector("#search-camera");
  const searchDate = document.querySelector("#search-date");
  const activityTimeline = document.querySelector("#activity-timeline");
  const rangeDate = document.querySelector("#range-date");
  const rangeStart = document.querySelector("#range-start");
  const rangeEnd = document.querySelector("#range-end");
  const playbackChecks = document.querySelector("#playback-camera-checks");

  let connection = null;
  let connectionGeneration = 0;
  let authenticated = false;
  let pendingCredential = null;
  let nvrConfiguration = null;
  let connectionAttempts = 0;
  let playbackActive = false;
  let playbackTimer = null;
  let playbackDurationMs = 0;
  let playbackFramesStarted = false;
  let playbackStartupTimer = null;
  let playbackCompletion = null;
  let playbackResumeAfterStop = true;
  let playbackContext = null;
  let playbackPaused = false;
  let playbackPosition = 0;
  let playbackClock = null;
  let playbackClockStartedAt = null;
  let playbackPauseStartedAt = null;
  let gridBuildCancelled = false;
  let searchTimer = null;
  let downloadSession = null;
  const cameraSockets = new Map();
  const playbackSockets = new Map();
  const openChannels = new Map();
  const slots = [];

  function loadSettings() {
    try {
      const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      return {
        layout: [1, 4, 6, 9].includes(stored.layout) ? stored.layout : 4,
        channels: Array.isArray(stored.channels)
          ? stored.channels.map(Number)
          : [0, 1, 2, 3, 4, 5],
        paused: Array.isArray(stored.paused) ? stored.paused.map(Boolean) : [],
        keepLive: Array.isArray(stored.keepLive) ? stored.keepLive.map(Boolean) : []
      };
    } catch {
      return {
        layout: 4,
        channels: [0, 1, 2, 3, 4, 5],
        paused: [],
        keepLive: []
      };
    }
  }

  const settings = loadSettings();

  function saveSettings() {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        layout: Number(layoutSelect.value),
        channels: slots.map((slot) => Number(slot.select.value)),
        paused: slots.map((slot) => slot.cameraFourPaused),
        keepLive: slots.map((slot) => slot.keepLive)
      })
    );
  }

  function isOnDemandCamera(channel) {
    return channel !== 3;
  }

  function slotChannel(slot) {
    return Number(slot.select.value);
  }

  function slotIsLive(slot) {
    return isOnDemandCamera(slotChannel(slot)) ? slot.live : !slot.paused;
  }

  function cameraOptions(selected) {
    return Array.from(
      { length: 10 },
      (_, channel) =>
        `<option value="${channel}"${
          channel === selected ? " selected" : ""
        }>Camera ${channel + 1}</option>`
    ).join("");
  }

  function visibleSlotCount() {
    return Number(layoutSelect.value);
  }

  function updateLayoutButtons() {
    const count = visibleSlotCount();
    for (const button of layoutButtons) {
      button.classList.toggle("active", Number(button.dataset.layout) === count);
    }
    layoutStatus.textContent = `${count} ${count === 1 ? "camera" : "cameras"}`;
  }

  function isSlotVisible(index) {
    return index < visibleSlotCount();
  }

  for (let index = 0; index < MAX_SLOTS; index += 1) {
    const selectedChannel =
      Number.isInteger(settings.channels[index]) &&
      settings.channels[index] >= 0 &&
      settings.channels[index] <= 9
        ? settings.channels[index]
        : index;
    const article = document.createElement("article");
    article.className = "tile";
    article.innerHTML = `
      <div class="tile-head">
        <select aria-label="Camera for grid position ${index + 1}">${cameraOptions(
          selectedChannel
        )}</select>
        <button class="pause secondary">Pause</button>
        <label class="keep-live hidden"><input type="checkbox"> Keep live</label>
        <span class="camera-state">Waiting</span>
      </div>
      <img src="/camera/${selectedChannel}/snapshot.jpg" alt="Camera ${selectedChannel + 1} live view">
      <div class="tile-foot">
        <span>Substream</span>
        <button class="record">Record</button>
        <button class="stop-recording danger" disabled>Stop</button>
      </div>`;
    grid.appendChild(article);
    const slot = {
      index,
      article,
      select: article.querySelector("select"),
      image: article.querySelector("img"),
      state: article.querySelector(".camera-state"),
      pause: article.querySelector(".pause"),
      keep: article.querySelector(".keep-live"),
      keepInput: article.querySelector(".keep-live input"),
      record: article.querySelector(".record"),
      stop: article.querySelector(".stop-recording"),
      cameraFourPaused: selectedChannel === 3 && Boolean(settings.paused[index]),
      paused: selectedChannel === 3 && Boolean(settings.paused[index]),
      live: isOnDemandCamera(selectedChannel) && Boolean(settings.keepLive[index]),
      keepLive: isOnDemandCamera(selectedChannel) && Boolean(settings.keepLive[index]),
      liveTimer: null,
      awaitingFrame: true,
      streamGeneration: 0,
      displayChannel: null,
      displayMode: null
    };
    slot.select.addEventListener("change", () => {
      slot.streamGeneration += 1;
      clearLiveTimer(slot);
      const selected = slotChannel(slot);
      slot.live = false;
      slot.keepLive = false;
      slot.paused = selected === 3 ? slot.cameraFourPaused : false;
      slot.awaitingFrame = true;
      slot.image.removeAttribute("src");
      slot.displayChannel = null;
      slot.displayMode = null;
      slot.state.textContent = "Opening";
      const generation = slot.streamGeneration;
      window.setTimeout(() => {
        if (
          slot.streamGeneration === generation &&
          slot.awaitingFrame &&
          slotIsLive(slot) &&
          isSlotVisible(slot.index)
        ) {
          slot.state.textContent = "No signal";
        }
      }, 5000);
      saveSettings();
      syncLiveChannels();
    });
    slot.pause.addEventListener("click", () => {
      if (isOnDemandCamera(slotChannel(slot))) {
        setSolarLive(slot, !slot.live);
      } else {
        slot.paused = !slot.paused;
        slot.cameraFourPaused = slot.paused;
        saveSettings();
        syncLiveChannels();
      }
    });
    slot.keepInput.addEventListener("change", () => {
      if (!isOnDemandCamera(slotChannel(slot))) return;
      slot.keepLive = slot.keepInput.checked;
      if (slot.keepLive && !slot.live) slot.live = true;
      scheduleLiveTimeout(slot);
      saveSettings();
      syncLiveChannels();
    });
    slot.image.addEventListener("click", () => {
      if (slot.image.src) slot.image.requestFullscreen?.();
    });
    slot.image.addEventListener("load", () => {
      if (slot.displayChannel !== slotChannel(slot)) return;
      slot.awaitingFrame = false;
      if (
        slot.displayMode === "live" &&
        slotIsLive(slot) &&
        isSlotVisible(slot.index)
      ) {
        slot.state.textContent = "Live";
      } else if (slot.displayMode === "snapshot" && !slotIsLive(slot)) {
        slot.state.textContent = "Last live frame";
      }
    });
    slot.image.addEventListener("error", () => {
      if (
        slot.displayChannel === slotChannel(slot) &&
        slot.displayMode === "snapshot" &&
        !slotIsLive(slot)
      ) {
        slot.state.textContent = "No captured frame";
      }
    });
    slot.record.addEventListener("click", () =>
      setRecording(Number(slot.select.value), true)
    );
    slot.stop.addEventListener("click", () =>
      setRecording(Number(slot.select.value), false)
    );
    slots.push(slot);
  }

  layoutSelect.value = String(settings.layout);
  updateLayoutButtons();
  layoutSelect.addEventListener("change", () => {
    updateLayoutButtons();
    saveSettings();
    syncLiveChannels();
  });
  for (const button of layoutButtons) {
    button.addEventListener("click", () => {
      layoutSelect.value = button.dataset.layout;
      layoutSelect.dispatchEvent(new Event("change"));
    });
  }

  searchCamera.innerHTML = cameraOptions(0);
  const today = new Date().toLocaleDateString("en-CA");
  searchDate.value = today;
  rangeDate.value = today;
  for (let channel = 0; channel < 10; channel += 1) {
    const label = document.createElement("label");
    label.innerHTML = `<input type="checkbox" value="${channel}"${
      channel < 4 ? " checked" : ""
    }> Camera ${channel + 1}`;
    playbackChecks.appendChild(label);
    label.querySelector("input").addEventListener("change", (event) => {
      const checked = selectedPlaybackChannels();
      if (checked.length > 4) {
        event.target.checked = false;
        setStatus("Select no more than four playback cameras.");
      }
    });
  }

  if (liveOnly) {
    document.querySelector("#record-all").classList.add("hidden");
    document.querySelector("#stop-all").classList.add("hidden");
    for (const slot of slots) {
      slot.record.classList.add("hidden");
      slot.stop.classList.add("hidden");
    }
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      cache: "no-store",
      headers: {
        "X-C90-Token": token,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers
      }
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
    return body;
  }

  function setStatus(message) {
    statusElement.textContent = message;
  }

  function channelSelection(channels) {
    const highest = Math.max(...channels);
    const selection = new Array(highest + 1).fill(-1);
    for (const channel of channels) selection[channel] = channel;
    return selection;
  }

  function encodingCode(encoding) {
    return encoding === "H264"
      ? 1
      : encoding === "H265"
        ? 2
        : encoding === "AAC"
          ? 3
          : encoding === "G711A"
            ? 4
          : 0;
  }

  function sendFrame(socket, frameType, encoding, data) {
    const code = encodingCode(encoding);
    if (!socket || socket.readyState !== WebSocket.OPEN || !code) return;
    if (socket.bufferedAmount > 8 * 1024 * 1024 && frameType !== 1) return;
    socket.send(new Blob([new Uint8Array([frameType, code]), data]));
  }

  function formatNvrTime(timestamp) {
    return new Date(timestamp * 1000).toLocaleTimeString([], {
      timeZone: "UTC",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit"
    });
  }

  function formatNvrDateTime(timestamp) {
    return new Date(timestamp * 1000).toLocaleString([], { timeZone: "UTC" });
  }

  function recordingTypeLabel(type) {
    return ({ 1: "Scheduled", 2: "Motion", 4: "Alarm", 8: "Manual" })[type] || "Recorded";
  }

  function recordingTypeClass(type) {
    return ({ 1: "timed", 2: "motion", 4: "alarm", 8: "manual" })[type] || "timed";
  }

  function setPlaybackPosition(position) {
    if (!playbackContext) return;
    playbackPosition = Math.max(playbackContext.start, Math.min(playbackContext.end, position));
    playbackSeek.value = String(playbackPosition);
    playbackTime.textContent = `${formatNvrTime(playbackPosition)} / ${formatNvrTime(playbackContext.end)}`;
  }

  function stopPlaybackClock() {
    clearInterval(playbackClock);
    playbackClock = null;
    playbackClockStartedAt = null;
  }

  function startPlaybackClock() {
    stopPlaybackClock();
    playbackClockStartedAt = Date.now() - (playbackPosition - playbackContext.start) * 1000;
    playbackClock = setInterval(() => {
      if (!playbackContext || playbackPaused) return;
      setPlaybackPosition(playbackContext.start + (Date.now() - playbackClockStartedAt) / 1000);
    }, 500);
  }

  function updatePlaybackControls() {
    const enabled = playbackActive && !downloadSession;
    playbackPauseButton.disabled = !enabled;
    playbackSeek.disabled = !enabled;
    seekBackButton.disabled = !enabled;
    seekForwardButton.disabled = !enabled;
    playbackPauseButton.textContent = playbackPaused ? "Resume" : "Pause";
  }

  function desiredChannels() {
    return new Set(
      slots
        .filter((slot) => isSlotVisible(slot.index) && slotIsLive(slot))
        .map(slotChannel)
    );
  }

  function visibleChannels() {
    return new Set(
      slots.filter((slot) => isSlotVisible(slot.index)).map(slotChannel)
    );
  }

  function clearLiveTimer(slot) {
    if (slot.liveTimer) clearTimeout(slot.liveTimer);
    slot.liveTimer = null;
  }

  function scheduleLiveTimeout(slot) {
    clearLiveTimer(slot);
    if (!isOnDemandCamera(slotChannel(slot)) || !slot.live || slot.keepLive) return;
    const channel = slotChannel(slot);
    slot.liveTimer = setTimeout(() => {
      if (
        slotChannel(slot) === channel &&
        slot.live &&
        !slot.keepLive
      ) {
        slot.live = false;
        saveSettings();
        syncLiveChannels();
      }
    }, ON_DEMAND_LIVE_MS);
  }

  function setSolarLive(slot, shouldBeLive) {
    slot.live = shouldBeLive;
    if (!shouldBeLive) {
      slot.keepLive = false;
      slot.keepInput.checked = false;
    }
    scheduleLiveTimeout(slot);
    saveSettings();
    syncLiveChannels();
  }

  function refreshVisibleSolarSnapshots() {
    if (!authenticated || playbackActive) return;
    let refreshed = 0;
    for (const slot of slots) {
      if (!isSlotVisible(slot.index) || !isOnDemandCamera(slotChannel(slot))) continue;
      if (slot.live) continue;
      setSolarLive(slot, true);
      refreshed += 1;
    }
    if (refreshed > 0) {
      setStatus(`Refreshing ${refreshed} solar camera ${refreshed === 1 ? "frame" : "frames"}...`);
    }
  }

  function cameraSocket(channel) {
    if (cameraSockets.has(channel)) return cameraSockets.get(channel);
    const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/camera/${channel}`);
    socket.binaryType = "arraybuffer";
    socket.addEventListener("close", () => {
      if (cameraSockets.get(channel) === socket) cameraSockets.delete(channel);
    });
    cameraSockets.set(channel, socket);
    return socket;
  }

  function updateSlots() {
    const count = visibleSlotCount();
    grid.className = `grid layout-${count}`;
    for (const slot of slots) {
      const channel = slotChannel(slot);
      const onDemand = isOnDemandCamera(channel);
      const visible = isSlotVisible(slot.index);
      slot.article.classList.toggle("hidden", !visible);
      slot.article.classList.toggle("paused", slot.paused);
      slot.pause.textContent = onDemand ? (slot.live ? "Stop live" : "Live") : slot.paused ? "Resume" : "Pause";
      slot.keep.classList.toggle("hidden", !onDemand);
      slot.keepInput.checked = slot.keepLive;
      if (!visible) {
        slot.image.removeAttribute("src");
        slot.displayChannel = null;
        slot.displayMode = null;
        slot.state.textContent = "Hidden";
        continue;
      }
      if (playbackActive) {
        showSnapshot(slot, channel);
        slot.state.textContent = "Playback active";
        continue;
      }
      if (!authenticated) {
        showSnapshot(slot, channel);
        slot.state.textContent = "Offline";
        continue;
      }
      if (!slotIsLive(slot)) {
        showSnapshot(slot, channel);
        slot.state.textContent = onDemand ? "Last live frame" : "Paused";
        continue;
      }
      if (slot.displayMode !== "live" || slot.displayChannel !== channel) {
        slot.awaitingFrame = true;
        slot.displayMode = "live";
        slot.displayChannel = channel;
        slot.image.removeAttribute("src");
        slot.image.src = `/camera/${channel}/stream.mjpg`;
      }
      slot.image.alt = `Camera ${channel + 1} live view`;
      if (slot.state.textContent !== "Live") slot.state.textContent = "Opening";
    }
  }

  function showSnapshot(slot, channel) {
    slot.image.alt = `Camera ${channel + 1} last live frame`;
    if (slot.displayMode === "snapshot" && slot.displayChannel === channel) return;
    slot.awaitingFrame = false;
    slot.displayMode = "snapshot";
    slot.displayChannel = channel;
    slot.image.removeAttribute("src");
    slot.image.src = `/camera/${channel}/snapshot.jpg?generation=${slot.streamGeneration}`;
  }

  function clearOpenWatchdog(channel) {
    const state = openChannels.get(channel);
    if (state?.timer) clearTimeout(state.timer);
  }

  function requestOpenChannel(channel, attempt = 0) {
    if (!authenticated || playbackActive || !desiredChannels().has(channel)) return;
    const socket = cameraSocket(channel);
    const open = () => {
      window.apip2p.open_stream(connection, channel, STREAM_ID);
      const timer = setTimeout(() => {
        const state = openChannels.get(channel);
        if (!state || state.live || !desiredChannels().has(channel)) return;
        if (state.attempt < 2) {
          try {
            window.apip2p.close_stream(connection, channel, STREAM_ID);
          } catch {
            // The NVR may not have opened it.
          }
          requestOpenChannel(channel, state.attempt + 1);
        } else {
          reconnectFromStoredCredential("Live stream stalled; reconnecting...");
        }
      }, 3000);
      clearOpenWatchdog(channel);
      openChannels.set(channel, { live: false, attempt, timer });
    };
    if (socket.readyState === WebSocket.OPEN) open();
    else socket.addEventListener("open", open, { once: true });
  }

  function syncLiveChannels() {
    updateSlots();
    const desired = desiredChannels();
    for (const channel of [...openChannels.keys()]) {
      if (desired.has(channel) && !playbackActive) continue;
      clearOpenWatchdog(channel);
      try {
        window.apip2p.close_stream(connection, channel, STREAM_ID);
      } catch {
        // Connection teardown can race this close.
      }
      openChannels.delete(channel);
      cameraSockets.get(channel)?.close();
      cameraSockets.delete(channel);
    }
    if (!authenticated || playbackActive) return;
    for (const channel of desired) {
      if (!openChannels.has(channel)) requestOpenChannel(channel);
    }
  }

  function closeLiveChannels() {
    for (const channel of [...openChannels.keys()]) {
      clearOpenWatchdog(channel);
      try {
        window.apip2p.close_stream(connection, channel, STREAM_ID);
      } catch {
        // The connection may already be closing.
      }
      cameraSockets.get(channel)?.close();
    }
    openChannels.clear();
    cameraSockets.clear();
    updateSlots();
  }

  function installApiCallbacks() {
    window.apip2p.onconnect = (apiConnection, result) => {
      if (apiConnection !== connection) return;
      if (result === 0) {
        setStatus("Connected; authenticating...");
        window.apip2p.login(
          apiConnection,
          pendingCredential.username,
          pendingCredential.password
        );
        return;
      }
      if (result === -13 && connectionAttempts < 3) {
        connectionAttempts += 1;
        const generation = connectionGeneration;
        setStatus(`NVR busy; retrying (${connectionAttempts}/3)...`);
        setTimeout(() => {
          if (generation === connectionGeneration) connectWithCredential(pendingCredential);
        }, 1500 * connectionAttempts);
        return;
      }
      authenticated = false;
      setStatus(`NVR connection failed (${result}). Check NVR settings and reload.`);
    };

    window.apip2p.onloginresult = async (apiConnection, result) => {
      if (apiConnection !== connection) return;
      if (result !== 0) {
        authenticated = false;
        setStatus(`NVR login failed (${result}). Update the secret file and reload.`);
        return;
      }
      authenticated = true;
      connectionAttempts = 0;
      setStatus("Connected");
      pendingCredential.password = "";
      syncLiveChannels();
      refreshVisibleSolarSnapshots();
    };

    window.apip2p.onopenstream = (apiConnection, channel, _stream, result) => {
      if (apiConnection !== connection) return;
      const state = openChannels.get(channel);
      if (state) {
        clearTimeout(state.timer);
        state.live = result === 0;
      }
      for (const slot of slots) {
        if (
          isSlotVisible(slot.index) &&
          slotIsLive(slot) &&
          slotChannel(slot) === channel
        ) {
          slot.state.textContent = result === 0 ? "Opening" : `Failed (${result})`;
        }
      }
    };

    window.apip2p.onrecvframeex = (
      apiConnection,
      frameType,
      data,
      _length,
      channel,
      _width,
      _height,
      encoding
    ) => {
      if (apiConnection !== connection || (frameType !== 1 && frameType !== 2)) return;
      sendFrame(cameraSockets.get(channel), frameType, encoding, data);
    };

    window.apip2p.onrecvrecframe = (
      apiConnection,
      frameType,
      data,
      _length,
      channel,
      _width,
      _height,
      encoding
    ) => {
      if (
        apiConnection !== connection ||
        (frameType !== 0 && frameType !== 1 && frameType !== 2)
      ) {
        return;
      }
      if (!playbackFramesStarted) {
        if (frameType === 0) {
          sendFrame(playbackSockets.get(channel), frameType, encoding, data);
          return;
        }
        playbackFramesStarted = true;
        clearTimeout(playbackStartupTimer);
        playbackTimer = setTimeout(
          () => stopPlayback(playbackResumeAfterStop),
          playbackDurationMs + 2000
        );
      }
      sendFrame(playbackSockets.get(channel), frameType, encoding, data);
    };

    window.apip2p.ondisconnect = (apiConnection) => {
      if (apiConnection !== connection) return;
      authenticated = false;
      closeLiveChannels();
      setStatus("Disconnected");
    };
  }

  function connectWithCredential(credential) {
    connectionGeneration += 1;
    pendingCredential = { ...credential };
    authenticated = false;
    closeLiveChannels();
    if (connection) {
      try {
        window.apip2p.close_socket(connection);
      } catch {
        // The prior connection may already be gone.
      }
    }
    connection = window.apip2p.create(connectionGeneration);
    connection.preview = {};
    connection.playback = {};
    setStatus("Connecting to NVR...");
    window.apip2p.connectbyip(
      connection,
      nvrConfiguration.host,
      nvrConfiguration.kp2pPort
    );
  }

  async function reconnectFromStoredCredential(message) {
    if (statusElement.textContent.includes("reconnecting")) return;
    setStatus(message);
    try {
      const credential = await api("/api/session-credential");
      connectWithCredential({
        username: credential.username,
        password: credential.password
      });
    } catch (error) {
      setStatus(error.message);
    }
  }

  async function setRecording(channel, shouldRecord) {
    try {
      await api(`/api/recordings/${channel}/${shouldRecord ? "start" : "stop"}`, {
        method: "POST"
      });
      await refreshRecordingStatus();
    } catch (error) {
      setStatus(error.message);
    }
  }

  async function refreshRecordingStatus() {
    try {
      const state = await api("/api/recordings/status");
      document.querySelector("#recording-directory").textContent = state.directory;
      const active = new Map(state.active.map((item) => [item.channel, item]));
      for (const slot of slots) {
        const item = active.get(Number(slot.select.value));
        slot.record.disabled = Boolean(item);
        slot.stop.disabled = !item;
        if (item && slotIsLive(slot)) {
          slot.state.textContent =
            item.state === "recording" ? "Live • REC" : "Live • waiting";
        }
      }
      const list = document.querySelector("#local-recordings");
      list.replaceChildren();
      if (state.recentFiles.length === 0) {
        list.textContent = "No local recordings yet.";
      } else {
        for (const file of state.recentFiles) {
          const row = document.createElement("div");
          row.className = "local-file";
          const size =
            file.bytes < 1048576
              ? `${Math.max(1, Math.round(file.bytes / 1024))} KB`
              : `${(file.bytes / 1048576).toFixed(1)} MB`;
          row.innerHTML = `<strong>${file.name}</strong> (${size}) <a href="${file.downloadUrl}" download>Download</a><br><code>${file.path}</code>`;
          list.appendChild(row);
        }
      }
    } catch (error) {
      setStatus(error.message);
    }
  }

  document.querySelector("#record-all").addEventListener("click", async () => {
    await Promise.all([...visibleChannels()].map((channel) => setRecording(channel, true)));
  });
  document.querySelector("#stop-all").addEventListener("click", async () => {
    await Promise.all([...visibleChannels()].map((channel) => setRecording(channel, false)));
  });

  function showView(view) {
    const live = view === "live";
    liveView.classList.toggle("hidden", !live);
    recordingsView.classList.toggle("hidden", live);
    document.querySelector("#show-live").className = live ? "" : "secondary";
    document.querySelector("#show-recordings").className = live ? "secondary" : "";
    if (!live) refreshRecordingStatus();
  }
  document.querySelector("#show-live").addEventListener("click", () => showView("live"));
  document.querySelector("#show-recordings").addEventListener("click", () =>
    showView("recordings")
  );

  document.querySelector("#search-recordings").addEventListener("click", () => {
    if (!authenticated) {
      return;
    }
    const channel = Number(searchCamera.value);
    const date = searchDate.value;
    if (!date) return;
    const { start, end } = nvrRange(date, "00:00:00", "23:59:59");
    const records = [];
    clearTimeout(searchTimer);
    recordingResults.textContent = "Searching...";
    window.apip2p.onsearchrec = (
      apiConnection,
      recordChannel,
      type,
      recordStart,
      recordEnd,
      quality
    ) => {
      if (apiConnection === connection) {
        records.push({
          channel: recordChannel,
          type,
          start: recordStart,
          end: recordEnd,
          quality
        });
      }
    };
    window.apip2p.onsearchrecend = (apiConnection) => {
      if (apiConnection !== connection) return;
      clearTimeout(searchTimer);
      window.apip2p.find_file_stop_2(apiConnection);
      renderSearchResults(records, start, end);
    };
    window.apip2p.find_file_start_2(
      connection,
      channelSelection([channel]),
      start,
      end,
      15
    );
    searchTimer = setTimeout(() => {
      window.apip2p.find_file_stop_2(connection);
      recordingResults.textContent = "The NVR recording search timed out.";
    }, 10000);
  });

  function renderActivityTimeline(records, dayStart, dayEnd) {
    activityTimeline.replaceChildren();
    for (const record of records) {
      const segment = document.createElement("button");
      segment.type = "button";
      segment.className = `activity-segment ${recordingTypeClass(record.type)}`;
      const visibleStart = Math.max(record.start, dayStart);
      const visibleEnd = Math.min(record.end, dayEnd);
      const left = ((visibleStart - dayStart) / (dayEnd - dayStart)) * 100;
      const width = ((visibleEnd - visibleStart) / (dayEnd - dayStart)) * 100;
      segment.style.left = `${left}%`;
      segment.style.width = `${width}%`;
      segment.title = `${recordingTypeLabel(record.type)}: ${formatNvrTime(record.start)} – ${formatNvrTime(record.end)}`;
      segment.setAttribute("aria-label", segment.title);
      segment.addEventListener("click", () =>
        startPlayback([record.channel], record.start, record.end, record.type, false)
      );
      activityTimeline.appendChild(segment);
    }
  }

  function renderSearchResults(records, dayStart, dayEnd) {
    recordingResults.replaceChildren();
    renderActivityTimeline(records, dayStart, dayEnd);
    if (records.length === 0) {
      recordingResults.textContent = "No recordings found.";
      return;
    }
    for (const record of records) {
      const row = document.createElement("div");
      row.className = "record-row";
      row.style.alignItems = "center";
      const details = document.createElement("span");
      const start = formatNvrTime(record.start);
      const end = formatNvrTime(record.end);
      details.innerHTML = `Camera ${record.channel + 1} · ${recordingTypeLabel(record.type)}<br>${start} – ${end}`;
      const playButton = document.createElement("button");
      playButton.textContent = "Play";
      const downloadButton = document.createElement("button");
      downloadButton.className = "download secondary";
      downloadButton.textContent = "MP4";

      playButton.addEventListener("click", () =>
        startPlayback([record.channel], record.start, record.end, record.type, false)
      );
      downloadButton.addEventListener("click", () =>
        startPlayback([record.channel], record.start, record.end, record.type, true)
      );
      row.append(details, playButton, downloadButton);
      recordingResults.appendChild(row);
    }
  }

  function nvrRange(date, startTime, endTime) {
    const startDate = new Date(`${date}T${startTime}`);
    const endDate = new Date(`${date}T${endTime}`);
    const timezoneOffset = startDate.getTimezoneOffset() * 60;
    return {
      start: Math.floor(startDate.getTime() / 1000) - timezoneOffset,
      end: Math.floor(endDate.getTime() / 1000) - timezoneOffset
    };
  }

  function selectedPlaybackChannels() {
    return [...playbackChecks.querySelectorAll("input:checked")].map((input) =>
      Number(input.value)
    );
  }

  document.querySelector("#play-range").addEventListener("click", () => {
    const channels = selectedPlaybackChannels();
    if (channels.length === 0) return setStatus("Select at least one playback camera.");
    const { start, end } = nvrRange(rangeDate.value, rangeStart.value, rangeEnd.value);
    if (end <= start) return setStatus("Playback end time must be after start time.");
    if (channels.length === 1) {
      startPlayback(channels, start, end, 15, false);
    } else {
      buildPlaybackGrid(channels, start, end, false);
    }
  });

  document.querySelector("#download-range").addEventListener("click", () => {
    const channels = selectedPlaybackChannels();
    if (channels.length === 0) return setStatus("Select at least one playback camera.");
    const { start, end } = nvrRange(rangeDate.value, rangeStart.value, rangeEnd.value);
    if (end <= start) return setStatus("Playback end time must be after start time.");
    buildPlaybackGrid(channels, start, end, true);
  });

  async function startPlayback(
    channels,
    start,
    end,
    type,
    shouldDownload,
    resumeAfterStop = true
  ) {
    if (!authenticated) {
      setStatus("NVR authentication is not available.");
      return;
    }
    if (playbackActive) await stopPlayback(false);
    playbackActive = true;
    playbackFramesStarted = false;
    playbackPaused = false;
    playbackContext = shouldDownload ? null : { channels, start, end, type };
    playbackSeek.min = String(start);
    playbackSeek.max = String(end);
    setPlaybackPosition(start);
    updatePlaybackControls();
    playbackDurationMs = Math.max(1000, (end - start) * 1000);
    playbackResumeAfterStop = resumeAfterStop;
    closeLiveChannels();
    playbackGrid.replaceChildren();
    downloadStatus.replaceChildren();

    if (shouldDownload) {
      try {
        downloadSession = await api("/api/playback-downloads", {
          method: "POST",
          body: JSON.stringify({ channels })
        });
        downloadStatus.textContent =
          "Creating MP4 files at playback speed. Keep this dashboard open.";
      } catch (error) {
        playbackActive = false;
        setStatus(error.message);
        setTimeout(syncLiveChannels, 1500);
        return;
      }
    }

    let ready = 0;
    const completion = new Promise((resolve) => {
      playbackCompletion = resolve;
    });
    for (const channel of channels) {
      const image = document.createElement("img");
      image.src = `/playback/${channel}/stream.mjpg`;
      image.alt = `Camera ${channel + 1} stored playback`;
      image.title = `Camera ${channel + 1}`;
      image.addEventListener("click", () => image.requestFullscreen?.());
      playbackGrid.appendChild(image);
      const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/playback/${channel}`);
      socket.binaryType = "arraybuffer";
      socket.addEventListener(
        "open",
        () => {
          ready += 1;
          if (ready !== channels.length) return;
          window.apip2p.replay_start(
            connection,
            channelSelection(channels),
            start,
            end,
            type
          );
          playbackStatus.textContent = `Playing ${channels
            .map((channel) => `Camera ${channel + 1}`)
            .join(", ")} from ${formatNvrDateTime(start)}`;
          stopPlaybackButton.disabled = false;
          startPlaybackClock();
          clearTimeout(playbackStartupTimer);
          playbackStartupTimer = setTimeout(() => {
            downloadStatus.textContent = "The NVR did not start this playback range.";
            stopPlayback(playbackResumeAfterStop);
          }, 20000);
        },
        { once: true }
      );
      playbackSockets.set(channel, socket);
    }
    return completion;
  }

  async function stopPlayback(resumeLive = true) {
    clearTimeout(playbackTimer);
    clearTimeout(playbackStartupTimer);
    stopPlaybackClock();
    if (playbackActive && connection) {
      try {
        window.apip2p.replay_stop(connection);
      } catch {
        // The replay may already have ended.
      }
    }
    for (const socket of playbackSockets.values()) socket.close();
    playbackSockets.clear();
    playbackGrid.replaceChildren();
    playbackActive = false;
    playbackPaused = false;
    playbackPauseStartedAt = null;
    playbackContext = null;
    stopPlaybackButton.disabled = true;
    playbackStatus.textContent = "No recording selected.";
    playbackTime.textContent = "Select a recording to play.";
    playbackSeek.value = "0";
    playbackSeek.max = "0";
    updatePlaybackControls();
    let completedDownload = null;
    if (downloadSession) {
      const id = downloadSession.id;
      downloadSession = null;
      try {
        await api(`/api/playback-downloads/${id}/stop`, { method: "POST" });
        completedDownload = await waitForDownload(id);
      } catch (error) {
        downloadStatus.textContent = `MP4 creation failed: ${error.message}`;
      }
    }
    if (resumeLive) setTimeout(syncLiveChannels, 1500);
    playbackCompletion?.(completedDownload);
    playbackCompletion = null;
    return completedDownload;
  }

  async function waitForDownload(id) {
    downloadStatus.textContent = "Finalizing MP4 files...";
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const state = await api(`/api/playback-downloads/${id}`);
      if (state.state === "ready" || state.state === "failed") {
        downloadStatus.replaceChildren();
        const ready = state.files.filter((file) => file.downloadUrl);
        if (ready.length === 0) {
          downloadStatus.textContent = "No playable MP4 file was produced.";
          return state;
        }
        downloadStatus.append("Downloads ready: ");
        ready.forEach((file, index) => {
          if (index) downloadStatus.append(" · ");
          const link = document.createElement("a");
          link.href = file.downloadUrl;
          link.download = "";
          link.textContent = `Camera ${file.channel + 1} MP4`;
          downloadStatus.appendChild(link);
        });
        return state;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    downloadStatus.textContent = "MP4 finalization is taking longer than expected.";
    return null;
  }

  async function buildPlaybackGrid(channels, start, end, downloadsOnly) {
    gridBuildCancelled = false;
    downloadStatus.textContent =
      `Building ${channels.length} MP4 clips sequentially at playback speed...`;
    const files = [];
    for (let index = 0; index < channels.length; index += 1) {
      if (gridBuildCancelled) break;
      const channel = channels[index];
      downloadStatus.textContent =
        `Capturing Camera ${channel + 1} (${index + 1}/${channels.length})...`;
      const result = await startPlayback(
        [channel],
        start,
        end,
        15,
        true,
        false
      );
      const ready = result?.files?.find((file) => file.downloadUrl);
      if (ready) files.push(ready);
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    if (!gridBuildCancelled && files.length > 0) {
      renderCompletedDownloads(files);
      if (!downloadsOnly) renderSynchronizedVideos(files);
    }
    setTimeout(syncLiveChannels, 1500);
  }

  function renderCompletedDownloads(files) {
    downloadStatus.replaceChildren();
    downloadStatus.append("Downloads ready: ");
    files.forEach((file, index) => {
      if (index) downloadStatus.append(" · ");
      const link = document.createElement("a");
      link.href = file.downloadUrl;
      link.download = "";
      link.textContent = `Camera ${file.channel + 1} MP4`;
      downloadStatus.appendChild(link);
    });
  }

  function renderSynchronizedVideos(files) {
    playbackGrid.replaceChildren();
    const videos = files.map((file) => {
      const video = document.createElement("video");
      video.src = file.downloadUrl;
      video.controls = true;
      video.playsInline = true;
      video.title = `Camera ${file.channel + 1}`;
      video.addEventListener("dblclick", () => video.requestFullscreen?.());
      playbackGrid.appendChild(video);
      return video;
    });
    let syncing = false;
    for (const source of videos) {
      source.addEventListener("play", () => {
        if (syncing) return;
        syncing = true;
        for (const video of videos) {
          if (video !== source) {
            video.currentTime = source.currentTime;
            video.play().catch(() => {});
          }
        }
        syncing = false;
      });
      source.addEventListener("pause", () => {
        if (syncing) return;
        syncing = true;
        for (const video of videos) {
          if (video !== source) video.pause();
        }
        syncing = false;
      });
      source.addEventListener("seeking", () => {
        if (syncing) return;
        syncing = true;
        for (const video of videos) {
          if (video !== source) video.currentTime = source.currentTime;
        }
        syncing = false;
      });
    }
    playbackStatus.textContent =
      "Local synchronized grid ready. Play, pause, or seek any tile.";
  }

  stopPlaybackButton.addEventListener("click", () => {
    gridBuildCancelled = true;
    stopPlayback(true);
  });

  async function seekPlayback(position) {
    if (!playbackContext) return;
    const { channels, end, type } = playbackContext;
    const start = Math.round(position);
    if (start >= end) return;
    await startPlayback(channels, start, end, type, false);
  }

  playbackPauseButton.addEventListener("click", () => {
    if (!playbackActive || !connection || downloadSession) return;
    try {
      if (playbackPaused) {
        window.apip2p.replay_continue(connection);
        playbackPaused = false;
        if (playbackPauseStartedAt !== null) {
          const pausedFor = Date.now() - playbackPauseStartedAt;
          playbackClockStartedAt += pausedFor;
          clearTimeout(playbackTimer);
          playbackTimer = setTimeout(
            () => stopPlayback(playbackResumeAfterStop),
            Math.max(1000, playbackDurationMs - (playbackPosition - playbackContext.start) * 1000)
          );
          playbackPauseStartedAt = null;
        }
        startPlaybackClock();
        playbackStatus.textContent = `Playing from ${formatNvrDateTime(playbackPosition)}`;
      } else {
        window.apip2p.replay_pause(connection);
        playbackPaused = true;
        playbackPauseStartedAt = Date.now();
        clearTimeout(playbackTimer);
        stopPlaybackClock();
        playbackStatus.textContent = `Paused at ${formatNvrDateTime(playbackPosition)}`;
      }
      updatePlaybackControls();
    } catch (error) {
      setStatus(`NVR playback control failed: ${error.message}`);
    }
  });

  playbackSeek.addEventListener("change", () => seekPlayback(Number(playbackSeek.value)));
  seekBackButton.addEventListener("click", () => seekPlayback(playbackPosition - 30));
  seekForwardButton.addEventListener("click", () => seekPlayback(playbackPosition + 30));

  window.addEventListener("beforeunload", () => {
    closeLiveChannels();
    if (connection) window.apip2p.close_socket(connection);
  });

  async function initialize() {
    updateSlots();
    installApiCallbacks();
    await refreshRecordingStatus();
    try {
      nvrConfiguration = await api("/api/config");
      const credential = await api("/api/session-credential");
      connectWithCredential({
        username: credential.username,
        password: credential.password
      });
    } catch (error) {
      setStatus(error.message);
    }
  }

  setInterval(refreshVisibleSolarSnapshots, ON_DEMAND_REFRESH_MS);

  if (window.apip2p) initialize();
  else window.addEventListener("load", initialize, { once: true });
})();
