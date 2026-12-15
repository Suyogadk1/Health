"use client";

import { aiVoiceService } from "./aiVoiceService";
import { TurnDetector, toWav } from "./callAudio";

interface Callbacks {
  onReady: () => void;
  onSpeechStart: () => void;
  onTranscribing: () => void;
  onTranscript: (text: string) => void;
  onSpeakingStart: () => void;
  onSpeakingEnd: () => void;
  onRecovering: (message: string) => void;
  onError: (message: string) => void;
}
const REPLY = "voice-client-call";

export class VoiceService {
  private context?: AudioContext;
  private stream?: MediaStream;
  private node?: AudioWorkletNode;
  private analyser?: AnalyserNode;
  private detector?: TurnDetector;
  private pending?: AbortController;
  private unsubscribe?: () => void;
  private epoch = 0;
  private muted = false;
  private audible = false;
  private language = "en-US";

  constructor(private callbacks: Callbacks) {}

  getAnalyser() { return this.analyser; }

  async open(language: string, sample: boolean) {
    this.close();
    this.language = language;
    this.muted = false;
    const epoch = this.epoch;
    aiVoiceService.prepareCallPlayback();
    // Sample prompts remain playable without recording or requesting mic permission.
    if (sample) return;
    if (typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined" ||
        !navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onError("Voice calls need a current browser and microphone access over HTTPS.");
      return;
    }
    try {
      const context = this.context = new AudioContext();
      const resumed = context.resume();
      const mic = navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      }).then(stream => {
        if (this.epoch !== epoch) stream.getTracks().forEach(track => track.stop());
        else this.stream = stream;
        return stream;
      });
      const [stream] = await Promise.all([mic, resumed, context.audioWorklet.addModule("/call-microphone.js")]);
      if (this.epoch !== epoch) return;
      const detector = this.detector = new TurnDetector(context.sampleRate, language === "ne-NP" ? 850 : 700);
      const node = this.node = new AudioWorkletNode(context, "mindcare-microphone");
      this.applyMute();
      stream.getTracks().forEach(track => track.addEventListener("ended", () => {
        if (this.epoch === epoch) this.callbacks.onError("The microphone disconnected. Start the call again to reconnect.");
      }));
      node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (this.epoch !== epoch || this.muted || this.pending) return;
        const { onset, turn } = detector.push(data, this.audible);
        if (onset) {
          this.cancelSpeaking();
          this.callbacks.onSpeechStart();
        }
        if (turn) void this.transcribe(turn, context.sampleRate);
      };
      const source = context.createMediaStreamSource(stream);
      const analyser = this.analyser = context.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      source.connect(node);
      node.connect(context.destination);
      this.callbacks.onReady();
    } catch (error) {
      if (this.epoch !== epoch) return;
      this.close();
      this.callbacks.onError(error instanceof Error && error.name === "NotAllowedError"
        ? "Microphone access was blocked. Allow it and try again."
        : "Could not start microphone audio. Check the microphone and try again.");
    }
  }

  private applyMute() {
    this.stream?.getTracks().forEach(track => { track.enabled = !this.muted; });
  }

  setMuted(value: boolean) {
    this.muted = value;
    this.applyMute();
    this.detector?.finish();
    if (value) {
      this.pending?.abort();
      this.pending = undefined;
    }
  }

  submitCurrentTurn() {
    if (this.pending || this.muted || !this.context) return;
    const turn = this.detector?.finish();
    if (turn) void this.transcribe(turn, this.context.sampleRate);
  }

  private async transcribe(turn: Float32Array[], rate: number) {
    const pending = this.pending = new AbortController();
    this.callbacks.onTranscribing();
    let text = "", error = "";
    try {
      const response = await fetch("/api/transcribe?language=" + encodeURIComponent(this.language), {
        method: "POST", headers: { "Content-Type": "audio/wav" },
        body: toWav(turn, rate), signal: pending.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Speech transcription failed.");
      text = typeof data.text === "string" ? data.text.trim() : "";
    } catch (err) {
      error = err instanceof Error ? err.message : "Speech transcription failed.";
    }
    if (this.pending !== pending || pending.signal.aborted) return;
    this.pending = undefined;
    if (text) this.callbacks.onTranscript(text);
    else this.callbacks.onRecovering(error || "I didn’t catch that. Try saying it again.");
  }

  speak(text: string) {
    this.cancelSpeaking();
    let started = false;
    this.unsubscribe = aiVoiceService.subscribe(event => {
      if (event.state === "speaking" && event.activeId === REPLY) {
        started = true;
        if (event.audible && !this.audible) {
          this.audible = true;
          this.callbacks.onSpeakingStart();
        }
      }
      if (event.state === "idle" && (started || event.error)) {
        this.unsubscribe?.();
        this.unsubscribe = undefined;
        this.audible = false;
        if (event.error) this.callbacks.onRecovering(event.error);
        else this.callbacks.onSpeakingEnd();
      }
    });
    void aiVoiceService.speak(text, REPLY, this.language);
  }

  cancelSpeaking() {
    this.audible = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (aiVoiceService.getActiveId() === REPLY) aiVoiceService.stop();
  }

  close() {
    this.epoch++;
    this.cancelSpeaking();
    this.pending?.abort();
    this.pending = undefined;
    this.detector = undefined;
    this.analyser?.disconnect();
    this.analyser = undefined;
    if (this.node) {
      this.node.port.onmessage = null;
      this.node.port.close();
      this.node.disconnect();
      this.node = undefined;
    }
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined;
    void this.context?.close().catch(() => {});
    this.context = undefined;
  }
}
