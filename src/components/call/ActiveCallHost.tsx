import { lazy, Suspense, useEffect } from "react";
import { useCalls } from "@/lib/activeCall";
import { useAuth } from "@/hooks/useAuth";
import { loadCallScreen, prefetchScreens } from "@/lib/prefetchScreens";
import MobileFrame from "@/components/MobileFrame";

// Not part of the app's first download; fetched in the background soon
// after the app opens (prefetchScreens), so it's ready before any call.
const CallSession = lazy(loadCallScreen);

/** Shown only if a call starts before the call screen has downloaded. */
function CallLoading() {
  return (
    <MobileFrame>
      <div className="h-full w-full bg-gradient-to-b from-secondary to-background" aria-busy="true" />
    </MobileFrame>
  );
}

/**
 * Mounted once in App, outside <Routes>, so an ongoing call isn't torn down
 * when the user navigates. One session per call (keyed by call id): normally
 * one, two when a call is on hold while another is answered. Only the
 * foreground call shows its screen; a held call keeps its connection, silent.
 */
export default function ActiveCallHost() {
  const { calls, foregroundId } = useCalls();
  const { user } = useAuth();
  useEffect(() => {
    if (user) prefetchScreens();
  }, [user]);
  if (calls.length === 0) return null;
  return (
    <Suspense fallback={<CallLoading />}>
      {calls.map((c) => (
        <CallSession
          key={c.callId}
          params={c}
          foreground={c.callId === foregroundId}
          held={c.held}
        />
      ))}
    </Suspense>
  );
}
