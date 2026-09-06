"use strict";

class JpegParser {
  constructor(onImage) {
    this.buffer = Buffer.alloc(0);
    this.onImage = onImage;
  }

  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (true) {
      const start = this.buffer.indexOf(Buffer.from([0xff, 0xd8]));
      if (start === -1) {
        this.buffer = this.buffer.subarray(Math.max(0, this.buffer.length - 1));
        return;
      }

      const end = this.buffer.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
      if (end === -1) {
        if (start > 0) this.buffer = this.buffer.subarray(start);
        return;
      }

      this.onImage(this.buffer.subarray(start, end + 2));
      this.buffer = this.buffer.subarray(end + 2);
    }
  }
}

module.exports = { JpegParser };
