// TwiML endpoint hit by Twilio when the Voice SDK places an outbound call.
// Configure your TwiML App's Voice Request URL to:
//   https://<project-ref>.supabase.co/functions/v1/twilio-voice-twiml
// Method: POST
//
// The Voice SDK sends a custom "To" parameter (the destination PSTN number).
// We respond with TwiML that dials that number from your Twilio caller ID.
//
// SECURITY: this endpoint is public (verify_jwt = false, since Twilio's own
// webhook caller never sends a Supabase JWT). Without verifying the request
// actually came from Twilio, anyone who finds this URL could POST an
// arbitrary "To" number and get back live TwiML that dials it from your
// Twilio account on someone else's behalf — a toll-fraud vector. We verify
// the standard Twilio X-Twilio-Signature header before trusting anything in
// the request.
//
// REQUIRED before deploying this fix: set the TWILIO_AUTH_TOKEN secret
// (Twilio Console → Account → Auth Token) via
//   supabase secrets set TWILIO_AUTH_TOKEN=xxxx
// If it is not set, this function fails closed (rejects all requests) rather
// than silently skipping verification — so outbound calling will break until
// the secret is configured. Optionally set TWILIO_VOICE_TWIML_URL to the
// exact webhook URL configured in the Twilio Console if this function ever
// runs behind a proxy that rewrites the path seen by `req.url`.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.95.0";
import { beginPaidCall, isAllowedNumber, normaliseNumber } from "../_shared/paidCallRules.ts";
import { candidateUrls, isSignedByTwilio, publicFunctionUrl } from "../_shared/twilioSignature.ts";

// Paid-call limits: only allowed countries (checked here), then the
// person's plan, dial pad switch, new account wait, one call at a time,
// daily minutes and balance, checked and recorded in one database step
// (paid_call_begin). Twilio reports the real length back to this function
// (the <Dial action> below) when the call ends.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
};

function escapeXml(s: string) {
  return s.replace(/[<>&'"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!,
  );
}

// What a caller hears when the call can't go ahead for a reason that is ours,
// not theirs. Callers only ever hear plain words: never an error code, a
// setting's name or Twilio's own "application error" message (Twilio plays
// that whenever this function answers with an error status, so every answer
// below is a normal 200 with spoken words). The real reason goes to the logs.
const SORRY = "Sorry, this call can't be made right now. Please try again later.";

function sayAndHangUp(text: string): Response {
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${escapeXml(text)}</Say><Hangup/></Response>`,
    { headers: { "Content-Type": "text/xml" }, status: 200 },
  );
}

const FUNCTION_NAME = "twilio-voice-twiml";

/** The public address Twilio should call back, without any query string. */
function baseUrl(req: Request): string {
  return publicFunctionUrl(
    req.url,
    FUNCTION_NAME,
    Deno.env.get("TWILIO_VOICE_TWIML_URL"),
    Deno.env.get("SUPABASE_URL"),
  );
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const callerId = Deno.env.get("TWILIO_PHONE_NUMBER")?.trim();
    if (!callerId) {
      console.error("twilio-voice-twiml: TWILIO_PHONE_NUMBER not configured");
      return sayAndHangUp(SORRY);
    }

    const authToken = Deno.env.get("TWILIO_AUTH_TOKEN")?.trim();
    if (!authToken) {
      console.error("twilio-voice-twiml: TWILIO_AUTH_TOKEN not configured, rejecting request");
      return sayAndHangUp(SORRY);
    }

    const ct = req.headers.get("content-type") ?? "";
    if (!ct.includes("application/x-www-form-urlencoded")) {
      console.error("twilio-voice-twiml: unexpected content type", ct);
      return sayAndHangUp(SORRY);
    }

    const form = await req.formData();
    const params: Record<string, string> = {};
    for (const [k, v] of form.entries()) params[k] = String(v);

    const urls = candidateUrls(
      req.url,
      FUNCTION_NAME,
      Deno.env.get("TWILIO_VOICE_TWIML_URL"),
      Deno.env.get("SUPABASE_URL"),
    );
    if (!(await isSignedByTwilio(req.headers.get("X-Twilio-Signature"), authToken, urls, params))) {
      // No address matched: usually TWILIO_AUTH_TOKEN is not this account's
      // current Auth Token, or the TwiML App's Voice URL is another address.
      console.error("twilio-voice-twiml: invalid X-Twilio-Signature, rejecting request. Tried:", urls.join(" | "));
      // Nothing is dialled; the request gets the same plain sentence.
      return sayAndHangUp(SORRY);
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const query = new URL(req.url).searchParams;

    // End-of-call report from <Dial action>: store the real length.
    if (query.get("event") === "done") {
      const id = query.get("id");
      const duration = Number.parseInt(params["DialCallDuration"] ?? "0", 10);
      if (id) {
        const { error } = await admin
          .from("outbound_calls")
          .update({
            duration_seconds: Number.isFinite(duration) ? Math.max(0, duration) : 0,
            ended_at: new Date().toISOString(),
            status: params["DialCallStatus"] ?? null,
          })
          .eq("id", id);
        if (error) console.error("twilio-voice-twiml: could not save call length", error.message);
      }
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`,
        { headers: { "Content-Type": "text/xml" }, status: 200 },
      );
    }

    // Who is calling: the Voice SDK sends "client:<identity>", and the
    // identity is the user id put in the token by twilio-voice-token.
    const from = params["From"] ?? params["Caller"] ?? "";
    const userId = from.startsWith("client:") ? from.slice("client:".length) : "";
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      console.error("twilio-voice-twiml: unknown caller", from);
      return sayAndHangUp(SORRY);
    }

    const to = normaliseNumber(params["To"] ?? "");
    if (!isAllowedNumber(to)) {
      return sayAndHangUp("Calls to this number are not available.");
    }

    const decision = await beginPaidCall(admin, userId, to, params["CallSid"] ?? null);
    if (!decision.allowed) {
      switch (decision.reason) {
        case "too_new":
          return sayAndHangUp("Phone calls are available 24 hours after you join ChiChat.");
        case "daily_limit":
          return sayAndHangUp("You have used today's phone call minutes. Please try again tomorrow.");
        case "no_balance":
          return sayAndHangUp("You have no phone call minutes left.");
        case "busy":
          return sayAndHangUp("You are already on a phone call.");
        case "error":
          // Fail closed: if the call can't be counted, it isn't placed.
          return sayAndHangUp(SORRY);
        default:
          return sayAndHangUp(SORRY);
      }
    }
    const limit = decision.seconds;
    const row = { id: decision.id as string };

    const action = `${baseUrl(req)}?event=done&id=${encodeURIComponent(row.id)}`;
    const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Dial callerId="${escapeXml(callerId)}" answerOnBridge="true" timeLimit="${limit}" action="${escapeXml(action)}" method="POST">
    <Number>${escapeXml(to)}</Number>
  </Dial>
</Response>`;

    return new Response(twiml, {
      headers: { "Content-Type": "text/xml" },
      status: 200,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "error";
    console.error("twilio-voice-twiml error:", msg);
    return sayAndHangUp(SORRY);
  }
});
