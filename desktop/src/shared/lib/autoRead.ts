import { getSession } from "./sessionStorage";

export const AUTO_READ_CHANGED = "uichat:auto-read-changed";
export const REPLY_COMPLETED = "uichat:reply-completed";

const key = () => "mira:auto-read:" + getSession()?.user.username;

export const autoReadEnabled = () => localStorage.getItem(key()) === "true";

export function setAutoRead(enabled: boolean) {
  localStorage.setItem(key(), String(enabled));
  window.dispatchEvent(new Event(AUTO_READ_CHANGED));
}
