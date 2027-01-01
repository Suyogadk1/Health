import type { AIProvider, ChatMessage, GenerationResult } from "./provider";
import { GeminiProvider } from "./geminiProvider";
import { GrokProvider } from "./grokProvider";
import { NemotronProvider } from "./nemotronProvider";
import { MindfulProvider } from "./mindfulProvider";
import { failureCategory, boundedCall, isNetlifyFunction } from "./boundedCall";

function configured(...values: (string | undefined)[]) {
  return values.map(v => v?.trim()).find(v => v && !v.includes("placeholder"));
}

function chatEndpoints() {
  const legacy = configured(process.env.GROK_API_KEY);
  const legacyModel = configured(process.env.GROK_MODEL);
  return [
    {
      id: "groq", name: "Groq Cloud",
      apiKey: [configured(process.env.GROQ_API_KEY), legacy].find(k => k?.startsWith("gsk_")),
      model: configured(process.env.GROQ_MODEL) ||
        (legacy?.startsWith("gsk_") && !legacyModel?.startsWith("grok-") && legacyModel) || "openai/gpt-oss-20b",
    },
    {
      id: "grok", name: "Grok (xAI)",
      apiKey: configured(process.env.XAI_API_KEY, legacy?.startsWith("gsk_") ? undefined : legacy),
      model: configured(process.env.XAI_MODEL) || (legacyModel?.startsWith("grok-") && legacyModel) || "grok-4.20-non-reasoning",
    },
  ];
}

export interface ProviderEntry {
  id: string;
  name: string;
  provider: AIProvider;
  model: string;
  isConfigured: boolean;
}

export type RoutingStrategy = "failover" | "round-robin" | "grok-first";

/**
 * Runs a pool of providers in order, failing over to the next on error or
 * empty response, then finally to `fallback`. Extracted as a standalone
 * function (rather than kept private inside MultiAIProvider) so the fault-
 * injection eval harness (eval/faultInjector.ts) can exercise the exact
 * same failover code path with mock providers, instead of re-implementing
 * failover logic separately and risking it drifting from production
 * behavior.
 */
export async function runProviderPool(
  pool: ProviderEntry[],
  messages: ChatMessage[],
  systemPrompt: string,
  fallback: AIProvider,
  fallbackModel = "offline-mindful-engine"
): Promise<GenerationResult> {
  const attempts: string[] = [];
  const failures: string[] = [];

  // All retries share one deadline. Leave time for the reviewer after generation.
  const limited = isNetlifyFunction();
  const deadline = performance.now() + 11000;
  for (const entry of pool) {
    const remaining = deadline - performance.now();
    if (limited && remaining < 250) break;
    attempts.push(entry.name);
    try {
      const reply = await boundedCall(entry.provider, messages, systemPrompt, limited ? Math.min(7000, remaining) : 45000);
      if (reply && reply.trim().length > 0) {
        return { reply, provider: entry.name, model: entry.model, attempts };
      }
      failures.push("empty");
    } catch (err) {
      failures.push(failureCategory(err));
      console.warn(
        `[runProviderPool] ${entry.name} failed (${failureCategory(err)}). Failing over to next provider...`
      );
    }
  }

  attempts.push("Mindful Local (Fallback)");
  const fallbackReply = await fallback.generate(messages, systemPrompt);
  return {
    reply: fallbackReply,
    provider: "Mindful Local",
    model: fallbackModel,
    offlineReason: !pool.length ? "unconfigured"
      : failures.includes("timeout") ? "timeout"
      : failures.includes("http_429") ? "rate_limit"
      : failures.every(f => f === "http_401" || f === "http_403") ? "credentials"
      : "unavailable",
    attempts,
  };
}

export class MultiAIProvider implements AIProvider {
  public readonly name = "Multi-AI Orchestrator (Gemini, Groq, xAI, NVIDIA)";
  private providers: ProviderEntry[] = [];
  private fallback: MindfulProvider;
  private roundRobinIndex = 0;

  constructor() {
    this.fallback = new MindfulProvider();
    this.initProviders();
  }

