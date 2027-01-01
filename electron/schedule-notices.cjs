// The OS can retain a banner after locking or switching accounts. Never
// include a plan name, source, instruction, user, or generated content.
const labels = new Map([
  ["reminder", "你有一条到期提醒"],
  ["result", "定时任务已有新结果"],
  ["approval", "定时任务需要你的批准"],
  ["confirm", "有一项错过的任务需要确认"],
  ["failure", "定时任务需要处理"],
]);

function createScheduleNotices({ Notification, current, receipt, getWindow, open, isAppFrame }) {
  const active = new Map();

  function show({ id, event, revision }, quiet) {
    if (!current(revision) || typeof id !== "string" || !labels.has(event) || active.has(id)) return;
    const report = (status) => {
      if (current(revision)) receipt(id, status);
    };
    if (quiet) return report("suppressed");
    try {
      if (!Notification?.isSupported()) return report("unavailable");
      const notice = new Notification({ title: "Mira", body: labels.get(event), silent: true });
      // Platforms do not guarantee a close event for every dismissed toast.
      if (active.size >= 64) active.delete(active.keys().next().value);
      active.set(id, notice);
      notice.once("show", () => report("submitted"));
      notice.once("failed", () => {
        active.delete(id);
        report("failed");
      });
      notice.once("close", () => active.delete(id));
      notice.once("click", () => {
        active.delete(id);
        report("opened");
      });
      notice.show();
    } catch {
      active.delete(id);
      report("failed");
    }
  }

  // Only a verified click round-trip from the managed server can open a
  // destination. Recheck the renderer after a cold window has loaded.
  function reveal({ revision, planId, occurrenceId }) {
    if (typeof planId !== "string" || typeof occurrenceId !== "string") return;
    present(revision, { planId, occurrenceId });
  }

  function recent(revision) {
    present(revision, { view: "recent" });
  }

  function present(revision, target) {
    if (!current(revision)) return;
    open();
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    const contents = win.webContents;
    function navigate() {
      if (current(revision) && win === getWindow() && !win.isDestroyed() && isAppFrame(contents.mainFrame.url))
        contents.send("mira:schedule:open", target);
    }
    if (contents.isLoadingMainFrame() || !contents.mainFrame.url) contents.once("did-finish-load", navigate);
    else navigate();
  }

  function clear() {
    for (const notice of active.values()) notice.close();
    active.clear();
  }

  return { show, reveal, recent, clear };
}

module.exports = { createScheduleNotices };
