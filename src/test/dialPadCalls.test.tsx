import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

// ── Twilio stand-in: a call whose events the test fires by hand ─────────────
type Handler = (...a: unknown[]) => void;
class FakeCall {
  handlers: Record<string, Handler[]> = {};
  state = "connecting";
  on(ev: string, fn: Handler) {
    (this.handlers[ev] ??= []).push(fn);
    return this;
  }
  emit(ev: string) {
    for (const fn of this.handlers[ev] ?? []) fn();
  }
  status() {
    return this.state;
  }
  removeAllListeners() {
    this.handlers = {};
  }
  disconnect() {}
  mute() {}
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
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: vi.fn(async () => ({ data: { token: "t" }, error: null })) } },
}));
vi.mock("@/hooks/useAuth", () => {
  const auth = { user: { id: "me" }, loading: false };
  return { useAuth: () => auth };
});
vi.mock("@/components/MobileFrame", () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/lib/nativeCalls", () => ({ startCallForegroundService: async () => {}, stopCallForegroundService: async () => {}, isAndroidNative: () => false }));
vi.mock("@/components/BottomNav", () => ({ default: () => null }));

import OutboundCall from "@/pages/OutboundCall";
import Dialpad from "@/components/Dialpad";
import { LanguageProvider } from "@/lib/i18n/LanguageProvider";
import {
  addDialEntry,
  cleanDialText,
  clearDialHistory,
  contactNameFor,
  finishDialEntry,
  loadDialHistory,
} from "@/lib/dialHistory";
import { saveManualContacts } from "@/lib/deviceContacts";
import { candidateUrls, isSignedByTwilio, publicFunctionUrl, twilioSignature } from "../../supabase/functions/_shared/twilioSignature";

const UAE = "+971552668942";

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
});
afterEach(() => vi.useRealTimers());

describe("Twilio signature check (why calls said 'an error has occurred')", () => {
  it("matches Twilio's published example", async () => {
    const params = { CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" };
    expect(await twilioSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", params)).toBe("0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
  });

  it("accepts a genuine call even when Supabase hands the function an internal address", async () => {
    const pub = "https://ref.supabase.co/functions/v1/twilio-voice-twiml";
    const params = { From: "client:abc", To: UAE };
    const sig = await twilioSignature("tok", pub, params);
    // What the function may see inside Supabase:
    for (const inner of ["http://ref.supabase.co/twilio-voice-twiml", "http://localhost:9000/twilio-voice-twiml"]) {
      const urls = candidateUrls(inner, "twilio-voice-twiml", null, "https://ref.supabase.co");
      expect(await isSignedByTwilio(sig, "tok", urls, params)).toBe(true);
    }
    // Also without SUPABASE_URL, from the host alone.
    expect(await isSignedByTwilio(sig, "tok", candidateUrls("http://ref.supabase.co/twilio-voice-twiml", "twilio-voice-twiml"), params)).toBe(true);
  });

  it("keeps the query string of the end-of-call report", async () => {
    const pub = "https://ref.supabase.co/functions/v1/twilio-voice-twiml?event=done&id=x1";
    const params = { DialCallDuration: "42" };
    const sig = await twilioSignature("tok", pub, params);
    const urls = candidateUrls("http://ref.supabase.co/twilio-voice-twiml?event=done&id=x1", "twilio-voice-twiml", null, "https://ref.supabase.co");
    expect(await isSignedByTwilio(sig, "tok", urls, params)).toBe(true);
  });

  it("still refuses a wrong Auth Token, a changed number or no signature", async () => {
    const pub = "https://ref.supabase.co/functions/v1/twilio-voice-twiml";
    const sig = await twilioSignature("tok", pub, { To: UAE });
    const urls = candidateUrls("http://ref.supabase.co/twilio-voice-twiml", "twilio-voice-twiml", null, "https://ref.supabase.co");
    expect(await isSignedByTwilio(sig, "other", urls, { To: UAE })).toBe(false);
    expect(await isSignedByTwilio(sig, "tok", urls, { To: "+2348000000000" })).toBe(false);
    expect(await isSignedByTwilio(null, "tok", urls, { To: UAE })).toBe(false);
  });

  it("tells Twilio the public address to report the call's end to", () => {
    expect(publicFunctionUrl("http://ref.supabase.co/twilio-voice-twiml", "twilio-voice-twiml", null, "https://ref.supabase.co/"))
      .toBe("https://ref.supabase.co/functions/v1/twilio-voice-twiml");
    expect(publicFunctionUrl("http://x/y", "twilio-voice-twiml", "https://set.example/hook?a=1", "https://ref.supabase.co"))
      .toBe("https://set.example/hook");
  });
});

describe("Pasting a number", () => {
  it("keeps only what can be dialled", () => {
    expect(cleanDialText("+971 55 266 8942")).toBe(UAE);
    expect(cleanDialText("tel:+971-55-266-8942")).toBe(UAE);
    expect(cleanDialText("(0803) 123 4567")).toBe("08031234567");
    expect(cleanDialText("Call me on +234 803 123 4567!")).toBe("+2348031234567");
    expect(cleanDialText("*123#")).toBe("*123#");
  });

  it("the dial pad number field takes a paste", () => {
    render(
      <LanguageProvider>
        <MemoryRouter>
          <Dialpad open onOpenChange={() => {}} />
        </MemoryRouter>
      </LanguageProvider>,
    );
    const field = screen.getByTestId("dial-number") as HTMLInputElement;
    expect(field.tagName).toBe("INPUT");
    expect(field.getAttribute("inputmode")).toBe("none"); // no phone keyboard over the dial pad
    fireEvent.paste(field, { clipboardData: { getData: () => "+971 55 266 8942" } });
    expect(field.value).toBe(UAE);
  });
});

describe("Recent calls", () => {
  it("records, finishes and clears dialled numbers", () => {
    const id = addDialEntry(UAE, 1000);
    expect(loadDialHistory()[0]).toMatchObject({ number: UAE, outcome: "calling" });
    finishDialEntry(id, "answered", 65);
    expect(loadDialHistory()[0]).toMatchObject({ outcome: "answered", seconds: 65 });
    clearDialHistory();
    expect(loadDialHistory()).toEqual([]);
  });

  it("finds the contact's name for a number", () => {
    saveManualContacts([{ name: "Sulaimon", phones: [UAE] } as never]);
    expect(contactNameFor("+971 55 266 8942")).toBe("Sulaimon");
    expect(contactNameFor("+2348031234567")).toBeNull();
  });

  it("the dial pad lists dialled numbers with the contact's name", () => {
    saveManualContacts([{ name: "Sulaimon", phones: [UAE] } as never]);
    finishDialEntry(addDialEntry(UAE), "not_answered");
    addDialEntry("+2348031234567");
    render(
      <LanguageProvider>
        <MemoryRouter>
          <Dialpad open onOpenChange={() => {}} />
        </MemoryRouter>
      </LanguageProvider>,
    );
    const recent = screen.getByTestId("dial-recent");
    expect(recent).toHaveTextContent("Recent");
    expect(recent).toHaveTextContent("Sulaimon");
    expect(recent).toHaveTextContent("Not answered");
    expect(recent).toHaveTextContent("+234");
  });
});

function renderCall(number = UAE) {
  return render(
    <LanguageProvider>
      <MemoryRouter initialEntries={[`/dial/${encodeURIComponent(number)}`]}>
        <Routes>
          <Route path="/dial/:number" element={<OutboundCall />} />
          <Route path="/home" element={<p>HOME</p>} />
        </Routes>
      </MemoryRouter>
    </LanguageProvider>,
  );
}

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => {});
}