  private initProviders() {
    this.providers = [];

    // 1. Gemini API 1 (Primary)
    const geminiKey1 = configured(process.env.GEMINI_API_KEY_1, process.env.GEMINI_API_KEY);
    const geminiModel1 = process.env.GEMINI_MODEL_1 || process.env.GEMINI_MODEL || "gemini-3.6-flash";
    const isGemini1Valid = Boolean(geminiKey1 && !geminiKey1.includes("placeholder"));

    if (isGemini1Valid) {
      try {
        const p1 = new GeminiProvider({
          apiKey: geminiKey1,
          model: geminiModel1,
          name: "Gemini 1 (Primary)",
        });
        this.providers.push({
          id: "gemini-1",
          name: "Gemini 1 (Primary)",
          provider: p1,
          model: geminiModel1,
          isConfigured: true,
        });
      } catch (err) {
        console.warn("Failed to initialize Gemini 1:", err);
      }
    }

    // 2. Gemini API 2 (Secondary)
    const geminiKey2 = configured(process.env.GEMINI_API_KEY_2);
    const geminiModel2 = process.env.GEMINI_MODEL_2 || "gemini-3.6-flash";
    const isGemini2Valid = Boolean(geminiKey2 && !geminiKey2.includes("placeholder"));

    if (isGemini2Valid) {
      try {
        const p2 = new GeminiProvider({
          apiKey: geminiKey2,
          model: geminiModel2,
          name: "Gemini 2 (Secondary)",
        });
        this.providers.push({
          id: "gemini-2",
          name: "Gemini 2 (Secondary)",
          provider: p2,
          model: geminiModel2,
          isConfigured: true,
        });
      } catch (err) {
        console.warn("Failed to initialize Gemini 2:", err);
      }
    }

    // A valid key can have quota for a different model. Keep this attempt
    // inside the same deadline and before retries of the same primary model.
    const backupKey = geminiKey1 || geminiKey2;
    const backupModel = configured(process.env.GEMINI_BACKUP_MODEL) || "gemini-3.1-flash-lite";
    if (backupKey && backupModel !== "off" && !this.providers.some(p => p.model === backupModel)) {
      const name = "Gemini (alternate model)";
      const provider = new GeminiProvider({ apiKey: backupKey, model: backupModel, name });
      this.providers.splice(1, 0, { id: "gemini-backup", name, provider, model: backupModel, isConfigured: true });
    }

    for (const { id, apiKey, model, name } of chatEndpoints()) {
      if (!apiKey) continue;
      const provider = new GrokProvider({ apiKey, model, name });
      this.providers.push({ id, name, provider, model, isConfigured: true });
    }

    // 4. NVIDIA Nemotron API (NIM) - smaller/faster variant for responsive failover chat tier
    const nvidiaKey = process.env.NVIDIA_API_KEY;
    const nemotronModel = process.env.NEMOTRON_MODEL || "nvidia/nemotron-3-nano-30b-a3b";
    const isNvidiaValid = Boolean(nvidiaKey && !nvidiaKey.includes("placeholder"));

    if (isNvidiaValid) {
      try {
        const nemotron = new NemotronProvider({
          apiKey: nvidiaKey,
          model: nemotronModel,
          name: "NVIDIA Nemotron Nano (NIM)",
        });
        this.providers.push({
          id: "nemotron",
          name: "NVIDIA Nemotron Nano (NIM)",
          provider: nemotron,
          model: nemotronModel,
          isConfigured: true,
        });
      } catch (err) {
        console.warn("Failed to initialize NVIDIA Nemotron:", err);
      }
    }
  }

  private getStrategy(): RoutingStrategy {
    const raw = (process.env.AI_STRATEGY || "failover").toLowerCase();
    if (raw === "round-robin" || raw === "roundrobin") return "round-robin";
    if (raw === "grok-first" || raw === "grok") return "grok-first";
    return "failover";
  }

