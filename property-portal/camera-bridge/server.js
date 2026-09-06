"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { WebSocketServer } = require("ws");
const {
  configuredTrustedProxyAddress,
  hasAllowedBrowserContext,
  isAllowedRemoteAddress,
  localNamespaceAddresses,
  normalizeAddress
} = require("./access-policy");
const { JpegParser } = require("./jpeg-parser");
const { serveSnapshot } = require("./snapshot");
const { SnapshotStore } = require("./snapshot-store");

const HOST = "0.0.0.0";
const PORT = portFromEnvironment("C90_BRIDGE_PORT", process.env.CAMERA_BRIDGE_PORT || "8090");
const NVR_HOST = String(process.env.C90_NVR_HOST || "").trim();
const NVR_SDK_PORT = portFromEnvironment("C90_NVR_SDK_PORT", "80");
const NVR_KP2P_PORT = portFromEnvironment("C90_NVR_KP2P_PORT", "10000");
const OUTPUT_FPS = Number.parseFloat(process.env.C90_OUTPUT_FPS || "5");
const RECORDING_FPS = Number.parseFloat(process.env.C90_RECORDING_FPS || "15");
const API_TOKEN = crypto.randomBytes(32).toString("hex");
const RECORDING_DIRECTORY = path.resolve(
  process.env.C90_RECORDING_DIR || path.join(__dirname, "recordings")
);
const SNAPSHOT_DIRECTORY = path.resolve(
  process.env.C90_SNAPSHOT_DIR || path.join(__dirname, "snapshots")
);
const SNAPSHOT_PERSIST_INTERVAL_MS = positiveIntegerFromEnvironment(
  "C90_SNAPSHOT_PERSIST_INTERVAL_MS",
  "5000"
);
const CREDENTIAL_FILE = String(process.env.C90_CREDENTIAL_FILE || "").trim();
const TRUSTED_DOCKER_GATEWAY = configuredTrustedProxyAddress(
  process.env.C90_TRUSTED_DOCKER_GATEWAY
);
const NAMESPACE_ADDRESSES = localNamespaceAddresses();
const dashboardScript = fs.readFileSync(path.join(__dirname, "dashboard.js"));

fs.mkdirSync(RECORDING_DIRECTORY, { recursive: true });
for (const entry of fs.readdirSync(RECORDING_DIRECTORY, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith(".part.mp4")) {
    fs.rmSync(path.join(RECORDING_DIRECTORY, entry.name));
  }
}
const snapshotStore = new SnapshotStore(SNAPSHOT_DIRECTORY);
snapshotStore.initialize();
const persistedSnapshots = snapshotStore.loadAll();

const channels = new Map();
const recordRequests = new Map();
const playbackChannels = new Map();
const playbackDownloads = new Map();
let sdkCache = null;

function portFromEnvironment(name, fallback) {
  const value = Number.parseInt(process.env[name] || fallback, 10);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} must be a TCP port between 1 and 65535`);
  }
  return value;
}

function positiveIntegerFromEnvironment(name, fallback) {
  const value = Number.parseInt(process.env[name] || fallback, 10);
  if (!Number.isInteger(value) || value < 1 || value > 3600000) {
    throw new Error(`${name} must be an integer between 1 and 3600000.`);
  }
  return value;
}

function nvrConfiguration() {
  if (!/^[a-zA-Z0-9.-]+$/.test(NVR_HOST)) {
    throw new Error("NVR is unavailable: set C90_NVR_HOST to a hostname or IPv4 address.");
  }
  return {
    host: NVR_HOST,
    sdkPort: NVR_SDK_PORT,
    kp2pPort: NVR_KP2P_PORT
  };
}

function dashboardContentSecurityPolicy() {
  const localSockets = `ws://127.0.0.1:${PORT} ws://localhost:${PORT}`;
  try {
    const nvr = nvrConfiguration();
    return `default-src 'self'; img-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' ${localSockets} ws://${nvr.host} ws://${nvr.host}:${nvr.kp2pPort}`;
  } catch {
    return `default-src 'self'; img-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' ${localSockets}`;
  }
}

function readCredentialFile() {
  if (!CREDENTIAL_FILE) {
    throw new Error("NVR credentials are unavailable: set C90_CREDENTIAL_FILE to a mounted secret file.");
  }

  let value;
  try {
    value = JSON.parse(fs.readFileSync(CREDENTIAL_FILE, "utf8"));
  } catch {
    throw new Error("NVR credentials are unavailable: secret file cannot be read as JSON.");
  }
  if (
    !value ||
    typeof value.username !== "string" ||
    typeof value.password !== "string" ||
    !value.username ||
    !value.password ||
    value.username.length > 128 ||
    value.password.length > 256
  ) {
    throw new Error("NVR credentials are unavailable: secret file must contain username and password.");
  }
  return { username: value.username, password: value.password };
}

