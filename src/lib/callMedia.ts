import { tNow } from "@/lib/i18n/language";
import type { LocalAudioTrack, LocalVideoTrack } from "twilio-video";
import { isLikelyInAppBrowser } from "@/lib/micPermission";

type PreparedCallMedia = {
  stream: MediaStream;
  audioTrack: LocalAudioTrack;
  videoTrack: LocalVideoTrack | null;
};

let preparedCallMedia: PreparedCallMedia | null = null;
// The microphone/camera request in progress, so the call screen can open
// straight away and pick the result up when it's ready.
let pendingPrepare: Promise<PreparedCallMedia> | null = null;

/** Start getting the microphone (and camera) without waiting for it. */
export function startPreparingCallMedia(isVideo: boolean): Promise<PreparedCallMedia> {
  const p = prepareCallMedia(isVideo);
  pendingPrepare = p;
  p.catch(() => {}).finally(() => {
    if (pendingPrepare === p) pendingPrepare = null;
  });
  return p;
}

/**
 * The prepared microphone/camera, waiting for a request still in progress.
 * Null if none was prepared (the caller then creates its own tracks).
 * Throws if the request in progress failed (e.g. permission refused).
 */
export async function takePreparedCallMedia(): Promise<PreparedCallMedia | null> {
  if (pendingPrepare) await pendingPrepare;
  return consumePreparedCallMedia();
}

function stopStream(stream: MediaStream) {
  stream.getTracks().forEach((track) => track.stop());
}

export function clearPreparedCallMedia() {
  if (!preparedCallMedia) return;
  stopStream(preparedCallMedia.stream);
  preparedCallMedia = null;
}

export function consumePreparedCallMedia() {
  const media = preparedCallMedia;
  preparedCallMedia = null;
  return media;
}

export async function prepareCallMedia(isVideo: boolean) {
  clearPreparedCallMedia();

  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Media devices are not supported in this browser.");
  }

  // The call library isn't part of the app's first download; it loads while
  // the phone switches the microphone on, so this doesn't take any longer.
  const [stream, twilio] = await Promise.all([
    navigator.mediaDevices.getUserMedia(
      isVideo
        ? { audio: true, video: { facingMode: "user", width: { ideal: 640 } } }
        : { audio: true, video: false },
    ),
    import("twilio-video"),
  ]);

  try {
    const rawAudioTrack = stream.getAudioTracks()[0];
    if (!rawAudioTrack) throw new Error("No microphone found.");

    const rawVideoTrack = isVideo ? stream.getVideoTracks()[0] : undefined;
    if (isVideo && !rawVideoTrack) throw new Error("No camera found.");

    preparedCallMedia = {
      stream,
      audioTrack: new twilio.LocalAudioTrack(rawAudioTrack),
      videoTrack: rawVideoTrack ? new twilio.LocalVideoTrack(rawVideoTrack) : null,
    };

    return preparedCallMedia;
  } catch (error) {
    stopStream(stream);
    throw error;
  }
}

export function formatCallMediaError(error: unknown, isVideo: boolean) {
  const name = typeof error === "object" && error && "name" in error
    ? String((error as { name?: string }).name)
    : "";

  if (name === "NotAllowedError") {
    if (isLikelyInAppBrowser()) {
      return tNow("cm.inApp");
    }
    return isVideo
      ? tNow("cm.blockedBoth")
      : tNow("cm.blockedMic");
  }
  if (name === "NotFoundError") {
    return isVideo ? tNow("cm.notFoundBoth") : tNow("mic.noneBody");
  }
  if (name === "NotReadableError") {
    return isVideo
      ? tNow("cm.busyBoth")
      : tNow("mic.busyBody");
  }

  // Anything else is a technical fault, never shown as is.
  return isVideo ? tNow("cm.cantBoth") : tNow("mic.blockedBody");
}