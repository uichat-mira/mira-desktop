"use strict";

const DESKTOP_BROWSER_CHANNELS = Object.freeze({
  acquire: "desktop-browser:acquire",
  revoke: "desktop-browser:revoke",
  clearProfile: "desktop-browser:clear-profile",
  readSettings: "desktop-browser:read-settings",
  updateProxy: "desktop-browser:update-proxy",
  clearAccountProfile: "desktop-browser:clear-account-profile",
  clearAccountCache: "desktop-browser:clear-account-cache",
  release: "desktop-browser:release",
  navigate: "desktop-browser:navigate",
  back: "desktop-browser:back",
  forward: "desktop-browser:forward",
  reload: "desktop-browser:reload",
  stop: "desktop-browser:stop",
  present: "desktop-browser:present",
  hide: "desktop-browser:hide",
  state: "desktop-browser:state",
  getState: "desktop-browser:get-state",
  setControl: "desktop-browser:set-control",
  plugins: "desktop-browser:plugins",
  openRequested: "desktop-browser:open-requested",
  observationQuery: "desktop-browser:observation-query",
  observationReply: "desktop-browser:observation-reply",
});

module.exports = { DESKTOP_BROWSER_CHANNELS };