function createPipeline(name, snapshotChannel = null) {
  return {
    name,
    snapshotChannel,
    process: null,
    encoding: null,
    waitingForKeyframe: true,
    latestImage: null,
    lastSnapshotPersistedAt: 0,
    lastFrameAt: null,
    receivedBytes: 0,
    clients: new Set(),
    sources: new Set()
  };
}

function getChannel(channel) {
  if (!channels.has(channel)) {
    const pipeline = createPipeline(`camera-${channel + 1}`, channel);
    pipeline.latestImage = persistedSnapshots.get(channel) || null;
    channels.set(channel, pipeline);
  }
  return channels.get(channel);
}

function getPlaybackChannel(channel) {
  if (!playbackChannels.has(channel)) {
    playbackChannels.set(channel, createPipeline(`playback-camera-${channel + 1}`));
  }
  return playbackChannels.get(channel);
}

function isLocal(request) {
  return isAllowedRemoteAddress(
    request.socket.remoteAddress,
    TRUSTED_DOCKER_GATEWAY,
    NAMESPACE_ADDRESSES
  );
}

function logDeniedRequest(request) {
  console.warn(
    `Denied camera bridge request remote=${JSON.stringify(
      normalizeAddress(request.socket.remoteAddress)
    )} host=${JSON.stringify(String(request.headers.host || ""))}`
  );
}

