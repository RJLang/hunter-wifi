"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { serveSnapshot } = require("./snapshot");

function responseCapture() {
  return {
    status: null,
    headers: null,
    body: null,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      return this;
    },
    end(body) {
      this.body = body;
    }
  };
}

test("serves an in-memory JPEG snapshot without caching it", () => {
  const response = responseCapture();
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

  serveSnapshot(response, image);

  assert.equal(response.status, 200);
  assert.equal(response.headers["Content-Type"], "image/jpeg");
  assert.equal(response.headers["Content-Length"], image.length);
  assert.equal(response.headers["Cache-Control"], "no-store");
  assert.deepEqual(response.body, image);
});

test("does not invent a snapshot before a frame has been captured", () => {
  const response = responseCapture();

  serveSnapshot(response, null);

  assert.equal(response.status, 404);
  assert.equal(response.headers["Cache-Control"], "no-store");
});
