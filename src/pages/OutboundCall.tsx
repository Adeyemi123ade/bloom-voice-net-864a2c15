import { requestAccountCheck } from "@/lib/accountStatus";
import { tNow } from "@/lib/i18n/language";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Device, Call } from "@twilio/voice-sdk";
import { Mic, MicOff, PhoneOff, Phone, UserPlus, Volume2, VolumeX } from "lucide-react";
import MobileFrame from "@/components/MobileFrame";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { formatDisplay, toE164 } from "@/lib/phone";
import SaveContactDialog from "@/components/SaveContactDialog";
import { loadManualContacts, loadCachedContacts } from "@/lib/deviceContacts";
import { startCallForegroundService, stopCallForegroundService } from "@/lib/nativeCalls";
import { isOffline, useIsOnline } from "@/lib/network";
import {
  getAudioRoute,
  initialSpeakerSupport,
  onAudioRouteChange,
  setLoudspeaker,
  SpeakerUnsupportedError,
  type SpeakerSupport,
} from "@/lib/audioRoute";
import { toast } from "@/hooks/use-toast";
import { isCallableNumber, isPaidCallBlock, paidCallMessage, type PaidCallBlock } from "@/lib/paidCallRules";
import { addDialEntry, contactNameFor, finishDialEntry } from "@/lib/dialHistory";

/** How long the ended screen stays before going back by itself. */
const LEAVE_AFTER_END_MS = 2000;
const LEAVE_AFTER_FAIL_MS = 4000;

const callFailedText = () => tNow("oc.failed");

type Status = "connecting" | "ringing" | "connected" | "ended" | "failed";

