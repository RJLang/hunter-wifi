"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const CHANNEL_COUNT = 10;
const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024;

function snapshotFileName(channel) {
  if (!Number.isInteger(channel) || channel < 0 || channel >= CHANNEL_COUNT) {
    throw new Error("Snapshot channel must be between 0 and 9.");
  }
  return `camera-${channel + 1}.jpg`;
}

function isJpeg(image) {
  return (
    Buffer.isBuffer(image) &&
    image.length >= 4 &&
    image.length <= MAX_SNAPSHOT_BYTES &&
    image[0] === 0xff &&
    image[1] === 0xd8 &&
    image[image.length - 2] === 0xff &&
    image[image.length - 1] === 0xd9
  );
}

class SnapshotStore {
  constructor(directory) {
    this.directory = path.resolve(directory);
  }

  initialize() {
    fs.mkdirSync(this.directory, { recursive: true });
    for (const entry of fs.readdirSync(this.directory, { withFileTypes: true })) {
      if (entry.isFile() && /^camera-\d+\.jpg\.[a-f0-9]+\.tmp$/.test(entry.name)) {
        fs.rmSync(path.join(this.directory, entry.name), { force: true });
      }
    }
  }

  filePath(channel) {
    return path.join(this.directory, snapshotFileName(channel));
  }

  load(channel) {
    const filePath = this.filePath(channel);
    try {
      const image = fs.readFileSync(filePath);
      if (isJpeg(image)) return image;
      fs.rmSync(filePath, { force: true });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    return null;
  }

  loadAll() {
    const snapshots = new Map();
    for (let channel = 0; channel < CHANNEL_COUNT; channel += 1) {
      const image = this.load(channel);
      if (image) snapshots.set(channel, image);
    }
    return snapshots;
  }

  save(channel, image) {
    if (!isJpeg(image)) throw new Error("Snapshot must be a valid bounded JPEG.");

    const filePath = this.filePath(channel);
    const temporaryPath = `${filePath}.${crypto.randomBytes(8).toString("hex")}.tmp`;
    fs.writeFileSync(temporaryPath, image, { mode: 0o600 });
    fs.renameSync(temporaryPath, filePath);
  }
}

module.exports = {
  CHANNEL_COUNT,
  MAX_SNAPSHOT_BYTES,
  SnapshotStore,
  isJpeg,
  snapshotFileName
};
