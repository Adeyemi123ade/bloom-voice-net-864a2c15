// The app starts with only the first screens. The pieces people reach for
// next (a chat, the call screen and the calling code) are fetched quietly a
// moment after it opens, so a call or a chat never waits for a download.

export const loadCallScreen = () => import("@/pages/CallScreen");
export const loadChatRoom = () => import("@/pages/ChatRoom");

let done = false;

export function prefetchScreens(): void {
  if (done || typeof window === "undefined") return;
  done = true;
  const run = () => {
    for (const load of [
      loadCallScreen,
      loadChatRoom,
      () => import("@/lib/agoraRoom"),
    ]) {
      // A failure here is harmless: the piece is fetched again when needed.
      load().catch(() => {});
    }
  };
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  // After the first screen is up, not competing with it.
  window.setTimeout(() => {
    if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 3000 });
    else run();
  }, 1500);
}
