// Opt-in smoke test. Only synthetic greetings are sent. Never log keys, replies or error bodies.
import { MultiAIProvider } from "../src/lib/ai/multiProvider";
import { boundedCall, failureCategory } from "../src/lib/ai/boundedCall";

async function main() {
  const providers = new MultiAIProvider().getEvaluationProviders();
  if (!providers.length) throw new Error("No external chat providers configured");
  const results = await Promise.all(providers.map(async ({ id, provider }) => {
    try {
      const reply = await boundedCall(provider, [{ role: "user", content: "Hello!" }],
        "Reply with a short greeting in Nepali, in Devanagari script.", 7000);
      const passed = /[\u0900-\u097f]/.test(reply);
      console.log(id, passed ? "passed" : "unexpected language");
      return passed;
    } catch (error) {
      console.log(id, failureCategory(error));
      return false;
    }
  }));
  if (!results.every(Boolean)) process.exitCode = 1;
}
void main();