export default function OutboundCall() {
  const { number } = useParams<{ number: string }>();
  const navigate = useNavigate();
  const { user, loading } = useAuth();

  const [status, setStatus] = useState<Status>("connecting");
  const [poorNetwork, setPoorNetwork] = useState(false);
  const online = useIsOnline();
  const [muted, setMuted] = useState(false);
  // Shows where the sound really is (read back from Android). Calls start on
  // the loudspeaker, unless a headset or Bluetooth device is in use.
  const [speakerOn, setSpeakerOn] = useState(true);
  const [speakerSupport, setSpeakerSupport] = useState<SpeakerSupport>(initialSpeakerSupport);
  // Set once the person taps the speaker button: kept for the rest of the call.
  const speakerChoiceRef = useRef<boolean | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [errorMsg, setErrorMsgState] = useState<string | null>(null);
  // Kept in a ref too: endLocally runs in the same tick as setErrorMsg, so it
  // must not read a stale state value and overwrite a specific message.
  const errorMsgRef = useRef<string | null>(null);
  const setErrorMsg = (m: string | null) => {
    errorMsgRef.current = m;
    setErrorMsgState(m);
  };
  const [askSave, setAskSave] = useState(false);

  const deviceRef = useRef<Device | null>(null);
  const callRef = useRef<Call | null>(null);
  const tickRef = useRef<number | null>(null);
  const dialedRef = useRef(false);
  const endedRef = useRef(false);
  // The Recent list entry for this call, and when it was answered.
  const entryRef = useRef<string | null>(null);
  const answeredAtRef = useRef<number | null>(null);

  const e164 = number ? toE164(decodeURIComponent(number)) ?? decodeURIComponent(number) : "";
  const display = e164 ? formatDisplay(e164) : "";
  const contactName = e164 ? contactNameFor(e164) : null;

  const isKnown = (() => {
    if (!e164) return true;
    const all = [...(loadCachedContacts() ?? []), ...loadManualContacts()];
    return all.some((c) => c.phones.includes(e164));
  })();

  useEffect(() => {
    document.title = `${tNow("oc.pageTitle", { name: contactName ?? display })} — Chichat`;
  }, [display, contactName]);

  useEffect(() => {
    if (!loading && !user) navigate("/login");
  }, [loading, user, navigate]);

  useEffect(() => {
    if (!user || !e164) return;
    // Hard guard: only ever dial once per mount. Prevents auto-redial after
    // a drop / re-render / StrictMode double-invoke.
    if (dialedRef.current) return;
    dialedRef.current = true;
    let cancelled = false;
    // Every number dialled goes on the Recent list, even if the call is refused.
    entryRef.current = addDialEntry(e164);

    const refuse = (reason: PaidCallBlock, dailyMinutes?: number | null) => {
      setErrorMsg(paidCallMessage(reason, dailyMinutes));
      endLocally("failed");
    };

    if (!isCallableNumber(e164)) {
      refuse("country");
      return;
    }
    if (isOffline()) {
      setErrorMsg(`${tNow("login.offlineTitle")}. ${tNow("login.offlineBody")}`);
      endLocally("failed");
      return;
    }

    (async () => {
      try {
        const { data, error } = await supabase.functions.invoke("twilio-voice-token", {
          body: {},
        });
        if (cancelled) return;
        if (isPaidCallBlock(data?.blocked)) {
          refuse(data.blocked, typeof data?.daily_minutes === "number" ? data.daily_minutes : null);
          return;
        }
        if (data?.blocked === "suspended") {
          requestAccountCheck();
          setErrorMsg(tNow("cs.cantCall"));
          endLocally("failed");
          return;
        }
        if (error || !data?.token) {
          throw new Error(error?.message ?? "Could not get voice token");
        }
        const device = new Device(data.token, {
          codecPreferences: [Call.Codec.Opus, Call.Codec.PCMU],
          logLevel: 1,
        });
        deviceRef.current = device;

        device.on("error", (e) => {
          console.error("Device error", e);
          setErrorMsg(callFailedText());
          endLocally("failed");
        });

        await device.register();

        if (cancelled || endedRef.current) return;

        // Start the Android foreground service BEFORE connecting so the
        // audio session is already in MODE_IN_COMMUNICATION when WebRTC
        // begins streaming. Without this, both ends hear silence.
        await startCallForegroundService();
        // Call mode starts on the earpiece: loudspeaker straight away, so the
        // ringing is heard, and once more in case Android was a moment late.
        void applyAudioRoute();
        window.setTimeout(() => void applyAudioRoute(), 700);

        const call = await device.connect({ params: { To: e164 } });
        callRef.current = call;
        setStatus("ringing");
        // The mute button follows what the call really does.
        call.on("mute", (isMuted: boolean) => setMuted(isMuted));

        call.on("accept", () => {
          answeredAtRef.current = Date.now();
          setStatus("connected");
          void applyAudioRoute();
          tickRef.current = window.setInterval(
            () => setSeconds((s) => s + 1),
            1000,
          );
        });
        // Twilio is trying to restore this phone's audio: say so, keep the call.
        call.on("reconnecting", () => setPoorNetwork(true));
        call.on("reconnected", () => setPoorNetwork(false));
        call.on("disconnect", () => endLocally("ended"));
        call.on("cancel", () => endLocally("ended"));
        call.on("reject", () => endLocally("ended"));
        call.on("error", (e) => {
          console.error("Call error", e);
          setErrorMsg(callFailedText());
          endLocally("failed");
        });
      } catch (err) {
        console.error("Outbound call failed", err);
        setErrorMsg(callFailedText());
        endLocally("failed");
      }
    })();

    return () => {
      cancelled = true;
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, e164]);

  const cleanup = () => {
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
    try {
      callRef.current?.removeAllListeners?.();
      callRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      deviceRef.current?.removeAllListeners?.();
      deviceRef.current?.disconnectAll?.();
      deviceRef.current?.unregister?.();
      deviceRef.current?.destroy();
    } catch {
      /* ignore */
    }
    void stopCallForegroundService();
    callRef.current = null;
    deviceRef.current = null;
  };

  const endLocally = (s: Status) => {
    if (endedRef.current) return;
    endedRef.current = true;
    cleanup();
    if (entryRef.current) {
      const answeredAt = answeredAtRef.current;
      finishDialEntry(
        entryRef.current,
        answeredAt ? "answered" : s === "failed" ? "failed" : "not_answered",
        answeredAt ? Math.round((Date.now() - answeredAt) / 1000) : undefined,
      );
    }
    setStatus(s);
    if (s === "failed" && seconds < 3 && errorMsgRef.current == null) {
      setErrorMsg(callFailedText());
    }
    // Do NOT auto-prompt to save the number after a call ends.
    // The user can tap the "Save contact" button if they want to.
  };

  // Safety net: if Twilio hung up but the hang-up event was missed, the
  // call is "closed"; end the screen then too.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (endedRef.current) return;
      const c = callRef.current as (Call & { status?: () => string }) | null;
      if (c?.status?.() === "closed") endLocally("ended");
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // When the call is over, show how it ended briefly, then go back by itself.
  useEffect(() => {
    if ((status !== "ended" && status !== "failed") || askSave) return;
    const id = window.setTimeout(
      () => navigate("/home", { replace: true }),
      status === "failed" ? LEAVE_AFTER_FAIL_MS : LEAVE_AFTER_END_MS,
    );
    return () => clearTimeout(id);
  }, [status, askSave, navigate]);

  const hangUp = () => {
    endLocally("ended");
    navigate("/home", { replace: true });
  };

  const toggleMute = () => {
    const c = callRef.current;
    if (!c) return;
    const next = !muted;
    c.mute(next);
    // Also switch the microphone itself, so the other person surely stops
    // (or starts) hearing this phone.
    try {
      c.getLocalStream?.()?.getAudioTracks().forEach((t) => {
        t.enabled = !next;
      });
    } catch {
      /* the call's own mute still applies */
    }
    setMuted(next);
  };

  /** Loudspeaker unless the person chose otherwise or a headset is in use. */
  const applyAudioRoute = async () => {
    if (speakerSupport === "none" || endedRef.current) return;
    try {
      const route = await getAudioRoute();
      const want = speakerChoiceRef.current ?? !(route.headset || route.bluetooth);
      const now = route.speaker === want ? route : await setLoudspeaker(want);
      if (!endedRef.current) setSpeakerOn(now.speaker);
    } catch (e) {
      if (e instanceof SpeakerUnsupportedError) {
        setSpeakerSupport("update");
        setSpeakerOn(false);
      } else {
        console.warn("[dial] audio route", e);
      }
    }
  };

  const toggleSpeaker = async () => {
    if (speakerSupport === "update") {
      toast({ title: tNow("cs.speakerNeedsUpdate") });
      return;
    }
    if (speakerSupport !== "native") return;
    const want = !speakerOn;
    speakerChoiceRef.current = want;
    try {
      const route = await setLoudspeaker(want);
      setSpeakerOn(route.speaker);
    } catch (e) {
      if (e instanceof SpeakerUnsupportedError) {
        setSpeakerSupport("update");
        setSpeakerOn(false);
        toast({ title: tNow("cs.speakerNeedsUpdate") });
      } else {
        console.warn("[dial] audio route", e);
        void getAudioRoute().then((r) => setSpeakerOn(r.speaker)).catch(() => {});
      }
    }
  };

  // Headset or Bluetooth plugged in or out: the button follows the real route.
  useEffect(() => {
    if (speakerSupport !== "native") return;
    return onAudioRouteChange((route) => {
      if (!endedRef.current && route.inCall !== false) setSpeakerOn(route.speaker);
    });
  }, [speakerSupport]);

  const inCall = status === "ringing" || status === "connected";

  const dur = `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, "0")}`;

  const statusText =
    !online && status !== "ended" && status !== "failed"
      ? tNow("login.offlineTitle")
      : poorNetwork && status === "connected"
        ? tNow("ch.poorNetwork")
        : status === "connecting"
      ? tNow("fb.connecting")
      : status === "ringing"
        ? tNow("oc.ringing")
        : status === "connected"
          ? dur
          : status === "failed"
            ? errorMsg ?? tNow("call.failed")
            : tNow("cs.ended");

  return (
    <MobileFrame>
      <div className="h-full w-full flex flex-col bg-background text-foreground">
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center gap-4">
          <div
            className="w-24 h-24 rounded-full flex items-center justify-center"
            style={{ backgroundColor: "hsl(var(--brand-deep))" }}
          >
            <Phone className="w-10 h-10" style={{ color: "#FFFFFF" }} />
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{tNow("ch.calling")}</p>
            <p className="text-lg font-semibold mt-1" data-testid="oc-name">{contactName ?? (display || "Unknown")}</p>
            {contactName && display && (
              <p className="text-sm text-muted-foreground" data-testid="oc-number">{display}</p>
            )}
            <p className="text-xs text-muted-foreground mt-2">{statusText}</p>
          </div>
        </div>

        <div className="px-6 pb-8 flex items-center justify-center gap-6">
          <button
            onClick={toggleMute}
            disabled={!inCall}
            aria-label={muted ? tNow("cc.unmute") : tNow("cc.mute")}
            className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 ${
              muted ? "bg-foreground text-background" : "bg-secondary text-foreground"
            }`}
          >
            {muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>

          {speakerSupport !== "none" && (
            <button
              onClick={toggleSpeaker}
              disabled={!inCall}
              data-testid="oc-speaker"
              aria-label={speakerOn ? tNow("cc.speakerOn") : tNow("cc.speakerOff")}
              title={speakerOn ? tNow("cc.loudspeaker") : tNow("cc.earpiece")}
              className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 ${
                speakerOn ? "bg-primary text-primary-foreground" : "bg-secondary text-foreground"
              }`}
            >
              {speakerOn ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
            </button>
          )}

          {status === "ended" || status === "failed" ? (
            <button
              onClick={() => navigate("/home", { replace: true })}
              className="w-16 h-16 rounded-full bg-primary hover:bg-primary/90 text-primary-foreground flex items-center justify-center"
              aria-label={tNow("oc.done")}
            >
              <Phone className="w-6 h-6" />
            </button>
          ) : (
            <button
              onClick={hangUp}
              aria-label={tNow("cc.endCall")}
              className="w-16 h-16 rounded-full flex items-center justify-center bg-destructive hover:bg-destructive/90 text-destructive-foreground active:scale-95 transition-transform"
            >
              <PhoneOff className="w-6 h-6" />
            </button>
          )}

          <button
            onClick={() => setAskSave(true)}
            disabled={!e164 || isKnown}
            aria-label={tNow("save.title")}
            className="w-14 h-14 rounded-full bg-secondary text-foreground flex items-center justify-center disabled:opacity-30"
          >
            <UserPlus className="w-5 h-5" />
          </button>
        </div>
      </div>

      {e164 && (
        <SaveContactDialog
          open={askSave}
          onOpenChange={setAskSave}
          phoneE164={e164}
        />
      )}
    </MobileFrame>
  );
}
