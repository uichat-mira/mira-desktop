import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/shared/lib/request";
import { useScheduleLabels } from "./labels";

// Keep the lock synchronous across pointer and keyboard activation. A switch of
// account unmounts the owner and invalidates late adapter responses.
export function useScheduleAction() {
  const labels = useScheduleLabels();
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ message: string; conflict?: boolean }>();
  useEffect(() => () => pending.current?.abort(), []);
  async function submit<T>(
    work: (signal: AbortSignal) => Promise<T>,
    done: (data: T) => void,
    preview = false,
  ) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setProblem(undefined);
    try {
      const result = await work(controller.signal);
      if (!controller.signal.aborted) done(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error instanceof ApiError ? error.code : undefined;
      if (code === "SCHEDULE_CONFLICT") {
        setProblem({ message: labels.conflict, conflict: true });
      } else if (code === "SCHEDULE_SOURCE_CHANGED" || code === "FORBIDDEN" || code === "NOT_FOUND") {
        setProblem({ message: labels.sourceError });
      } else if (code === "SCHEDULE_UNAVAILABLE") {
        setProblem({ message: labels.unavailable });
      } else if (code === "VALIDATION_ERROR" && preview) {
        setProblem({ message: labels.badTiming });
      } else {
        setProblem({ message: preview ? labels.previewError : labels.failed });
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { busy, submit, problem, setProblem };
}