describe("Phone call screen", () => {
  it("shows the contact's name, with the number under it", async () => {
    saveManualContacts([{ name: "Sulaimon", phones: [UAE] } as never]);
    renderCall();
    expect(screen.getByTestId("oc-name")).toHaveTextContent("Sulaimon");
    expect(screen.getByTestId("oc-number")).toHaveTextContent("971");
    await settle();
  });

  it("puts the call on the Recent list and closes by itself when the other side hangs up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderCall();
    await settle();
    expect(calls).toHaveLength(1);
    expect(loadDialHistory()[0]).toMatchObject({ number: UAE, outcome: "calling" });

    act(() => calls[0].emit("disconnect")); // e.g. after "...Goodbye"
    expect(loadDialHistory()[0].outcome).toBe("not_answered");
    expect(screen.queryByText("HOME")).toBeNull();
    await act(async () => { vi.advanceTimersByTime(2100); });
    expect(screen.getByText("HOME")).toBeInTheDocument();
  });

  it("ends even if Twilio's hang-up event is missed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderCall();
    await settle();
    act(() => calls[0].emit("accept"));
    calls[0].state = "closed"; // hung up, but no event arrived
    await act(async () => { vi.advanceTimersByTime(1100); });
    expect(loadDialHistory()[0].outcome).toBe("answered");
    await act(async () => { vi.advanceTimersByTime(2100); });
    expect(screen.getByText("HOME")).toBeInTheDocument();
  });
});

describe("What a caller hears", () => {
  it("only plain sentences, never technical words or an error status", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(__dirname, "../../supabase/functions/twilio-voice-twiml/index.ts"), "utf8");
    const spoken = [...src.matchAll(/sayAndHangUp\("([^"]+)"\)/g), ...src.matchAll(/const SORRY = "([^"]+)"/g)].map((m) => m[1]);
    expect(spoken.length).toBeGreaterThan(4);
    for (const s of spoken) expect(s).not.toMatch(/server|config|signature|token|twilio|error|invalid|sid/i);
    // An error status makes Twilio play its own "application error" message.
    expect(src).not.toMatch(/status:\s*[45]\d\d/);
    expect(src).not.toMatch(/<Say>(?!\$\{)/); // every <Say> goes through sayAndHangUp
  });
});