function hasAllowedHost(request) {
  return [`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(
    String(request.headers.host || "").toLowerCase()
  );
}

function isAuthorizedApiRequest(request) {
  const suppliedToken = String(request.headers["x-c90-token"] || "");
  return (
    suppliedToken.length === API_TOKEN.length &&
    crypto.timingSafeEqual(Buffer.from(suppliedToken), Buffer.from(API_TOKEN)) &&
    hasAllowedBrowserContext(request.headers, PORT)
  );
}

function writeJson(response, statusCode, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store"
  });
  response.end(body);
}

function readJsonBody(request, maximumBytes = 8192) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > maximumBytes) {
        reject(new Error("Request body is too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new Error("Request body is not valid JSON"));
      }
    });
    request.on("error", reject);
  });
}

function persistSnapshot(channel, image, force = false) {
  const pipeline = channels.get(channel);
  if (!pipeline || !image) return;
  const now = Date.now();
  if (!force && now - pipeline.lastSnapshotPersistedAt < SNAPSHOT_PERSIST_INTERVAL_MS) return;

  try {
    snapshotStore.save(channel, image);
    persistedSnapshots.set(channel, Buffer.from(image));
    pipeline.lastSnapshotPersistedAt = now;
  } catch (error) {
    console.error(`Unable to persist camera ${channel + 1} snapshot: ${error.message}`);
  }
}

function broadcast(pipeline, image) {
  pipeline.latestImage = Buffer.from(image);
  pipeline.lastFrameAt = new Date();
  if (pipeline.snapshotChannel !== null) {
    persistSnapshot(pipeline.snapshotChannel, pipeline.latestImage);
  }
  const part = Buffer.concat([
    Buffer.from(
      `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${pipeline.latestImage.length}\r\n\r\n`
    ),
    pipeline.latestImage,
    Buffer.from("\r\n")
  ]);
  for (const response of pipeline.clients) response.write(part);
}

function stopDecoder(pipeline) {
  if (pipeline.snapshotChannel !== null) {
    persistSnapshot(pipeline.snapshotChannel, pipeline.latestImage, true);
  }
  if (!pipeline.process) return;
  pipeline.process.stdin.end();
  pipeline.process.kill();
  pipeline.process = null;
  pipeline.encoding = null;
  pipeline.waitingForKeyframe = true;
}

function startDecoder(pipeline, encoding) {
  stopDecoder(pipeline);
  const inputFormat = encoding === "H264" ? "h264" : encoding === "H265" ? "hevc" : null;
  if (!inputFormat) throw new Error(`Unsupported video encoding: ${encoding}`);

  pipeline.encoding = encoding;
  pipeline.waitingForKeyframe = false;
  const child = spawn(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-fflags",
      "nobuffer",
      "-flags",
      "low_delay",
      "-f",
      inputFormat,
      "-i",
      "pipe:0",
      "-an",
      "-vf",
      `fps=${OUTPUT_FPS}`,
      "-q:v",
      "4",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "pipe:1"
    ],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true }
  );
  pipeline.process = child;

  const parser = new JpegParser((image) => broadcast(pipeline, image));
  child.stdout.on("data", (chunk) => parser.push(chunk));
  child.stderr.on("data", (chunk) => {
    console.error(`[${pipeline.name}] ${chunk.toString("utf8").trim()}`);
  });
  child.stdin.on("error", (error) => {
    if (error.code !== "EPIPE") console.error(`${pipeline.name} input error:`, error);
  });
  child.on("exit", () => {
    if (pipeline.process !== child) return;
    pipeline.process = null;
    pipeline.encoding = null;
    pipeline.waitingForKeyframe = true;
  });
}

function startRecorder(channel, encoding) {
  const request = recordRequests.get(channel);
  if (!request || request.process) return;

  const inputFormat = encoding === "H264" ? "h264" : "hevc";
  const timestamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace("T", "-")
    .replace(/\.\d{3}Z$/, "");
  const filePath = path.join(
    RECORDING_DIRECTORY,
    `camera-${channel + 1}-${timestamp}.mkv`
  );
  const child = spawn(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-fflags",
      "+genpts",
      "-framerate",
      String(RECORDING_FPS),
      "-f",
      inputFormat,
      "-i",
      "pipe:0",
      "-an",
      "-vf",
      "fps=10",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "24",
      "-pix_fmt",
      "yuv420p",
      "-f",
      "matroska",
      filePath
    ],
    { stdio: ["pipe", "ignore", "pipe"], windowsHide: true }
  );

  request.process = child;
  request.encoding = encoding;
  request.startedAt = new Date();
  request.filePath = filePath;
  child.stderr.on("data", (chunk) => {
    const message = chunk.toString("utf8").trim();
    if (message) request.lastMessage = message.split(/\r?\n/).at(-1);
  });
  child.stdin.on("error", (error) => {
    if (error.code !== "EPIPE") request.lastMessage = error.message;
  });
  child.on("exit", (code) => {
    if (recordRequests.get(channel) !== request) return;
    request.process = null;
    request.stoppedAt = new Date();
    request.exitCode = code;
    if (request.stopRequested) recordRequests.delete(channel);
  });
}

function stopRecorder(channel) {
  const request = recordRequests.get(channel);
  if (!request) return false;
  request.stopRequested = true;
  if (request.process?.stdin.writable) request.process.stdin.end();
  else recordRequests.delete(channel);
  return true;
}

function startPlaybackDownloadRecorder(session, channel, encoding) {
  if (!session.channels.has(channel) || session.files.has(channel)) return;
  const inputFormat = encoding === "H264" ? "h264" : "hevc";
  const baseName = `nvr-camera-${channel + 1}-${session.id}`;
  const temporaryPath = path.join(RECORDING_DIRECTORY, `${baseName}.part.mp4`);
  const filePath = path.join(RECORDING_DIRECTORY, `${baseName}.mp4`);
  const child = spawn(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-fflags",
      "+genpts",
      "-framerate",
      String(RECORDING_FPS),
      "-f",
      inputFormat,
      "-i",
      "pipe:0",
      "-f",
      "aac",
      "-i",
      "pipe:3",
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-vf",
      "fps=10",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "24",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-movflags",
      "+faststart",
      "-y",
      temporaryPath
    ],
    { stdio: ["pipe", "ignore", "pipe", "pipe"], windowsHide: true }
  );
  const file = {
    channel,
    process: child,
    encoding,
    temporaryPath,
    filePath,
    state: "recording",
    startedAt: new Date(),
    message: null
  };
  session.files.set(channel, file);
  child.stderr.on("data", (chunk) => {
    const message = chunk.toString("utf8").trim();
    if (message) file.message = message.split(/\r?\n/).at(-1);
  });
  child.stdin.on("error", (error) => {
    if (error.code !== "EPIPE") file.message = error.message;
  });
  child.stdio[3].on("error", (error) => {
    if (error.code !== "EPIPE") file.message = error.message;
  });
  child.on("exit", (code) => {
    file.process = null;
    file.exitCode = code;
    if (code === 0 && fs.existsSync(temporaryPath) && fs.statSync(temporaryPath).size > 0) {
      fs.renameSync(temporaryPath, filePath);
      file.state = "ready";
      file.bytes = fs.statSync(filePath).size;
    } else {
      file.state = "failed";
    }
    if (
      session.stopping &&
      [...session.files.values()].every((item) => !item.process)
    ) {
      session.state = [...session.files.values()].some((item) => item.state === "ready")
        ? "ready"
        : "failed";
    }
  });
}

function writePlaybackDownloadFrame(channel, frameType, encoding, frame) {
  for (const session of playbackDownloads.values()) {
    if (session.state !== "recording" || !session.channels.has(channel)) continue;
    let file = session.files.get(channel);
    if (!file && frameType === 1) {
      startPlaybackDownloadRecorder(session, channel, encoding);
      file = session.files.get(channel);
    }
    if (file?.process?.stdin.writable) file.process.stdin.write(frame);
  }
}

function stopPlaybackDownload(session) {
  if (!session || session.stopping) return;
  session.stopping = true;
  session.state = "finalizing";
  for (const file of session.files.values()) {
    if (file.process?.stdin.writable) file.process.stdin.end();
    if (file.process?.stdio[3]?.writable) file.process.stdio[3].end();
  }
  if (session.files.size === 0) session.state = "failed";
}

function playbackDownloadStatus(session) {
  return {
    id: session.id,
    state: session.state,
    createdAt: session.createdAt,
    files: [...session.files.values()].map((file) => ({
      channel: file.channel,
      state: file.state,
      bytes: file.bytes || 0,
      message: file.message,
      downloadUrl:
        file.state === "ready"
          ? `/downloads/${session.id}/${file.channel}`
          : null
    }))
  };
}

function writeFrame(pipeline, frameType, encoding, frame) {
  pipeline.receivedBytes += frame.length;
  if ((!pipeline.process || pipeline.encoding !== encoding) && frameType === 1) {
    startDecoder(pipeline, encoding);
  }
  if (pipeline.process?.stdin.writable) pipeline.process.stdin.write(frame);
}

function writeChannelFrame(channel, frameType, encoding, frame) {
  const pipeline = getChannel(channel);
  writeFrame(pipeline, frameType, encoding, frame);

  const request = recordRequests.get(channel);
  if (!request) return;
  if (!request.process && frameType === 1) startRecorder(channel, encoding);
  if (request.process?.stdin.writable) request.process.stdin.write(frame);
}

function latestCameraSnapshot(channel) {
  const pipeline = channels.get(channel);
  if (pipeline?.latestImage) return pipeline.latestImage;

  const image = persistedSnapshots.get(channel) || snapshotStore.load(channel);
  if (image) {
    persistedSnapshots.set(channel, image);
    getChannel(channel).latestImage = image;
  }
  return image || null;
}

function writePlaybackFrame(channel, frameType, encoding, frame) {
  if (frameType === 0) {
    for (const session of playbackDownloads.values()) {
      const file = session.files.get(channel);
      if (
        session.state === "recording" &&
        encoding === "G711A" &&
        file?.process?.stdio[3]?.writable
      ) {
        file.process.stdio[3].write(frame);
      }
    }
    return;
  }
  writeFrame(getPlaybackChannel(channel), frameType, encoding, frame);
  writePlaybackDownloadFrame(channel, frameType, encoding, frame);
}

function serveMjpeg(request, response, pipeline) {
  response.writeHead(200, {
    "Content-Type": "multipart/x-mixed-replace; boundary=frame",
    Connection: "close",
    "Cache-Control": "no-store"
  });
  pipeline.clients.add(response);
  request.on("close", () => pipeline.clients.delete(response));
  if (pipeline.latestImage) broadcast(pipeline, pipeline.latestImage);
}

function recentRecordingFiles() {
  return fs
    .readdirSync(RECORDING_DIRECTORY, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && (entry.name.endsWith(".mkv") || entry.name.endsWith(".mp4"))
    )
    .map((entry) => {
      const filePath = path.join(RECORDING_DIRECTORY, entry.name);
      const stat = fs.statSync(filePath);
      return {
        name: entry.name,
        path: filePath,
        bytes: stat.size,
        modifiedAt: stat.mtime,
        downloadUrl: `/local-recordings/${localFileToken(entry.name)}/${encodeURIComponent(
          entry.name
        )}`
      };
    })
    .sort((left, right) => new Date(right.modifiedAt) - new Date(left.modifiedAt))
    .slice(0, 20);
}

function localFileToken(fileName) {
  return crypto
    .createHmac("sha256", API_TOKEN)
    .update(fileName)
    .digest("hex")
    .slice(0, 32);
}

function pipelineStatus(pipeline) {
  return {
    decoder: pipeline.process ? "running" : "stopped",
    encoding: pipeline.encoding,
    receivedBytes: pipeline.receivedBytes,
    lastFrameAt: pipeline.lastFrameAt,
    snapshotReady: Boolean(pipeline.latestImage),
    viewers: pipeline.clients.size
  };
}

function recordingStatus() {
  return {
    directory: RECORDING_DIRECTORY,
    active: [...recordRequests.entries()].map(([channel, request]) => ({
      channel,
      state: request.process ? (request.stopRequested ? "stopping" : "recording") : "waiting-for-keyframe",
      startedAt: request.startedAt || request.requestedAt,
      encoding: request.encoding || null,
      filePath: request.filePath || null,
      message: request.lastMessage || null
    })),
    recentFiles: recentRecordingFiles()
  };
}

function dashboardPage() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="c90-token" content="${API_TOKEN}">
  <title>Hiseeu Camera Dashboard</title>
  <style>
    :root{color-scheme:dark;font:15px system-ui;background:#111;color:#eee}
    *{box-sizing:border-box}body{margin:0;background:#111}button,select,input{font:inherit}
    header{display:flex;align-items:center;gap:12px;padding:12px 18px;background:#20242b;position:sticky;top:0;z-index:2}
    header h1{font-size:18px;margin:0 auto 0 0}.status{color:#9cdcfe}
    .portal-link,button{background:#1976d2;color:#fff;border:0;border-radius:5px;padding:7px 12px;cursor:pointer;text-decoration:none}
    button.secondary{background:#4b5563}button.danger{background:#b42318}button:disabled{opacity:.5;cursor:not-allowed}
    nav{display:flex;gap:7px;align-items:center}.layout-control{display:flex;gap:5px;align-items:center}.layout-status{color:#9cdcfe;min-width:92px}.layout-button.active{background:#0f4c81;outline:2px solid #7dd3fc}.view{padding:14px}.hidden{display:none!important}
    .grid{display:grid;gap:12px}.grid.layout-1{grid-template-columns:1fr}.grid.layout-2{grid-template-columns:repeat(2,minmax(0,1fr))}
    .grid.layout-3,.grid.layout-4,.grid.layout-6{grid-template-columns:repeat(2,minmax(0,1fr))}
    .grid.layout-3 .tile:first-child{grid-column:1/-1}.grid.layout-6,.grid.layout-9{grid-template-columns:repeat(3,minmax(0,1fr))}
    .tile{background:#20242b;border-radius:8px;overflow:hidden}.tile-head{display:flex;align-items:center;gap:8px;padding:8px}
    .tile-head select{background:#111827;color:#fff;border:1px solid #4b5563;border-radius:4px;padding:5px}
    .tile-head .camera-state{margin-left:auto;color:#a7f3d0}.tile-head .keep-live{display:flex;gap:4px;align-items:center;font-size:13px;color:#d1d5db;white-space:nowrap}.tile img{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;background:#000}
    .tile-foot{display:flex;gap:8px;align-items:center;padding:8px}.tile-foot span{margin-right:auto;color:#bbb}
    .tile.paused img{opacity:.25}.tile img{cursor:zoom-in}
    .toolbar{display:flex;gap:8px;align-items:center;margin-bottom:12px;flex-wrap:wrap}
    .live-only body{overflow:hidden}.live-only #live-view{padding:8px}.live-only #live-view>.toolbar{display:none}.live-only #live-view .tile-foot{display:none}.live-only #live-view .grid{height:calc(100vh - 74px)}.live-only #live-view .grid.layout-4,.live-only #live-view .grid.layout-6{grid-template-rows:repeat(2,minmax(0,1fr))}.live-only #live-view .grid.layout-9{grid-template-rows:repeat(3,minmax(0,1fr))}.live-only #live-view .tile{min-height:0;display:flex;flex-direction:column}.live-only #live-view .tile img{min-height:0;flex:1;aspect-ratio:auto}
    .recordings-layout{display:grid;grid-template-columns:minmax(320px,1fr) minmax(400px,2fr);gap:12px}
    .panel{background:#20242b;padding:14px;border-radius:8px}.results{max-height:55vh;overflow:auto}
    .record-row{display:flex;gap:8px;align-items:center;width:100%;margin:5px 0;background:#303640;text-align:left;padding:8px}
    .record-row span{margin-right:auto}.playback img{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;background:#000}
    .playback-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.playback-grid img{width:100%;aspect-ratio:16/9;object-fit:contain;background:#000}
    .camera-checks{display:grid;grid-template-columns:repeat(2,1fr);gap:4px;margin:8px 0}
    .activity-timeline{position:relative;height:42px;background:#111827;border:1px solid #4b5563;border-radius:5px;overflow:hidden;margin:10px 0}.activity-timeline::before{content:"";position:absolute;inset:0;background:repeating-linear-gradient(90deg,transparent 0,transparent calc(4.166% - 1px),#374151 calc(4.166% - 1px),#374151 4.166%);pointer-events:none}.activity-segment{position:absolute;top:7px;bottom:7px;min-width:5px;border:0;border-radius:3px;padding:0;cursor:pointer}.activity-segment.timed{background:#64748b}.activity-segment.motion{background:#d97706}.activity-segment.alarm{background:#dc2626}.activity-segment.manual{background:#2563eb}.activity-legend{display:flex;gap:10px;flex-wrap:wrap;font-size:13px;color:#d1d5db}.activity-legend span::before{content:"";display:inline-block;width:9px;height:9px;margin-right:4px;border-radius:2px}.activity-legend .timed::before{background:#64748b}.activity-legend .motion::before{background:#d97706}.activity-legend .alarm::before{background:#dc2626}.activity-legend .manual::before{background:#2563eb}
    .playback-controls{display:grid;grid-template-columns:auto auto auto minmax(120px,1fr);gap:8px;align-items:center;margin:10px 0}.playback-controls input[type="range"]{width:100%;accent-color:#1976d2}.playback-time{font-variant-numeric:tabular-nums;color:#d1d5db;white-space:nowrap}
    code{word-break:break-all;color:#9cdcfe}.local-file{font-size:13px;padding:5px 0;border-bottom:1px solid #444}
    dialog{border:1px solid #4b5563;border-radius:10px;background:#20242b;color:#fff;min-width:360px}
    dialog label{display:block;margin:10px 0}dialog input{display:block;width:100%;padding:7px;margin-top:4px}
    @media(max-width:850px){.grid,.recordings-layout{grid-template-columns:1fr}.playback-controls{grid-template-columns:repeat(3,auto)}.playback-controls input[type="range"]{grid-column:1/-1}}
  </style>
  <script defer src="/sdk.js"></script>
  <script defer src="/dashboard.js"></script>
</head>
<body>
  <header>
    <h1>Hiseeu Camera Dashboard</h1>
    <span id="connection-status" class="status">Starting...</span>
    <nav>
      <a class="portal-link" href="http://localhost/">Portal</a>
      <button id="show-live">Live grid</button>
      <button id="show-recordings" class="secondary">Recordings</button>
      <div class="layout-control" aria-label="Camera grid layout">Layout
        <span id="layout-status" class="layout-status" aria-live="polite">4 cameras</span>
        <button type="button" class="layout-button" data-layout="1">1</button>
        <button type="button" class="layout-button" data-layout="4">4</button>
        <button type="button" class="layout-button" data-layout="6">6</button>
        <button type="button" class="layout-button" data-layout="9">9</button>
        <select id="layout-select" hidden><option value="1">1</option><option value="4" selected>4</option><option value="6">6</option><option value="9">9</option></select>
      </div>
    </nav>
  </header>
  <main>
    <section id="live-view" class="view">
      <div class="toolbar">
        <button id="record-all">Record all four</button>
        <button id="stop-all" class="danger">Stop all recording</button>
        <span>Grid uses substreams for reliable simultaneous viewing.</span>
      </div>
      <div id="camera-grid" class="grid"></div>
    </section>
    <section id="recordings-view" class="view hidden">
      <div class="recordings-layout">
        <div>
          <section class="panel">
            <h2>NVR recordings</h2>
            <div class="toolbar">
              <label>Camera <select id="search-camera"></select></label>
              <label>Date <input id="search-date" type="date"></label>
              <button id="search-recordings">Search</button>
            </div>
            <div id="activity-timeline" class="activity-timeline" aria-label="Recording activity timeline"></div>
            <div class="activity-legend" aria-label="Recording type legend"><span class="timed">Scheduled</span><span class="motion">Motion</span><span class="alarm">Alarm</span><span class="manual">Manual</span></div>
            <div id="recording-results" class="results">Choose a camera and date.</div>
            <h3>Synchronized playback</h3>
            <div id="playback-camera-checks" class="camera-checks"></div>
            <div class="toolbar">
              <label>Date <input id="range-date" type="date"></label>
              <label>Start <input id="range-start" type="time" step="1" value="12:00:00"></label>
              <label>End <input id="range-end" type="time" step="1" value="12:10:00"></label>
              <button id="play-range">Play range</button>
              <button id="download-range" class="secondary">Create MP4 downloads</button>
            </div>
            <p id="download-status"></p>
          </section>
          <section class="panel" style="margin-top:12px">
            <h2>Local recordings</h2>
            <p><code id="recording-directory"></code></p>
            <div id="local-recordings"></div>
          </section>
        </div>
        <section class="panel playback">
          <div class="toolbar"><h2 style="margin:0 auto 0 0">Stored playback</h2><button id="stop-playback" class="danger" disabled>Stop playback</button></div>
          <div class="playback-controls">
            <button id="seek-back" class="secondary" disabled>−30 sec</button>
            <button id="pause-playback" class="secondary" disabled>Pause</button>
            <button id="seek-forward" class="secondary" disabled>+30 sec</button>
            <input id="playback-seek" type="range" min="0" max="0" value="0" disabled aria-label="Playback position">
          </div>
          <div id="playback-time" class="playback-time">Select a recording to play.</div>
          <div id="playback-grid" class="playback-grid"></div>
          <p id="playback-status">No recording selected.</p>
        </section>
      </div>
    </section>
  </main>
</body>
</html>`;
}

function proxySdk(response) {
  if (sdkCache) {
    response.writeHead(200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Content-Length": sdkCache.length,
      "Cache-Control": "private, max-age=3600"
    });
    response.end(sdkCache);
    return;
  }
  let nvr;
  try {
    nvr = nvrConfiguration();
  } catch (error) {
    response.writeHead(503, { "Cache-Control": "no-store" }).end(error.message);
    return;
  }
  const proxy = http.get(
    { hostname: nvr.host, port: nvr.sdkPort, path: "/dist/import.js" },
    (sdkResponse) => {
      const chunks = [];
      sdkResponse.on("data", (chunk) => chunks.push(chunk));
      sdkResponse.on("end", () => {
        if (sdkResponse.statusCode !== 200) {
          response.writeHead(502).end("Unable to load the NVR SDK.");
          return;
        }
        sdkCache = Buffer.concat(chunks);
        proxySdk(response);
      });
    }
  );
  proxy.on("error", (error) => response.writeHead(502).end(error.message));
}

