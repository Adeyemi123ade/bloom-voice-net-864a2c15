import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "fs";
import path from "path";

const delivered: { notifications: Array<{ id: number; title?: string; data?: Record<string, unknown> }> } = {
  notifications: [],
};
const removed: unknown[] = [];
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("@capacitor/push-notifications", () => ({
  PushNotifications: {
    getDeliveredNotifications: async () => delivered,
    removeDeliveredNotifications: async (arg: { notifications: unknown[] }) => {
      removed.push(...arg.notifications);
    },
  },
}));

import { clearSeenAlerts, isSeenAlert } from "@/lib/clearSeenAlerts";
import LastCallTiming from "@/components/LastCallTiming";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");

describe("Badge: alerts already seen in the app are cleared", () => {
  beforeEach(() => {
    removed.length = 0;
  });

  it("clears message and missed-call alerts, never a ringing call", async () => {
    delivered.notifications = [
      { id: 1, title: "Ada", data: { "android.template": "android.app.Notification$MessagingStyle" } },
      { id: 2, title: "Missed voice call" },
      { id: 3, title: "Missed video call" },
      { id: 4, title: "Incoming call" },
      { id: 5, title: "Incoming video call" },
      { id: 6, title: "Ongoing call" },
    ];
    await clearSeenAlerts();
    expect(removed.map((n) => (n as { id: number }).id)).toEqual([1, 2, 3]);
  });

  it("does nothing when there is nothing to clear", async () => {
    delivered.notifications = [{ id: 4, title: "Incoming call" }];
    await clearSeenAlerts();
    expect(removed).toEqual([]);
  });

  it("recognises alerts by what Android reports", () => {
    expect(isSeenAlert({ title: "Missed voice call", data: {} })).toBe(true);
    expect(isSeenAlert({ title: "Incoming call", data: {} })).toBe(false);
    expect(isSeenAlert({ title: "Bola", data: { "android.template": "android.app.Notification$BigTextStyle" } })).toBe(false);
  });

  it("starts when the app starts", () => {
    expect(read("main.tsx")).toMatch(/startClearingSeenAlerts\(\)/);
  });
});

describe("Last call timing (Settings > App settings)", () => {
  it("answering side: counted from tapping Accept", () => {
    render(<LastCallTiming timeline={{ role: "callee", marks: { tap: 0, media: 400, joined: 1800, connected: 2100 } }} />);
    const box = screen.getByTestId("last-call-timing");
    expect(box.textContent).toContain("You answered");
    expect(box.textContent).toContain("Microphone on0.4 s");
    expect(box.textContent).toContain("Joined the call1.8 s");
    expect(box.textContent).toContain("Connected2.1 s");
  });

  it("calling side: connected counted from when they answered, not the ringing", () => {
    render(
      <LastCallTiming
        timeline={{ role: "caller", marks: { tap: 0, media: 300, joined: 1500, answered: 9000, connected: 9700 } }}
      />,
    );
    const box = screen.getByTestId("last-call-timing");
    expect(box.textContent).toContain("You called");
    expect(box.textContent).toContain("Connected after they answered0.7 s");
  });

  it("a call nobody answered isn't shown as a fault", () => {
    render(<LastCallTiming timeline={{ role: "caller", marks: { tap: 0, media: 300, joined: 1500 } }} />);
    expect(screen.getByTestId("last-call-timing").textContent).not.toContain("Didn't connect");
  });

  it("answered but never connected says so plainly", () => {
    render(<LastCallTiming timeline={{ role: "callee", marks: { tap: 0, media: 300 } }} />);
    expect(screen.getByTestId("last-call-timing").textContent).toContain("Didn't connect");
  });

  it("nothing shown before the first call", () => {
    const { container } = render(<LastCallTiming timeline={null} />);
    expect(container.textContent).toBe("");
  });

  it("is on the App settings screen", () => {
    expect(read("pages/AppSettings.tsx")).toMatch(/<LastCallTiming \/>/);
  });
});

describe("Faster start", () => {
  it("screens other than the first ones load when opened", () => {
    const app = read("App.tsx");
    for (const page of ["ChatRoom", "Settings", "Admin", "Register", "OutboundCall", "PrivacyPolicy", "Login"]) {
      expect(app).toMatch(new RegExp(`const ${page} = lazy\\(`));
    }
    // The first screen and the call route stay ready straight away.
    expect(app).toMatch(/^import Home from/m);
    expect(app).toMatch(/^import CallRoute from/m);
    expect(app).toMatch(/<Suspense fallback=\{<PageLoading \/>\}>/);
  });

  it("the call library is not part of the first download", () => {
    expect(read("lib/callEngine.ts")).not.toMatch(/^import \{[^}]*\bconnect\b[^}]*\} from "twilio-video"/m);
    expect(read("lib/callMedia.ts")).toMatch(/^import type \{ LocalAudioTrack, LocalVideoTrack \} from "twilio-video";/m);
    expect(read("components/call/ActiveCallHost.tsx")).toMatch(/lazy\(loadCallScreen\)/);
  });

  it("the call screen and calling code are fetched in the background after sign-in", () => {
    const src = read("lib/prefetchScreens.ts");
    expect(src).toMatch(/import\("@\/lib\/agoraRoom"\)/);
    expect(src).toMatch(/loadCallScreen,/);
    expect(src).toMatch(/loadChatRoom,/);
    expect(read("components/call/ActiveCallHost.tsx")).toMatch(/if \(user\) prefetchScreens\(\)/);
  });
});
