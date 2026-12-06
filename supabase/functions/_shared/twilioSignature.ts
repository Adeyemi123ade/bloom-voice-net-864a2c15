// Checking that a webhook request really came from Twilio.
//
// Twilio signs the exact public address it called (query string included)
// plus the sorted POST fields with the account's Auth Token:
//   Base64(HMAC-SHA1(authToken, url + key1 + value1 + key2 + value2 ...))
// https://www.twilio.com/docs/usage/security#validating-requests
//
// Inside Supabase the function does not see that public address: req.url can
// be http:// and can lack the /functions/v1 part. Rebuilding the wrong address
// makes every genuine call fail the check, and Twilio then says "An
// application error has occurred. Goodbye." So the check accepts the
// signature for any of the addresses the request could have been sent to.
// That is still safe: a match needs the Auth Token, which only Twilio has.

/** The public address of this function, without a query string. */
export function publicFunctionUrl(
  reqUrl: string,
  functionName: string,
  configured?: string | null,
  supabaseUrl?: string | null,
): string {
  const set = configured?.trim();
  if (set) return set.replace(/\?.*$/, "");
  const base = supabaseUrl?.trim().replace(/\/+$/, "");
  if (base) return `${base}/functions/v1/${functionName}`;
  const u = new URL(reqUrl);
  return `https://${u.host}${u.pathname.startsWith("/functions/v1/") ? "" : "/functions/v1"}${u.pathname}`;
}

/** Every address Twilio may have signed for this request, best guess first. */
export function candidateUrls(
  reqUrl: string,
  functionName: string,
  configured?: string | null,
  supabaseUrl?: string | null,
): string[] {
  const u = new URL(reqUrl);
  const search = u.search;
  const list = [
    configured?.trim() ? configured.trim().replace(/\?.*$/, "") + search : "",
    supabaseUrl?.trim() ? publicFunctionUrl(reqUrl, functionName, null, supabaseUrl) + search : "",
    publicFunctionUrl(reqUrl, functionName) + search,
    reqUrl,
    reqUrl.replace(/^http:/, "https:"),
  ];
  return [...new Set(list.filter(Boolean))];
}

/** The signature Twilio would send for this address and these fields. */
export async function twilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>,
): Promise<string> {
  let data = url;
  for (const key of Object.keys(params).sort()) data += key + params[key];
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(authToken),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

/** True when the signature matches one of the addresses. */
export async function isSignedByTwilio(
  signature: string | null,
  authToken: string,
  urls: string[],
  params: Record<string, string>,
): Promise<boolean> {
  if (!signature) return false;
  for (const url of urls) {
    if (timingSafeEqual(await twilioSignature(authToken, url, params), signature)) return true;
  }
  return false;
}
