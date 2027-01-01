"use strict";

const dns = require("node:dns");
const https = require("node:https");
const { BlockList, isIP } = require("node:net");

const MAX_BYTES = 256 * 1024;
const SENSITIVE_QUERY = /token|secret|password|signature|credential|session|auth|key|^sig$|^code$|^pwd$|^pass$/i;
const TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const reserved = new BlockList();
for (const subnet of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16",
  "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
  "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
]) {
  const [address, prefix] = subnet.split("/");
  reserved.addSubnet(address, Number(prefix), isIP(address) === 6 ? "ipv6" : "ipv4");
}

function isPublic({ address, family }) {
  if (family === 4) return !reserved.check(address, "ipv4");
  return family === 6 && /^[23]/.test(address) && !reserved.check(address, "ipv6");
}

// Validate the exact DNS answers passed to TLS, with no second lookup or shared socket.
function publicLookup(host, options, done) {
  dns.lookup(host, { all: true }, (err, records) => {
    if (err) return done(err);
    if (!records.length || !records.every(isPublic)) return done(new Error("Non-public icon host"));
    if (options.all) return done(null, records);
    done(null, records[0].address, records[0].family);
  });
}

async function imageData(type, body) {
  const mime = type?.split(";")[0].trim().toLowerCase();
  if (!TYPES.has(mime) || !body) return null;
  let size = 0;
  const parts = [];
  for await (const part of body) {
    size += part.length;
    if (size > MAX_BYTES) return null;
    parts.push(part);
  }
  return size ? "data:" + mime + ";base64," + Buffer.concat(parts).toString("base64") : null;
}

// OPS-056: use only the same-origin URL selected from the grant. No redirect,
// cookies, session headers or application credential on this independent GET.
function publicIcon(url) {
  return new Promise((resolve, reject) => {
    const options = { agent: false, lookup: publicLookup, signal: AbortSignal.timeout(5000) };
    https.get(url, options, response => {
      if (response.statusCode !== 200) {
        response.destroy();
        return resolve(null);
      }
      imageData(response.headers["content-type"], response)
        .finally(() => response.destroy()).then(resolve, reject);
    }).on("error", reject);
  });
}

async function readBrand(fetcher, origin, app) {
  const icon = new URL(app.icon);
  if (icon.origin !== app.origin || icon.protocol !== "https:" || icon.username || icon.password ||
      icon.hash || isIP(icon.hostname.replace(/^\[|\]$/g, "")) ||
      [...icon.searchParams.keys()].some(key => SENSITIVE_QUERY.test(key))) {
    return null;
  }
  const signal = AbortSignal.timeout(2000);
  try {
    const response = await fetcher(origin + "/v1/application-brand/" + encodeURIComponent(app.appId), {
      credentials: "omit", redirect: "error", signal,
    });
    if (response.ok) {
      try {
        return await imageData(response.headers.get("content-type"), response.body);
      } finally {
        await response.body?.cancel();
      }
    }
    await response.body?.cancel();
    if (response.status !== 404 && response.status < 500) return null;
  } catch {
    if (!signal.aborted) return null;
  }
  return publicIcon(icon);
}

module.exports = { readBrand };