const server = http.createServer(async (request, response) => {
  if (!isLocal(request) || !hasAllowedHost(request) || !hasAllowedBrowserContext(request.headers, PORT)) {
    logDeniedRequest(request);
    response.writeHead(403).end("Local dashboard access only.");
    return;
  }

  const url = new URL(request.url, `http://${request.headers.host}`);
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");

  if (url.pathname === "/" && request.method === "GET") {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": dashboardContentSecurityPolicy()
    });
    response.end(dashboardPage());
    return;
  }
  if (url.pathname === "/dashboard.js" && request.method === "GET") {
    response.writeHead(200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Content-Length": dashboardScript.length,
      "Cache-Control": "no-store"
    });
    response.end(dashboardScript);
    return;
  }
  if (url.pathname === "/sdk.js" && request.method === "GET") {
    proxySdk(response);
    return;
  }
  if (url.pathname === "/status" && request.method === "GET") {
    writeJson(response, 200, {
      bridge: "running",
      channels: Object.fromEntries(
        [...channels.entries()].map(([channel, pipeline]) => [channel, pipelineStatus(pipeline)])
      ),
      playback: Object.fromEntries(
        [...playbackChannels.entries()].map(([channel, pipeline]) => [
          channel,
          pipelineStatus(pipeline)
        ])
      ),
      recording: recordingStatus()
    });
    return;
  }

  const cameraStreamMatch = url.pathname.match(/^\/camera\/(\d+)\/stream\.mjpg$/);
  if (cameraStreamMatch && request.method === "GET") {
    const channel = Number.parseInt(cameraStreamMatch[1], 10);
    if (channel < 0 || channel > 9) {
      response.writeHead(404).end();
      return;
    }
    serveMjpeg(request, response, getChannel(channel));
    return;
  }
  const cameraSnapshotMatch = url.pathname.match(/^\/camera\/(\d+)\/snapshot\.jpg$/);
  if (cameraSnapshotMatch && request.method === "GET") {
    const channel = Number.parseInt(cameraSnapshotMatch[1], 10);
    if (channel < 0 || channel > 9) {
      response.writeHead(404).end();
      return;
    }
    serveSnapshot(response, latestCameraSnapshot(channel));
    return;
  }
  const playbackStreamMatch = url.pathname.match(
    /^\/playback\/(\d+)\/stream\.mjpg$/
  );
  if (playbackStreamMatch && request.method === "GET") {
    const channel = Number.parseInt(playbackStreamMatch[1], 10);
    if (channel < 0 || channel > 9) {
      response.writeHead(404).end();
      return;
    }
    serveMjpeg(request, response, getPlaybackChannel(channel));
    return;
  }

  const downloadMatch = url.pathname.match(/^\/downloads\/([a-f0-9]{32})\/(\d+)$/);
  if (downloadMatch && request.method === "GET") {
    const session = playbackDownloads.get(downloadMatch[1]);
    const channel = Number.parseInt(downloadMatch[2], 10);
    const file = session?.files.get(channel);
    if (!file || file.state !== "ready" || !fs.existsSync(file.filePath)) {
      response.writeHead(404).end("Download is not available.");
      return;
    }

    const stat = fs.statSync(file.filePath);
    response.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Length": stat.size,
      "Content-Disposition": `attachment; filename="${path.basename(file.filePath)}"`,
      "Cache-Control": "no-store"
    });
    fs.createReadStream(file.filePath).pipe(response);
    return;
  }

  const localRecordingMatch = url.pathname.match(
    /^\/local-recordings\/([a-f0-9]{32})\/([^/]+)$/
  );
  if (localRecordingMatch && request.method === "GET") {
    const fileName = decodeURIComponent(localRecordingMatch[2]);
    if (
      path.basename(fileName) !== fileName ||
      (!fileName.endsWith(".mkv") && !fileName.endsWith(".mp4")) ||
      localFileToken(fileName) !== localRecordingMatch[1]
    ) {
      response.writeHead(403).end("Invalid recording link.");
      return;
    }
    const filePath = path.join(RECORDING_DIRECTORY, fileName);
    if (!fs.existsSync(filePath)) {
      response.writeHead(404).end("Recording was not found.");
      return;
    }
    const stat = fs.statSync(filePath);
    response.writeHead(200, {
      "Content-Type": fileName.endsWith(".mp4") ? "video/mp4" : "video/x-matroska",
      "Content-Length": stat.size,
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store"
    });
    fs.createReadStream(filePath).pipe(response);
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    if (!isAuthorizedApiRequest(request)) {
      writeJson(response, 403, { error: "Dashboard authorization failed" });
      return;
    }
    try {
      if (url.pathname === "/api/config" && request.method === "GET") {
        writeJson(response, 200, nvrConfiguration());
        return;
      }
      if (url.pathname === "/api/session-credential" && request.method === "GET") {
        writeJson(response, 200, readCredentialFile());
        return;
      }
      if (url.pathname === "/api/recordings/status" && request.method === "GET") {
        writeJson(response, 200, recordingStatus());
        return;
      }
      if (url.pathname === "/api/playback-downloads" && request.method === "POST") {
        const body = await readJsonBody(request);
        const requestedChannels = Array.isArray(body.channels)
          ? body.channels.filter(
              (channel) => Number.isInteger(channel) && channel >= 0 && channel <= 9
            )
          : [];
        const uniqueChannels = new Set(requestedChannels);
        if (uniqueChannels.size === 0 || uniqueChannels.size > 4) {
          writeJson(response, 400, { error: "Select between one and four cameras" });
          return;
        }
        const id = crypto.randomBytes(16).toString("hex");
        const session = {
          id,
          channels: uniqueChannels,
          files: new Map(),
          state: "recording",
          stopping: false,
          createdAt: new Date()
        };
        playbackDownloads.set(id, session);
        writeJson(response, 201, playbackDownloadStatus(session));
        return;
      }
      const playbackDownloadMatch = url.pathname.match(
        /^\/api\/playback-downloads\/([a-f0-9]{32})(?:\/stop)?$/
      );
      if (playbackDownloadMatch) {
        const session = playbackDownloads.get(playbackDownloadMatch[1]);
        if (!session) {
          writeJson(response, 404, { error: "Playback download session was not found" });
          return;
        }
        if (request.method === "POST" && url.pathname.endsWith("/stop")) {
          stopPlaybackDownload(session);
          writeJson(response, 200, playbackDownloadStatus(session));
          return;
        }
        if (request.method === "GET") {
          writeJson(response, 200, playbackDownloadStatus(session));
          return;
        }
      }
      const recordingMatch = url.pathname.match(
        /^\/api\/recordings\/(\d+)\/(start|stop)$/
      );
      if (recordingMatch && request.method === "POST") {
        const channel = Number.parseInt(recordingMatch[1], 10);
        if (channel < 0 || channel > 9) {
          writeJson(response, 400, { error: "Invalid camera number" });
          return;
        }
        if (recordingMatch[2] === "start") {
          if (!recordRequests.has(channel)) {
            recordRequests.set(channel, {
              requestedAt: new Date(),
              process: null,
              stopRequested: false
            });
          }
          writeJson(response, 200, { recording: true, channel });
        } else {
          stopRecorder(channel);
          writeJson(response, 200, { recording: false, channel });
        }
        return;
      }
    } catch (error) {
      writeJson(response, 500, { error: error.message });
      return;
    }
  }

  response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  response.end("Not found.");
});

