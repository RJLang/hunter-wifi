'use strict';

const http = require('node:http');
const { spawn } = require('node:child_process');

const HOST = '127.0.0.1';
const PORT = Number(process.env.CAMERA_BRIDGE_PORT || 8090);
const SNAPSHOT_URL = process.env.CAMERA_SNAPSHOT_URL || '';
const STREAM_URL = process.env.CAMERA_STREAM_URL || '';
const RTSP_URL = process.env.CAMERA_RTSP_URL || '';
const FRAME_INTERVAL_MS = Number(process.env.CAMERA_FRAME_INTERVAL_MS || 2000);

const clients = new Set();
let latestJpeg = null;
let lastError = 'No camera source configured.';
let ffmpegProcess = null;

function setError(message) {
  lastError = message;
}

async function fetchImage(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    throw new Error(`Camera returned ${res.status} ${res.statusText}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length) {
    throw new Error('Camera returned an empty payload');
  }
  return bytes;
}

async function pollSnapshot() {
  const source = SNAPSHOT_URL || STREAM_URL;
  if (!source) {
    setError('No camera snapshot URL configured. Set CAMERA_SNAPSHOT_URL or CAMERA_STREAM_URL.');
    return;
  }

  try {
    const image = await fetchImage(source);
    latestJpeg = image;
    lastError = '';
    for (const client of clients) {
      client.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${image.length}\r\n\r\n`);
      client.write(image);
      client.write('\r\n');
    }
  } catch (error) {
    setError(error.message);
  }
}

function startFfmpegBridge() {
  if (!RTSP_URL) return;
  if (ffmpegProcess) return;

  ffmpegProcess = spawn('ffmpeg', [
    '-hide_banner',
    '-loglevel', 'error',
    '-rtsp_transport', 'tcp',
    '-i', RTSP_URL,
    '-vf', 'fps=5',
    '-q:v', '4',
    '-f', 'mjpeg',
    'pipe:1'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  ffmpegProcess.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    if (text.trim()) setError(text.trim());
  });

  ffmpegProcess.stdout.on('data', (chunk) => {
    const jpeg = Buffer.concat([chunk]);
    if (jpeg.length < 10) return;
    latestJpeg = jpeg;
    for (const client of clients) {
      client.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
      client.write(jpeg);
      client.write('\r\n');
    }
  });

  ffmpegProcess.on('exit', () => {
    ffmpegProcess = null;
  });
}

function handleStatus(req, res) {
  const payload = {
    ok: Boolean(SNAPSHOT_URL || STREAM_URL || RTSP_URL),
    host: HOST,
    port: PORT,
    snapshot_url: SNAPSHOT_URL || null,
    stream_url: STREAM_URL || null,
    rtsp_url: RTSP_URL || null,
    last_error: lastError,
    mjpeg_endpoint: `http://${HOST}:${PORT}/stream.mjpg`,
    snapshot_endpoint: `http://${HOST}:${PORT}/snapshot.jpg`
  };
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function handleSnapshot(req, res) {
  if (!latestJpeg) {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: lastError }));
    return;
  }

  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
  res.end(latestJpeg);
}

function handleStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'multipart/x-mixed-replace; boundary=--frame',
    'Cache-Control': 'no-store',
    'Connection': 'close'
  });
  clients.add(res);

  const warmup = async () => {
    if (!latestJpeg && (SNAPSHOT_URL || STREAM_URL)) {
      await pollSnapshot();
    }
    if (latestJpeg) {
      res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${latestJpeg.length}\r\n\r\n`);
      res.write(latestJpeg);
      res.write('\r\n');
    }
  };

  warmup().catch(() => {});

  req.on('close', () => {
    clients.delete(res);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/status') return handleStatus(req, res);
  if (url.pathname === '/snapshot.jpg') return handleSnapshot(req, res);
  if (url.pathname === '/stream.mjpg') return handleStream(req, res);
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><body><h1>Local Camera Bridge</h1><img src="/stream.mjpg" style="max-width:100%" /><p>Snapshot: <a href="/snapshot.jpg">/snapshot.jpg</a></p><p>Status: <a href="/status">/status</a></p></body></html>`);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: false, error: 'Not found' }));
});

server.listen(PORT, HOST, async () => {
  console.log(`Local camera bridge is listening on http://${HOST}:${PORT}`);
  if (SNAPSHOT_URL || STREAM_URL) {
    setInterval(() => {
      pollSnapshot().catch((error) => setError(error.message));
    }, FRAME_INTERVAL_MS);
    pollSnapshot().catch((error) => setError(error.message));
  }

  if (RTSP_URL) {
    startFfmpegBridge();
  }
});
