"use strict";

function serveSnapshot(response, image) {
  if (!image) {
    response.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    });
    response.end("No captured frame.");
    return;
  }

  response.writeHead(200, {
    "Content-Type": "image/jpeg",
    "Content-Length": image.length,
    "Cache-Control": "no-store"
  });
  response.end(image);
}

module.exports = { serveSnapshot };
