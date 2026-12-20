import { lastCallTimeline, type SavedTimeline } from "@/lib/callTimeline";
import { useLanguage } from "@/lib/i18n/context";

const secs = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

/**
 * How long the last call took to connect on this phone, in plain words.
 * Answering side: from tapping Accept. Calling side: ringing is the other
 * person's choice, so "connected" is counted from when they answered.
 */
export default function LastCallTiming({ timeline = lastCallTimeline() }: { timeline?: SavedTimeline | null }) {
  const { t } = useLanguage();
  const marks = timeline?.marks;
  if (!timeline || !marks) return null;
  const caller = timeline.role === "caller";
  const rows: [string, string][] = [];
  if (marks.media !== undefined) rows.push([t("timing.mic"), secs(marks.media)]);
  if (marks.joined !== undefined) rows.push([t("timing.joined"), secs(marks.joined)]);
  if (marks.connected !== undefined) {
    if (!caller) rows.push([t("timing.connected"), secs(marks.connected)]);
    else if (marks.answered !== undefined) rows.push([t("timing.afterAnswer"), secs(marks.connected - marks.answered)]);
  } else if (!caller || marks.answered !== undefined) {
    // Answered but never connected. (A call nobody answered isn't a fault.)
    rows.push([t("timing.connected"), t("dial.didntConnect")]);
  }
  if (rows.length === 0) return null;
  return (
    <section className="mt-6 rounded-2xl border border-border p-4" data-testid="last-call-timing">
      <p className="text-sm font-medium text-foreground">
        {t("timing.title")} · <span className="text-muted-foreground font-normal">{caller ? t("timing.called") : t("timing.answered")}</span>
      </p>
      <dl className="mt-2 space-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between text-sm">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-foreground tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
