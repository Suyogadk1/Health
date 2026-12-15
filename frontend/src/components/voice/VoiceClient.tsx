"use client";

import { useEffect, useRef, useState } from "react";
import { Sparkles, AlertTriangle } from "lucide-react";
import { CHAT_LANGUAGES } from "@/lib/voice/languages";
import { useAIVoice } from "@/hooks/useAIVoice";
import { VoiceAvatar } from "./VoiceAvatar";
import { VoiceControls } from "./VoiceControls";
import { AudioVisualizer } from "./AudioVisualizer";
import { VoiceService } from "@/lib/voice/voiceService";
import { BackButton } from "@/components/navigation/BackButton";
import { createClient } from "@/lib/supabase/client";
import type { VoiceState } from "@/types";

const STATE_LABEL: Record<VoiceState, string> = {
  idle: "Tap to begin speaking",
  connecting: "Connecting…",
  listening: "Listening to you…",
  thinking: "Reflecting…",
  speaking: "Speaking with you…",
  ended: "Call ended",
};

const SAMPLE_PROMPTS = [
  "I'm feeling a little overwhelmed today.",
  "Can you guide me through a mindful breath?",
  "My thoughts won't slow down enough to sleep.",
];

export function VoiceClient({ isGuest = false }: { isGuest?: boolean }) {
  const { settings, updateSettings } = useAIVoice();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const callActive = useRef(false);
  const mutedRef = useRef(false);
  const conversationRef = useRef<string | null>(null);
  const [state, setState] = useState<VoiceState>("idle");
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [lastReply, setLastReply] = useState<string | null>(null);
  const [lastTranscript, setLastTranscript] = useState("");
  const sampleRef = useRef(false);
  const serviceRef = useRef<VoiceService | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval>>();
  const requestRef = useRef<AbortController | null>(null);
  const phaseRef = useRef<VoiceState>("idle");
  const [crisisReply, setCrisisReply] = useState<string | null>(null);
  const supabase = createClient();

  function transition(next: VoiceState) {
    phaseRef.current = next;
    setState(next);
  }
  function cancelPendingReply() {
    requestRef.current?.abort();
    requestRef.current = null;
  }
  function resumeListening() {
    if (!callActive.current) return;
    if (sampleRef.current) endCall();
    else transition("listening");
  }
  useEffect(() => {
    const service = new VoiceService({
      onReady: resumeListening,
      onSpeechStart: () => {
        if (!callActive.current) return;
        cancelPendingReply();
        setError(null);
        transition("listening");
      },
      onTranscribing: () => { if (callActive.current) transition("thinking"); },
      onTranscript: handleTranscript,
      onSpeakingStart: () => { if (callActive.current) transition("speaking"); },
      onSpeakingEnd: resumeListening,
      onRecovering: message => {
        if (!callActive.current) return;
        setError(message);
        resumeListening();
      },
      onError: message => {
        if (!callActive.current) return;
        setError(message);
        endCall();
      },
    });
    serviceRef.current = service;
    return () => {
      callActive.current = false;
      cancelPendingReply();
      service.close();
      if (timerRef.current) clearInterval(timerRef.current);
    };
    // Call callbacks read current values from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleTranscript(text: string) {
    text = text.trim();
    if (!callActive.current || !text) return;
    cancelPendingReply();
    transition("thinking");
    setError(null);
    setLastTranscript(text);
    setLastReply(null);
    const controller = new AbortController();
    requestRef.current = controller;
    const current = () => callActive.current && requestRef.current === controller && !controller.signal.aborted;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!current()) return;
      const res = await fetch("/api/chat", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token || "demo-token"}`,
        },
        body: JSON.stringify({ conversationId: conversationRef.current, message: text, language: settingsRef.current.language || "en-US", voiceCall: true }),
      });
      if (!res.ok) throw new Error("Connection failed");
      const data = await res.json();
      if (!current()) return;
      if (typeof data.reply !== "string" || !data.reply.trim()) throw new Error("Empty reply");
      setLastReply(data.reply);
      if (data.isDangerous === true || data.risk === "high" || data.risk === "crisis") setCrisisReply(data.reply);
      serviceRef.current?.speak(data.reply);
    } catch {
      if (!current()) return;
      setError("The connection was interrupted. I'm listening again; please try once more.");
      resumeListening();
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
    }
  }

  function startCall(sample?: string) {
    if (callActive.current) return;
    setError(null);
    callActive.current = true;
    conversationRef.current = crypto.randomUUID();
    sampleRef.current = Boolean(sample);
    setLastTranscript("");
    setLastReply(null);
    setCrisisReply(null);
    mutedRef.current = false;
    setMuted(false);
    transition("connecting");
    setSeconds(0);
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => setSeconds(s => s + 1), 1000);
    void serviceRef.current?.open(settingsRef.current.language || "en-US", Boolean(sample));
    if (sample) void handleTranscript(sample);
  }
  function endCall() {
    callActive.current = false;
    cancelPendingReply();
    serviceRef.current?.close();
    if (timerRef.current) clearInterval(timerRef.current);
    transition("ended");
  }
  function toggleMute() {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    serviceRef.current?.setMuted(next);
    if (next && phaseRef.current === "thinking" && !requestRef.current && !sampleRef.current) resumeListening();
  }

  const minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
  const secs = String(seconds % 60).padStart(2, "0");

  return (
    <main className="flex flex-1 flex-col items-center justify-between gap-5 px-4 py-4 sm:px-6 sm:py-8 pb-28 md:pb-8 w-full max-w-2xl mx-auto">
      <div className="w-full flex items-center justify-between">
        <BackButton fallbackHref="/dashboard" label="Dashboard" />
      </div>

      <div className="flex flex-col items-center justify-center gap-5 my-auto w-full">
        <label className="text-sm">Conversation language <select aria-label="Conversation language" disabled={state !== "idle" && state !== "ended"} value={settings.language || "en-US"} onChange={e => updateSettings({ language: e.target.value, voiceURI: undefined })} className="rounded-lg border p-2">{CHAT_LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}</select></label>
        <VoiceAvatar state={state} muted={muted} />
        <p className="text-xs text-soft-gray text-center">Speak naturally. Pause to send, or speak over MindCare to interrupt.</p>

        <div className="text-center max-w-md">
          <p className="font-serif text-lg text-charcoal">
            {state === "listening" && muted ? "Microphone muted" : STATE_LABEL[state]}
          </p>
          {(state === "listening" || state === "speaking" || state === "thinking") && (
            <p className="mt-1 text-xs text-soft-gray">
              {minutes}:{secs}
            </p>
          )}
        </div>

        {(state === "listening" || state === "speaking") && (
          <AudioVisualizer analyser={serviceRef.current?.getAnalyser()} />
        )}

        {lastTranscript && <p className="max-w-md text-sm text-charcoal" aria-live="polite">You: {lastTranscript}</p>}
        {crisisReply && (
          <aside role="alert" className="max-w-md rounded-2xl border-2 border-red-500/80 bg-red-50/95 p-4 text-center text-sm text-red-950">
            <div className="mb-1 flex items-center justify-center gap-1.5 font-semibold text-red-700">
              <AlertTriangle size={14} /> Safety &amp; Crisis Support
            </div>
            <p className="leading-relaxed">{crisisReply}</p>
          </aside>
        )}
        {lastReply && lastReply !== crisisReply && (
          <div className="max-w-md rounded-2xl border-2 border-emerald-400/80 bg-emerald-50/90 p-4 text-center text-sm text-emerald-950">
            <div className="mb-1 flex items-center justify-center gap-1 text-xs font-medium text-emerald-800">
              <Sparkles size={13} /> Mindful Companion
            </div>
            <p className="leading-relaxed">{lastReply}</p>
          </div>
        )}

        {error && <div role="alert" className="text-sm text-dusty-rose text-center max-w-md space-y-2"><p>{error}</p><a href="/chat" className="underline">Continue in text chat</a></div>}
      </div>

      {state === "idle" || state === "ended" ? (
        <div className="flex flex-col items-center gap-3">
          <button
            onClick={() => startCall()}
            className="rounded-full bg-charcoal px-7 py-3 text-sm font-medium text-warm-white shadow-sm transition-all hover:bg-charcoal/85"
          >
            Start voice conversation
          </button>

          <div className="mt-2 flex flex-col items-center gap-1.5">
            <span className="text-[11px] text-soft-gray">or test with a prompt:</span>
            <div className="flex flex-wrap justify-center gap-1.5 max-w-md">
              {SAMPLE_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  onClick={() => {
                    startCall(prompt);
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-charcoal/10 bg-warm-white px-3 py-1 text-xs text-charcoal transition-all hover:bg-cream hover:border-charcoal/20"
                >
                  <Sparkles size={11} className="text-deep-sage" />
                  "{prompt}"
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3">
          {state === "speaking" && !muted && (
            <button
              type="button"
              onClick={() => {
                serviceRef.current?.cancelSpeaking();
                resumeListening();
              }}
              className="rounded-full border border-charcoal/15 bg-warm-white px-4 py-2 text-sm text-charcoal"
            >
              Stop reply and speak
            </button>
          )}
          {state === "listening" && !muted && (
            <button
              type="button"
              onClick={() => serviceRef.current?.submitCurrentTurn()}
              className="rounded-full border border-charcoal/15 bg-warm-white px-4 py-2 text-sm text-charcoal"
            >
              Done speaking
            </button>
          )}
          <VoiceControls muted={muted} onToggleMute={toggleMute} onEnd={endCall} />
        </div>
      )}

      <p className="max-w-sm text-center text-[11px] text-soft-gray leading-relaxed">
        MindCare is not a substitute for professional care. The microphone stays on during a call
        unless muted. Voice turns go to Groq or Gemini for transcription, and replies go to Microsoft
        Edge’s speech service. Use Mute or End call to stop sending microphone audio.
      </p>
    </main>
  );
}
