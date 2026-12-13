import type { AIProvider, ChatMessage } from "./provider";

export interface GeminiProviderOptions {
  apiKey?: string;
  model?: string;
  name?: string;
}

// Server-side only. GEMINI_API_KEY must never be exposed to the browser.
export class GeminiProvider implements AIProvider {
  private apiKey: string;
  public readonly model: string;
  public readonly name: string;

  constructor(options?: GeminiProviderOptions) {
    const key = options?.apiKey || process.env.GEMINI_API_KEY;
    if (!key || key.includes("placeholder")) {
      throw new Error(`Gemini API key is not configured for ${options?.name || "Gemini"}`);
    }
    this.apiKey = key.trim();
    this.model = options?.model || process.env.GEMINI_MODEL || "gemini-3.6-flash";
    this.name = options?.name || "Gemini";
  }

  async generate(messages: ChatMessage[], systemPrompt: string, options?: { signal?: AbortSignal }): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;

    const contents = messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

    const res = await fetch(url, {
      signal: options?.signal,
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: {
          maxOutputTokens: 2048, temperature: 0.7,
          ...(this.model === "gemini-3.6-flash" ? { thinkingConfig: { thinkingLevel: "minimal" } } : {}),
        },
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} API error (${res.status}): ${text}`);
    }

    const data = (await res.json()) as any;
    const parts = data?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts) ? parts.filter(p => !p?.thought && typeof p?.text === "string")
      .map(p => p.text).join("").trim() : "";
    if (!text) throw new Error(`${this.name} returned an empty response`);
    return text.trim();
  }
}