  /**
   * Returns the list of providers in the execution order dictated by strategy
   */
  private getExecutionPool(): ProviderEntry[] {
    // Re-check in case env variables were updated dynamically
    if (this.providers.length === 0) {
      this.initProviders();
    }

    if (this.providers.length === 0) return [];

    const strategy = this.getStrategy();

    if (strategy === "round-robin") {
      const pool = [...this.providers];
      const startIdx = this.roundRobinIndex % pool.length;
      this.roundRobinIndex = (this.roundRobinIndex + 1) % pool.length;
      // Rotate pool so current index is first, followed by the others as failover
      return [...pool.slice(startIdx), ...pool.slice(0, startIdx)];
    }

    if (strategy === "grok-first") {
      const grok = this.providers.find(p => p.id === "grok") ?? this.providers.find(p => p.id === "groq");
      const others = this.providers.filter((p) => p !== grok);
      return grok ? [grok, ...others] : others;
    }

    const pool = [...this.providers];
    if (isNetlifyFunction() && pool[0].model === "gemini-3.6-flash") {
      const lite = pool.findIndex(p => p.model === "gemini-3.1-flash-lite");
      if (lite > 0) pool.unshift(...pool.splice(lite, 1));
    }
    // With an 11s total budget, two 7s Gemini timeouts can starve every other vendor.
    if (isNetlifyFunction() && pool[0].id.startsWith("gemini-")) {
      const independent = pool.findIndex(p => !p.id.startsWith("gemini-"));
      if (independent > 1) pool.splice(1, 0, ...pool.splice(independent, 1));
    }
    return pool;
  }

  async generateWithDetails(
    messages: ChatMessage[],
    systemPrompt: string
  ): Promise<GenerationResult> {
    const pool = this.getExecutionPool();
    return runProviderPool(pool, messages, systemPrompt, this.fallback);
  }

  /** In-process evaluation access; never expose provider objects through HTTP. */
  getEvaluationProviders(): ProviderEntry[] { return [...this.getExecutionPool()]; }

  async generate(messages: ChatMessage[], systemPrompt: string): Promise<string> {
    const result = await this.generateWithDetails(messages, systemPrompt);
    return result.reply;
  }

  getStatus() {
    const geminiKey1 = configured(process.env.GEMINI_API_KEY_1, process.env.GEMINI_API_KEY);
    const geminiKey2 = configured(process.env.GEMINI_API_KEY_2);

    const mask = (k?: string) => {
      if (!k || k.includes("placeholder")) return "Not configured (placeholder)";
      if (k.length <= 8) return "••••••••";
      return `${k.slice(0, 4)}••••${k.slice(-4)}`;
    };

    return {
      strategy: this.getStrategy(),
      providers: [
        {
          id: "gemini-1",
          name: "Gemini 1 (Primary)",
          model: process.env.GEMINI_MODEL_1 || process.env.GEMINI_MODEL || "gemini-3.6-flash",
          configured: Boolean(geminiKey1 && !geminiKey1.includes("placeholder")),
          keyPreview: mask(geminiKey1),
        },
        {
          id: "gemini-2",
          name: "Gemini 2 (Secondary)",
          model: process.env.GEMINI_MODEL_2 || "gemini-3.6-flash",
          configured: Boolean(geminiKey2 && !geminiKey2.includes("placeholder")),
          keyPreview: mask(geminiKey2),
        },
        ...this.providers.filter(p => p.id === "gemini-backup").map(({ id, name, model }) => ({
          id, name, model, configured: true, keyPreview: mask(geminiKey1 || geminiKey2),
        })),
        ...chatEndpoints().map(({ id, name, model, apiKey }) => ({
          id, name, model, configured: Boolean(apiKey), keyPreview: mask(apiKey),
        })),
        {
          id: "nemotron",
          name: "NVIDIA Nemotron Nano (NIM)",
          model: process.env.NEMOTRON_MODEL || "nvidia/nemotron-3-nano-30b-a3b",
          configured: Boolean(process.env.NVIDIA_API_KEY && !process.env.NVIDIA_API_KEY.includes("placeholder")),
          keyPreview: mask(process.env.NVIDIA_API_KEY),
        },
        {
          id: "mindful-local",
          name: "Mindful Local Fallback",
          model: "contextual-mindfulness-rules",
          configured: true,
          keyPreview: "Built-in offline engine",
        },
      ],
      activeExternalCount: this.providers.length,
    };
  }
}

