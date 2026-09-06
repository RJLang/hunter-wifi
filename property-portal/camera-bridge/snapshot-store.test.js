"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  SnapshotStore,
  isJpeg,
  snapshotFileName
} = require("./snapshot-store");

function temporaryStore(t) {
  const directory = fs.mkdtempSync(path.join(process.cwd(), "snapshot-store-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new SnapshotStore(directory);
  store.initialize();
  return { directory, store };
}

test("atomically persists and reloads a bounded per-channel JPEG", (t) => {
  const { directory, store } = temporaryStore(t);
  const image = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);

  store.save(5, image);

  assert.deepEqual(new SnapshotStore(directory).load(5), image);
  assert.deepEqual(fs.readdirSync(directory), ["camera-6.jpg"]);
});

test("rejects invalid images and removes corrupt persisted snapshots", (t) => {
  const { directory, store } = temporaryStore(t);

  assert.equal(isJpeg(Buffer.from("not a jpeg")), false);
  assert.throws(() => store.save(0, Buffer.from("not a jpeg")), /valid bounded JPEG/);
  assert.throws(() => snapshotFileName(10), /between 0 and 9/);

  fs.writeFileSync(path.join(directory, "camera-1.jpg"), "not a jpeg");
  assert.equal(store.load(0), null);
  assert.equal(fs.existsSync(path.join(directory, "camera-1.jpg")), false);
});

test("loads only the fixed ten-channel snapshot scope", (t) => {
  const { store } = temporaryStore(t);
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

  store.save(0, image);
  store.save(9, image);

  assert.deepEqual([...store.loadAll().keys()], [0, 9]);
});

test("removes only interrupted snapshot writes during initialization", (t) => {
  const { directory } = temporaryStore(t);

  fs.writeFileSync(path.join(directory, "camera-1.jpg.deadbeef.tmp"), "partial");
  fs.writeFileSync(path.join(directory, "notes.txt"), "keep");
  new SnapshotStore(directory).initialize();

  assert.equal(fs.existsSync(path.join(directory, "camera-1.jpg.deadbeef.tmp")), false);
  assert.equal(fs.existsSync(path.join(directory, "notes.txt")), true);
});
