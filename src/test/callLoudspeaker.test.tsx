import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

// ── Twilio stand-in ──────────────────────────────────────────────────────────
type Handler = (...a: unknown[]) => void;
class FakeCall {
  handlers: Record<string, Handler[]> = {};
  track = { enabled: true };
  mute = vi.fn();
  on(ev: string, fn: Handler) {
    (this.handlers[ev] ??= []).push(fn);
    return this;
  }
  emit(ev: string, ...a: unknown[]) {
    for (const fn of this.handlers[ev] ?? []) fn(...a);
  }
  status() {
    return "open";
  }
  getLocalStream() {
    return { getAudioTracks: () => [this.track] };
  }
  removeAllListeners() {
    this.handlers = {};
  }
  disconnect() {}
}
const calls: FakeCall[] = [];
vi.mock("@twilio/voice-sdk", () => {
  class Device {
    on() {}
    async register() {}
    async connect() {
      const c = new FakeCall();
      calls.push(c);
      return c;
    }
    removeAllListeners() {}
    disconnectAll() {}
    unregister() {}
    destroy() {}
  }
  return { Device, Call: { Codec: { Opus: "opus", PCMU: "pcmu" } } };
});

// ── Android sound route stand-in ─────────────────────────────────────────────
const route = { speaker: false, headset: false, bluetooth: false, inCall: true };
const setLoudspeaker = vi.fn(async (on: boolean) => {
  route.speaker = on;
  return { ...route };
});
vi.mock("@/lib/audioRoute", () => ({
  initialSpeakerSupport: () => "native",
  getAudioRoute: async () => ({ ...route }),
  setLoudspeaker: (on: boolean) => setLoudspeaker(on),
  onAudioRouteChange: () => () => {},
  SpeakerUnsupportedError: class extends Error {},
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: vi.fn(async () => ({ data: { token: "t" }, error: null })) } },
}));
vi.mock("@/hooks/useAuth", () => {
  const auth = { user: { id: "me" }, loading: false };
  return { useAuth: () => auth };
});
vi.mock("@/components/MobileFrame", () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/lib/nativeCalls", () => ({ startCallForegroundService: async () => {}, stopCallForegroundService: async () => {} }));

import OutboundCall from "@/pages/OutboundCall";
import { LanguageProvider } from "@/lib/i18n/LanguageProvider";

const UAE = "+971552668942";

function renderCall() {
  return render(
    <LanguageProvider>
      <MemoryRouter initialEntries={[`/dial/${encodeURIComponent(UAE)}`]}>
        <Routes>
          <Route path="/dial/:number" element={<OutboundCall />} />
          <Route path="/home" element={<p>HOME</p>} />
        </Routes>
      </MemoryRouter>
    </LanguageProvider>,
  );
}

async function settle() {
  for (let i = 0; i < 6; i++) await act(async () => {});
}

const muteButton = () => screen.getByRole("button", { name: /mute/i });

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  setLoudspeaker.mockClear();
  Object.assign(route, { speaker: false, headset: false, bluetooth: false });
});

describe("Keypad call: loudspeaker", () => {
  it("starts on the loudspeaker, so the ringing is heard", async () => {
    renderCall();
    await settle();
    expect(setLoudspeaker).toHaveBeenCalledWith(true);
    const btn = screen.getByTestId("oc-speaker");
    expect(btn).not.toBeDisabled(); // usable while it rings
    expect(btn).toHaveAttribute("aria-label", "Speaker on");
  });

  it("can be switched off and on again during the call", async () => {
    renderCall();
    await settle();
    act(() => calls[0].emit("accept"));
    await settle();
    const btn = screen.getByTestId("oc-speaker");
    await act(async () => { fireEvent.click(btn); });
    expect(setLoudspeaker).toHaveBeenLastCalledWith(false);
    expect(btn).toHaveAttribute("aria-label", "Speaker off");
    await act(async () => { fireEvent.click(btn); });
    expect(setLoudspeaker).toHaveBeenLastCalledWith(true);
    expect(btn).toHaveAttribute("aria-label", "Speaker on");
  });

  it("stays private when a headset or Bluetooth is in use", async () => {
    route.bluetooth = true;
    renderCall();
    await settle();
    expect(setLoudspeaker).not.toHaveBeenCalledWith(true);
  });
});

describe("Keypad call: mute", () => {
  it("mutes and unmutes the microphone, while ringing and when talking", async () => {
    renderCall();
    await settle();
    expect(muteButton()).not.toBeDisabled();
    act(() => calls[0].emit("accept"));
    fireEvent.click(muteButton());
    expect(calls[0].mute).toHaveBeenLastCalledWith(true);
    expect(calls[0].track.enabled).toBe(false);
    fireEvent.click(muteButton());
    expect(calls[0].mute).toHaveBeenLastCalledWith(false);
    expect(calls[0].track.enabled).toBe(true);
  });
});

describe("In-app calls: loudspeaker", () => {
  const src = readFileSync("src/pages/CallScreen.tsx", "utf8").replace(/\r\n/g, "\n");

  it("voice calls start on the loudspeaker too, not the earpiece", () => {
    expect(src).toContain("const [speakerOn, setSpeakerOn] = useState(true);");
    expect(src).toContain("const want = speakerChoiceRef.current ?? !personal;");
    expect(src).not.toContain("video && !personal");
  });

  it("puts the sound on the loudspeaker as soon as call mode starts (while ringing)", () => {
    expect(src).toMatch(/await startCallForegroundService\(\);\n(\s*\/\/.*\n)*\s*keepCallAudioRoute\(\);/);
  });
});