const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

server.on("upgrade", (request, socket, head) => {
  if (!isLocal(request) || !hasAllowedHost(request) || !hasAllowedBrowserContext(request.headers, PORT)) {
    logDeniedRequest(request);
    socket.destroy();
    return;
  }
  const cameraMatch = request.url.match(/^\/camera\/(\d+)$/);
  const playbackMatch = request.url.match(/^\/playback\/(\d+)$/);
  if (!cameraMatch && !playbackMatch) {
    socket.destroy();
    return;
  }
  if (cameraMatch || playbackMatch) {
    const channel = Number.parseInt((cameraMatch || playbackMatch)[1], 10);
    if (channel < 0 || channel > 9) {
      socket.destroy();
      return;
    }
  }
  webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
    webSocketServer.emit("connection", webSocket, request);
  });
});

webSocketServer.on("connection", (webSocket, request) => {
  const cameraMatch = request.url.match(/^\/camera\/(\d+)$/);
  const playbackMatch = request.url.match(/^\/playback\/(\d+)$/);
  const channel = Number.parseInt((cameraMatch || playbackMatch)[1], 10);
  const pipeline = cameraMatch ? getChannel(channel) : getPlaybackChannel(channel);
  pipeline.sources.add(webSocket);

  webSocket.on("message", (data, isBinary) => {
    if (!isBinary || data.length < 3) return;
    const frameType = data[0];
    const encoding =
      data[1] === 1
        ? "H264"
        : data[1] === 2
          ? "H265"
          : data[1] === 3
            ? "AAC"
            : data[1] === 4
              ? "G711A"
              : null;
    if (!encoding || (frameType !== 0 && frameType !== 1 && frameType !== 2)) return;
    const frame = data.subarray(2);
    if (cameraMatch) writeChannelFrame(channel, frameType, encoding, frame);
    else writePlaybackFrame(channel, frameType, encoding, frame);
  });

  webSocket.on("close", () => {
    pipeline.sources.delete(webSocket);
    if (pipeline.sources.size === 0) stopDecoder(pipeline);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Hiseeu dashboard: http://${HOST}:${PORT}/`);
  console.log(`Local recordings: ${RECORDING_DIRECTORY}`);
});

function shutdown() {
  for (const pipeline of channels.values()) {
    for (const response of pipeline.clients) response.end();
    stopDecoder(pipeline);
  }
  for (const pipeline of playbackChannels.values()) {
    for (const response of pipeline.clients) response.end();
    stopDecoder(pipeline);
  }
  for (const session of playbackDownloads.values()) stopPlaybackDownload(session);
  for (const channel of [...recordRequests.keys()]) stopRecorder(channel);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
