"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { JpegParser } = require("./jpeg-parser");

test("extracts JPEGs split across chunks", () => {
  const images = [];
  const parser = new JpegParser((image) => images.push(image));

  parser.push(Buffer.from([0x00, 0xff, 0xd8, 0x01]));
  parser.push(Buffer.from([0x02, 0xff, 0xd9, 0xff, 0xd8, 0x03, 0xff]));
  parser.push(Buffer.from([0xd9, 0x00]));

  assert.deepEqual(images, [
    Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]),
    Buffer.from([0xff, 0xd8, 0x03, 0xff, 0xd9])
  ]);
});
