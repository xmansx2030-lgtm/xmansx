import { useEffect, useState } from "react";

import { ApiError, apiRequest } from "@/api/client";

const activityEvents = ["pointerdown", "keydown", "input", "wheel", "touchstart"] as const;
const activityIntervalMs = 10_000;
export const PARENT_IDLE_LOGIN_PATH = "/login?returnTo=%2Fparent&reason=parent-idle";

export function useParentIdleSession(userId: number | undefined, onExpired: () => void) {
  const [readyUser, setReadyUser] = useState<number>();

  useEffect(() => {
    if (userId === undefined) return;
    const controller = new AbortController();
    let deadline = Infinity;
    let expiryTimer: number;
    let activityTimer: number;
    let lastRenewal = -Infinity;
    let activityPending = false;
    let inFlight = false;
    let expired = false;

    function expire() {
      expired = true;
      setReadyUser(undefined);
      onExpired();
    }

    async function sync(renew = false) {
      if (expired || controller.signal.aborted || inFlight) return;
      inFlight = true;
      if (renew) {
        activityPending = false;
        lastRenewal = Date.now();
      }
      window.clearTimeout(expiryTimer);
      try {
        const result = await apiRequest<{ remaining_ms: number }>("/parent/session/", {
          method: renew ? "POST" : "GET",
          signal: controller.signal,
          timeoutMs: 5_000,
        });
        if (controller.signal.aborted) return;
        if (!Number.isFinite(result.remaining_ms) || result.remaining_ms <= 0) {
          expire();
          return;
        }
        deadline = Date.now() + result.remaining_ms;
        setReadyUser(userId);
        expiryTimer = window.setTimeout(checkDeadline, Math.min(result.remaining_ms, 2_147_483_647));
      } catch (error) {
        if (controller.signal.aborted) return;
        if (Date.now() >= deadline || (error instanceof ApiError && (
          error.status === 401 || error.code === "AUTHENTICATION_REQUIRED"
        ))) {
          expire();
          return;
        }
        expiryTimer = window.setTimeout(() => void sync(), Math.min(activityIntervalMs, deadline - Date.now()));
      } finally {
        inFlight = false;
        scheduleActivity();
      }
    }

    function checkDeadline() {
      const remaining = deadline - Date.now();
      if (remaining <= 0) void sync();
      else if (Number.isFinite(remaining)) {
        window.clearTimeout(expiryTimer);
        expiryTimer = window.setTimeout(checkDeadline, Math.min(remaining, 2_147_483_647));
      }
    }

    function scheduleActivity() {
      if (!activityPending || inFlight || expired || controller.signal.aborted) return;
      window.clearTimeout(activityTimer);
      const nextRenewal = Math.min(lastRenewal + activityIntervalMs, deadline - 250);
      activityTimer = window.setTimeout(() => {
        if (Date.now() >= deadline) checkDeadline();
        else void sync(true);
      }, Math.max(0, nextRenewal - Date.now()));
    }

    function markActivity(event: Event) {
      if (!event.isTrusted || document.visibilityState === "hidden" || expired) return;
      if (Date.now() >= deadline) {
        checkDeadline();
        return;
      }
      activityPending = true;
      scheduleActivity();
    }

    for (const event of activityEvents) {
      window.addEventListener(event, markActivity, { capture: true, passive: true });
    }
    document.addEventListener("visibilitychange", checkDeadline);
    void sync();

    return () => {
      controller.abort();
      window.clearTimeout(expiryTimer);
      window.clearTimeout(activityTimer);
      for (const event of activityEvents) window.removeEventListener(event, markActivity, true);
      document.removeEventListener("visibilitychange", checkDeadline);
    };
  }, [userId, onExpired]);

  return userId !== undefined && readyUser === userId;
}
