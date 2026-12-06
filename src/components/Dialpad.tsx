import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { canStartAnotherCall } from "@/lib/callStart";
import { Phone, Delete, Search, UserPlus, PhoneOutgoing } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { toE164, formatDisplay } from "@/lib/phone";
import { useNavigate } from "react-router-dom";
import { toast } from "@/hooks/use-toast";
import { activeCallPath, getActiveCall } from "@/lib/activeCall";
import {
  loadCachedContacts,
  loadManualContacts,
  type DeviceContact,
} from "@/lib/deviceContacts";
import BottomNav from "@/components/BottomNav";
import { useLanguage } from "@/lib/i18n/context";
import { cleanDialText, contactNameFor, loadDialHistory, type DialEntry } from "@/lib/dialHistory";

/** "14:05" today, otherwise a short date. */
function whenText(at: number): string {
  const d = new Date(at);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short" });
}

function talkTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, "0")}`;
}

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** Optional initial value (e.g. when re-dialing). */
  initial?: string;
}

const KEYS: { d: string; sub?: string }[] = [
  { d: "1" }, { d: "2", sub: "ABC" }, { d: "3", sub: "DEF" },
  { d: "4", sub: "GHI" }, { d: "5", sub: "JKL" }, { d: "6", sub: "MNO" },
  { d: "7", sub: "PQRS" }, { d: "8", sub: "TUV" }, { d: "9", sub: "WXYZ" },
  { d: "*" }, { d: "0", sub: "+" }, { d: "#" },
];

/** Per-letter avatar tint inspired by reference screen. */
const AVATAR_TINTS = [
  { bg: "bg-emerald-500/15", border: "border-emerald-400/40", text: "text-emerald-400" },
  { bg: "bg-amber-500/15",   border: "border-amber-400/40",   text: "text-amber-400" },
  { bg: "bg-sky-500/15",     border: "border-sky-400/40",     text: "text-sky-400" },
  { bg: "bg-fuchsia-500/15", border: "border-fuchsia-400/40", text: "text-fuchsia-400" },
  { bg: "bg-rose-500/15",    border: "border-rose-400/40",    text: "text-rose-400" },
  { bg: "bg-indigo-500/15",  border: "border-indigo-400/40",  text: "text-indigo-400" },
];

function tintFor(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_TINTS[h % AVATAR_TINTS.length];
}

function initialOf(name: string) {
  return name.trim().charAt(0).toUpperCase() || "?";
}

/** Tone-on-tap for digit keys (cheap WebAudio beep). */
function playKeyTone() {
  try {
    const AC =
      (window as unknown as { AudioContext?: typeof AudioContext })
        .AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 600;
    g.gain.value = 0.04;
    o.connect(g);
    g.connect(ctx.destination);
    o.start();
    setTimeout(() => {
      o.stop();
      ctx.close();
    }, 60);
  } catch {
    /* ignore */
  }
}

export default function Dialpad({ open, onOpenChange, initial: init = "" }: Props) {
  const [value, setValue] = useState(init);
  const { t } = useLanguage();
  // Where the next digit goes. The number is a real text field with the
  // phone's keyboard turned off (inputMode "none"): tapping puts the cursor
  // there, a long press offers the phone's own Paste, and the keys insert and
  // backspace deletes at the cursor, so a wrong digit in the middle can be
  // fixed without clearing the number.
  const [caret, setCaret] = useState(init.length);
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  // Load contacts once per open
  const allContacts = useMemo<DeviceContact[]>(() => {
    if (!open) return [];
    const merged = [...(loadCachedContacts() ?? []), ...loadManualContacts()];
    const seen = new Set<string>();
    return merged.filter((c) => {
      const key = `${c.name}|${c.phones[0] ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [open]);

  const filteredContacts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = search.replace(/[^\d]/g, "");
    if (!q) return [...allContacts].sort((a, b) => a.name.localeCompare(b.name));
    return allContacts.filter((c) => {
      if (c.name.toLowerCase().includes(q)) return true;
      if (digits && c.phones.some((p) => p.replace(/[^\d]/g, "").includes(digits))) return true;
      return false;
    });
  }, [allContacts, search]);

  // Numbers called from the dial pad, newest first.
  const recent = useMemo<(DialEntry & { name: string | null })[]>(() => {
    if (!open) return [];
    return loadDialHistory()
      .slice(0, 15)
      .map((e) => ({ ...e, name: contactNameFor(e.number) }));
  }, [open]);

  const filteredRecent = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = search.replace(/[^\d]/g, "");
    if (!q) return recent;
    return recent.filter(
      (e) =>
        (e.name && e.name.toLowerCase().includes(q)) ||
        (digits && e.number.replace(/[^\d]/g, "").includes(digits)),
    );
  }, [recent, search]);

  const e164Preview = value ? toE164(value) : null;

  const at = Math.min(caret, value.length);

  /** The selected part of the number (start = end when nothing is selected). */
  const selection = (): [number, number] => {
    const el = inputRef.current;
    if (el && document.activeElement === el && el.selectionStart != null && el.selectionEnd != null) {
      return [Math.min(el.selectionStart, value.length), Math.min(el.selectionEnd, value.length)];
    }
    return [at, at];
  };

  /** Insert at the cursor (replacing a selection) and move the cursor after it. */
  const insertAtCursor = (chunk: string) => {
    if (!chunk) return;
    const [a, b] = selection();
    setValue(value.slice(0, a) + chunk + value.slice(b));
    setCaret(a + chunk.length);
  };

  /** Delete the selection, or the digit just before the cursor (never the whole number). */
  const backspace = () => {
    const [a, b] = selection();
    if (a !== b) {
      setValue(value.slice(0, a) + value.slice(b));
      setCaret(a);
      return;
    }
    if (a === 0) return;
    setValue(value.slice(0, a - 1) + value.slice(a));
    setCaret(a - 1);
  };

  // Keep the field's own cursor where the keys put it.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (el && document.activeElement === el) el.setSelectionRange(at, at);
  }, [at, value]);

  const press = (k: string) => {
    playKeyTone();
    insertAtCursor(k);
  };

  // Hold 0 for "+": replaces the 0 that the press just typed.
  const longZero = () => {
    if (at > 0 && value[at - 1] === "0") {
      setValue(value.slice(0, at - 1) + "+" + value.slice(at));
    } else {
      insertAtCursor("+");
    }
  };

  // Physical keyboards (laptops): type digits, Backspace/Delete, arrows.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (/^[\d*#+]$/.test(e.key)) {
        e.preventDefault();
        insertAtCursor(e.key);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        backspace();
      } else if (e.key === "Delete") {
        e.preventDefault();
        if (at < value.length) setValue(value.slice(0, at) + value.slice(at + 1));
      } else if (e.key === "ArrowLeft") {
        setCaret(Math.max(0, at - 1));
      } else if (e.key === "ArrowRight") {
        setCaret(Math.min(value.length, at + 1));
      } else if (e.key === "Home") {
        setCaret(0);
      } else if (e.key === "End") {
        setCaret(value.length);
      } else if (e.key === "Enter" && value) {
        placeCall(value);
      }
    };
    // Ctrl+V / Cmd+V on a laptop while nothing else has the focus.
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      const text = e.clipboardData?.getData("text") ?? "";
      if (!text) return;
      e.preventDefault();
      insertAtCursor(cleanDialText(text));
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  });

  const placeCall = (raw: string) => {
    // Already on a ChiChat call: go back to it instead of dialling out.
    const active = getActiveCall();
    if (active) {
      onOpenChange(false);
      navigate(activeCallPath(active));
      return;
    }
    const e164 = toE164(raw.trim());
    if (!e164) {
      toast({
        title: t("dial.invalid"),
        description: t("dial.format"),
        variant: "destructive",
      });
      return;
    }
    if (!canStartAnotherCall()) return;
    onOpenChange(false);
    navigate(`/dial/${encodeURIComponent(e164)}`);
  };

  const callTyped = () => placeCall(value);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          // Phone: the whole screen. Tablet/desktop: exactly the app's own
          // column (same size and place as MobileFrame), so it covers it fully
          // instead of sitting as a smaller card on top of it.
          className="max-w-none w-full inset-0 h-full max-h-none translate-x-0 translate-y-0 md:inset-auto md:left-1/2 md:top-1/2 md:-translate-x-1/2 md:-translate-y-1/2 md:w-[460px] md:h-[min(100vh,820px)] p-0 gap-0 bg-background rounded-none md:rounded-2xl border-0 md:border md:border-border shadow-none md:shadow-2xl flex flex-col overflow-hidden pb-[calc(70px+env(safe-area-inset-bottom))] [&>button.absolute]:hidden"
        >
        <DialogTitle className="sr-only">{t("dial.call")}</DialogTitle>

        {/* Header — Add Contact action; navigation handled by bottom nav. */}
        <header className="px-4 pt-4 pb-2 flex items-center justify-end shrink-0">
          <button
            type="button"
            aria-label={t("dial.addContact")}
            onClick={() => {
              const prefill = value ? toE164(value) : null;
              onOpenChange(false);
              navigate(prefill ? `/contacts/new?phone=${encodeURIComponent(prefill)}` : "/contacts/new");
            }}
            className="h-10 px-3 rounded-full hover:bg-secondary flex items-center gap-2 text-sm font-medium text-foreground"
          >
            <UserPlus className="w-5 h-5" />
            {t("dial.addContact")}
          </button>
        </header>

        {/*
          Search + contact list + keypad panel share one scroll region.
          Previously the contact list had its own capped height while the
          keypad panel was pinned with mt-auto inside an overflow-hidden
          dialog — on a short viewport (or with several contacts) the
          combined content could exceed the available height with no way
          to reach the bottom keypad rows. Wrapping them together in a
          single flex-1 + min-h-0 + overflow-y-auto container means the
          keypad always renders at full size and, if there isn't enough
          room, the whole region scrolls to reach it instead of clipping it.
        */}
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        {/* Search */}
        <div className="px-5 pb-3 shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("dial.searchPh")}
              className="w-full h-12 pl-11 pr-4 rounded-2xl bg-secondary/40 border border-border/30 text-sm placeholder:text-muted-foreground/70 focus:outline-none focus:border-primary/40"
            />
          </div>
        </div>

        {/* Contact list — capped height so the keypad below isn't pushed too
            far down when there are many contacts; the outer container above
            handles scrolling if the total content still exceeds the viewport. */}
        <div className="px-5 pb-2 flex-1 min-h-[88px] overflow-y-auto space-y-2">
          {filteredRecent.length > 0 && (
            <section aria-label={t("dial.recent")} data-testid="dial-recent" className="space-y-2 pb-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
                {t("dial.recent")}
              </p>
              {filteredRecent.map((e) => (
                <div key={e.id} className="flex items-center gap-3 p-2 rounded-2xl bg-secondary/50">
                  <span className="w-10 h-10 rounded-xl border border-border/40 bg-secondary flex items-center justify-center shrink-0 text-muted-foreground">
                    <PhoneOutgoing className="w-4 h-4" />
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold truncate text-foreground">
                      {e.name ?? (formatDisplay(e.number) || e.number)}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {[
                        e.name ? formatDisplay(e.number) || e.number : null,
                        e.outcome === "answered" && e.seconds
                          ? talkTime(e.seconds)
                          : e.outcome === "not_answered"
                            ? t("dial.notAnswered")
                            : e.outcome === "failed"
                              ? t("dial.didntConnect")
                              : null,
                        whenText(e.at),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <button
                    onClick={() => placeCall(e.number)}
                    aria-label={t("dial.callName", { name: e.name ?? e.number })}
                    className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors"
                    style={{ backgroundColor: "hsl(var(--brand-deep))", color: "#FFFFFF" }}
                  >
                    <Phone className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </section>
          )}
          {filteredContacts.length === 0 ? (
            <p className="text-xs text-muted-foreground/70 italic py-6 text-center">
              {search ? t("dial.noMatch") : t("dial.empty")}
            </p>
          ) : (
            filteredContacts.map((c) => {
              const tint = tintFor(c.name);
              return (
                <div
                  key={`${c.name}-${c.phones[0]}`}
                  className="flex items-center gap-3 p-2 rounded-2xl bg-secondary/50"
                >
                  <span
                    className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 text-base font-bold overflow-hidden ${tint.bg} ${tint.border} ${tint.text}`}
                  >
                    {c.avatar ? (
                      <img src={c.avatar} alt="" className="w-full h-full object-cover" />
                    ) : (
                      initialOf(c.name)
                    )}
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold truncate text-foreground">{c.name}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {formatDisplay(c.phones[0]) || c.phones[0]}
                    </p>
                  </div>
                  <button
                    onClick={() => placeCall(c.phones[0])}
                    aria-label={t("dial.callName", { name: c.name })}
                    className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors"
                    style={{ backgroundColor: "hsl(var(--brand-deep))", color: "#FFFFFF" }}
                  >
                    <Phone className="w-4 h-4" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Number: tap a digit to put the cursor there. */}
        <div className="mx-4 mt-2 shrink-0">
          <input
            ref={inputRef}
            type="text"
            // No phone keyboard: the dial pad below is the keyboard. The field
            // still takes a long press, so the phone offers Paste.
            inputMode="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label={t("dial.phoneNumber")}
            data-testid="dial-number"
            placeholder={t("dial.enter")}
            value={value}
            onChange={(e) => {
              const el = e.currentTarget;
              const cleaned = cleanDialText(el.value);
              setValue(cleaned);
              setCaret(cleaned === el.value ? (el.selectionStart ?? cleaned.length) : cleaned.length);
            }}
            onPaste={(e) => {
              const text = e.clipboardData?.getData("text") ?? "";
              if (!text) return;
              e.preventDefault();
              insertAtCursor(cleanDialText(text));
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? value.length)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && value) {
                e.preventDefault();
                placeCall(value);
              }
            }}
            className="w-full h-10 px-2 bg-transparent border-0 outline-none text-center text-[24px] font-light tracking-wide text-foreground caret-primary placeholder:text-muted-foreground/60 placeholder:text-xl"
          />

          {/* Live formatted preview */}
          <div className="h-4 text-xs text-muted-foreground text-center truncate">
            {e164Preview && formatDisplay(e164Preview) !== value
              ? formatDisplay(e164Preview)
              : "\u00A0"}
          </div>
        </div>

        {/* Keypad, with Call and Backspace as its last row (same spacing as
            the digits, instead of a separate block further down). */}
        {/* The keypad sits in its own card: thin green line, soft shadow (approved option A).
            Kept compact so more contacts fit above it. */}
        <div className="mx-3 mt-1.5 mb-2 rounded-2xl bg-card border border-primary/20 shadow-[0_2px_10px_rgba(14,88,62,0.08)] p-2.5 shrink-0" data-testid="dial-keypad-card">
          <div className="grid grid-cols-3 gap-2">
            {KEYS.map((k) => (
              <button
                key={k.d}
                // Keep the cursor in the number while tapping keys.
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => press(k.d)}
                onContextMenu={(e) => {
                  if (k.d === "0") {
                    e.preventDefault();
                    longZero();
                  }
                }}
                className="h-11 rounded-xl flex flex-col items-center justify-center transition-colors active:opacity-80"
                style={{ backgroundColor: "hsl(var(--brand-deep))", color: "#FFFFFF" }}
              >
                <span className="text-lg font-semibold leading-none" style={{ color: "#FFFFFF" }}>
                  {k.d}
                </span>
                {k.sub && (
                  <span className="text-[8px] tracking-[0.2em] leading-none mt-0.5" style={{ color: "#FFFFFF" }}>
                    {k.sub}
                  </span>
                )}
              </button>
            ))}
            <div />
            <button
              onClick={callTyped}
              disabled={!value}
              aria-label={t("dial.call")}
              className="h-11 rounded-xl flex items-center justify-center disabled:cursor-not-allowed disabled:opacity-40 transition-colors bg-primary text-primary-foreground active:opacity-80"
            >
              <Phone className="w-5 h-5" />
            </button>
            <button
              aria-label={t("dial.backspace")}
              onPointerDown={(e) => e.preventDefault()}
              onClick={backspace}
              disabled={value.length === 0}
              className="h-11 rounded-xl flex items-center justify-center text-foreground hover:bg-secondary active:bg-secondary disabled:opacity-30"
            >
              <Delete className="w-5 h-5" />
            </button>
          </div>
        </div>
        </div>
        {/* end shared scroll region */}

        {/* Bottom nav inside dialer — closes overlay on tap, then routes. */}
        <BottomNav active="calls" onBeforeNavigate={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
