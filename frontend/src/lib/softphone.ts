// The browser phone: one per tab, shared by the call card and the floating panel.
import { useSyncExternalStore } from "react";
import JsSIP from "jssip";

export interface SoftphoneLine {
  // Which telephony to dial through (see the dialplan).
  key: string;
  name: string;
  registered: boolean;
}

export interface SoftphoneCall {
  // The telephony's name, when there is more than one.
  line: string | null;
  direction: "in" | "out";
  phone: string;
  name: string | null;
  stage: "calling" | "ringing" | "incoming" | "talking";
  // When the conversation started.
  since: number | null;
  muted: boolean;
}

export interface SoftphoneState {
  // Signed in to the CRM's telephony server.
  connected: boolean;
  // The user's telephonies and whether each PBX has accepted them.
  lines: SoftphoneLine[];
  call: SoftphoneCall | null;
  // How the last call ended, when it failed.
  message: string | null;
}

let state: SoftphoneState = { connected: false, lines: [], call: null, message: null };
const listeners = new Set<() => void>();

function set(change: Partial<SoftphoneState>) {
  state = { ...state, ...change };
  listeners.forEach((l) => l());
}

const setCall = (change: Partial<SoftphoneCall>) => {
  if (state.call) set({ call: { ...state.call, ...change } });
};

export function useSoftphone(): SoftphoneState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state
  );
}

let ua: InstanceType<typeof JsSIP.UA> | null = null;
let signedInAs = "";
let session: any = null;
const audio = new Audio();
audio.autoplay = true;

// A plain two-tone ring, so no sound file is needed.
let ring: { context: AudioContext; timer: number } | null = null;

function startRinging() {
  stopRinging();
  const context = new AudioContext();
  const beep = () => {
    for (const delay of [0, 0.45]) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 440;
      gain.gain.value = 0.15;
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(context.currentTime + delay);
      oscillator.stop(context.currentTime + delay + 0.35);
    }
  };
  beep();
  ring = { context, timer: window.setInterval(beep, 2500) };
}

function stopRinging() {
  if (!ring) return;
  window.clearInterval(ring.timer);
  ring.context.close().catch(() => {});
  ring = null;
}

const ICE = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

const REASONS: Record<string, string> = {
  Busy: "Занято",
  Rejected: "Отклонён",
  "Not Found": "Номер не найден",
  Unavailable: "Абонент недоступен",
  "No Answer": "Не отвечает",
  "User Denied Media Access": "Браузеру запрещён доступ к микрофону",
};

function playRemote(connection: RTCPeerConnection) {
  connection.addEventListener("track", (e) => {
    audio.srcObject = e.streams[0];
  });
}

function follow(s: any) {
  const finish = (message: string | null) => {
    if (session !== s) return;
    session = null;
    stopRinging();
    audio.srcObject = null;
    set({ call: null, message });
  };
  s.on("progress", () => {
    if (state.call?.direction === "out") setCall({ stage: "ringing" });
  });
  s.on("confirmed", () => {
    stopRinging();
    setCall({ stage: "talking", since: Date.now() });
  });
  s.on("ended", () => finish(null));
  s.on("failed", (e: any) => finish(e.cause === "Canceled" ? null : (REASONS[e.cause] ?? `Звонок не состоялся: ${e.cause}`)));
}

export function connectSoftphone(user: string, password: string) {
  if (ua && signedInAs === `${user}:${password}`) return;
  disconnectSoftphone();
  signedInAs = `${user}:${password}`;
  const phone = new JsSIP.UA({
    sockets: [new JsSIP.WebSocketInterface(`wss://${window.location.host}/sip-ws`)],
    uri: `sip:${user}@${window.location.hostname}`,
    password,
    session_timers: false,
  });
  phone.on("registered", () => set({ connected: true }));
  phone.on("unregistered", () => set({ connected: false }));
  phone.on("registrationFailed", () => set({ connected: false }));
  phone.on("disconnected", () => set({ connected: false }));
  phone.on("newRTCSession", ({ originator, session: s }: any) => {
    if (originator !== "remote") return;
    if (session) {
      s.terminate({ status_code: 486 });
      return;
    }
    session = s;
    follow(s);
    s.on("peerconnection", (e: any) => playRemote(e.peerconnection));
    startRinging();
    set({
      message: null,
      call: { line: lineName(s.remote_identity.display_name), direction: "in", phone: s.remote_identity.uri.user, name: null, stage: "incoming", since: null, muted: false },
    });
  });
  phone.start();
  ua = phone;
}

export function disconnectSoftphone() {
  stopRinging();
  ua?.stop();
  ua = null;
  signedInAs = "";
  session = null;
  set({ connected: false, lines: [], call: null });
}

export const setLines = (lines: SoftphoneLine[]) => set({ lines });
const lineName = (key: string) => (state.lines.length > 1 ? (state.lines.find((l) => l.key === key)?.name ?? null) : null);
export const setCallerName = (name: string | null) => setCall({ name });
export const clearSoftphoneMessage = () => set({ message: null });

export function dialNumber(phone: string, name: string | null, lineKey: string) {
  const number = phone.replace(/[^0-9*#]/g, "");
  if (!ua || !number || session) return;
  set({ message: null, call: { line: lineName(lineKey), direction: "out", phone, name, stage: "calling", since: null, muted: false } });
  const s = ua.call(`sip:t${lineKey}${number}@${window.location.hostname}`, {
    mediaConstraints: { audio: true, video: false },
    pcConfig: ICE,
  });
  // "failed" may already have fired (no microphone, for one).
  if (!state.call) return;
  session = s;
  follow(s);
  if (s.connection) playRemote(s.connection);
}

export function answerCall() {
  session?.answer({ mediaConstraints: { audio: true, video: false }, pcConfig: ICE });
}

export function hangUp() {
  session?.terminate();
}

export function toggleMute() {
  if (!session || !state.call) return;
  if (state.call.muted) session.unmute();
  else session.mute();
  setCall({ muted: !state.call.muted });
}

export const sendDigit = (digit: string) => session?.sendDTMF(digit);
