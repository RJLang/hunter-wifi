"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  configuredTrustedProxyAddress,
  hasAllowedBrowserContext,
  isAllowedRemoteAddress
} = require("./access-policy");

test("allows only loopback without a configured Docker gateway", () => {
  assert.equal(isAllowedRemoteAddress("127.0.0.1", null), true);
  assert.equal(isAllowedRemoteAddress("::ffff:127.0.0.1", null), true);
  assert.equal(isAllowedRemoteAddress("172.20.0.1", null), false);
});

test("allows one exact configured Docker gateway address", () => {
  const gateway = configuredTrustedProxyAddress("172.20.0.1");

  assert.equal(isAllowedRemoteAddress("172.20.0.1", gateway), true);
  assert.equal(isAllowedRemoteAddress("::ffff:172.20.0.1", gateway), true);
  assert.equal(isAllowedRemoteAddress("172.20.0.2", gateway), false);
  assert.equal(isAllowedRemoteAddress("192.168.1.10", gateway), false);
});

test("allows only the shared portal namespace address for Docker local proxying", () => {
  const namespaceAddresses = new Set(["172.18.0.3"]);

  assert.equal(
    isAllowedRemoteAddress("::ffff:172.18.0.3", configuredTrustedProxyAddress("172.18.0.1"), namespaceAddresses),
    true
  );
  assert.equal(
    isAllowedRemoteAddress("172.18.0.4", configuredTrustedProxyAddress("172.18.0.1"), namespaceAddresses),
    false
  );
});

test("rejects broad or malformed trusted gateway configuration", () => {
  assert.throws(
    () => configuredTrustedProxyAddress("172.20.0.0/16"),
    /one exact IPv4 or IPv6 address/
  );
});

test("allows top-level loopback navigation but rejects cross-site browser requests", () => {
  assert.equal(
    hasAllowedBrowserContext({ origin: "http://localhost:8090", "sec-fetch-site": "none" }, 8090),
    true
  );
  assert.equal(
    hasAllowedBrowserContext({ origin: "http://localhost:8090", "sec-fetch-site": "same-origin" }, 8090),
    true
  );
  assert.equal(
    hasAllowedBrowserContext({ origin: "http://localhost", "sec-fetch-site": "same-site" }, 8090),
    true
  );
  assert.equal(
    hasAllowedBrowserContext({ origin: "https://example.test", "sec-fetch-site": "cross-site" }, 8090),
    false
  );
});
