"use strict";

const net = require("node:net");
const os = require("node:os");

function normalizeAddress(address) {
  const value = String(address || "").trim().toLowerCase();
  return value.startsWith("::ffff:") ? value.slice(7) : value;
}

function configuredTrustedProxyAddress(value) {
  if (!String(value || "").trim()) return null;
  const address = normalizeAddress(value);
  if (!net.isIP(address)) {
    throw new Error("C90_TRUSTED_DOCKER_GATEWAY must be one exact IPv4 or IPv6 address.");
  }
  return address;
}

function isLoopbackAddress(address) {
  return ["127.0.0.1", "::1"].includes(normalizeAddress(address));
}

function hasAllowedBrowserContext(headers, port) {
  const origin = headers.origin;
  if (
    origin &&
    ![
      "http://127.0.0.1",
      "http://localhost",
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`
    ].includes(origin)
  ) {
    return false;
  }
  const fetchSite = headers["sec-fetch-site"];
  return !fetchSite || ["none", "same-origin", "same-site"].includes(fetchSite);
}

function localNamespaceAddresses(networkInterfaces = os.networkInterfaces()) {
  const addresses = new Set();
  for (const interfaces of Object.values(networkInterfaces)) {
    for (const entry of interfaces || []) {
      const address = normalizeAddress(entry.address);
      if (!entry.internal && net.isIP(address)) addresses.add(address);
    }
  }
  return addresses;
}

function isAllowedRemoteAddress(address, trustedProxyAddress, namespaceAddresses = new Set()) {
  const remoteAddress = normalizeAddress(address);
  return (
    isLoopbackAddress(remoteAddress) ||
    (trustedProxyAddress !== null && remoteAddress === trustedProxyAddress) ||
    namespaceAddresses.has(remoteAddress)
  );
}

module.exports = {
  configuredTrustedProxyAddress,
  hasAllowedBrowserContext,
  isAllowedRemoteAddress,
  isLoopbackAddress,
  localNamespaceAddresses,
  normalizeAddress
};
