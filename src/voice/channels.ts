// Plain values shared by the server and the browser. No zod here: the browser bundle must stay free of it.

/** The server's answer once a session is gone; the browser watches for it to tear its call down. */
export const VOICE_SESSION_ENDED_MESSAGE = "The voice session ended. Start the call again.";
/** Realtime channel: a reply for the call is waiting (the browser then polls by cursor). */
export const VOICE_REPLY_CHANNEL = "beesk-voice-reply";
/** Realtime channel: a call session began, so other windows catch up on missed replies. */
export const VOICE_CALL_CHANNEL = "beesk-voice-call";
/** Realtime channel: voice was switched on or off, so every window reads the setting again. */
export const VOICE_ENABLED_CHANNEL = "beesk-voice-enabled";
