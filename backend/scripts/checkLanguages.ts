import assert from "node:assert/strict";
import { MultiAIProvider, runProviderPool } from "../src/lib/ai/multiProvider";
import { CHAT_LANGUAGES, VOICE_SAMPLES } from "../../frontend/src/lib/voice/languages";
import { aiVoiceService } from "../../frontend/src/lib/voice/aiVoiceService";

async function main() {
  // Keep this transport test offline even on machines with real credentials.
  for (const k of Object.keys(process.env)) {
    if (/^(GEMINI|GROK|GROQ|XAI|NVIDIA|NEO4J|SUPABASE|EVAL|NETLIFY|AWS_LAMBDA)/.test(k)) delete process.env[k];
  }
  process.env.NODE_ENV = "test";
  process.env.GROQ_API_KEY = "gsk_test";
  const groq = new MultiAIProvider();
  assert.deepEqual(groq.getEvaluationProviders().map(p => p.id), ["groq"]);
  process.env.GEMINI_API_KEY = "test";
  process.env.XAI_API_KEY = "xai-test";
  process.env.NVIDIA_API_KEY = "test";
  const pool = new MultiAIProvider().getEvaluationProviders();
  assert.deepEqual(pool.map(p => p.id), ["gemini-1","gemini-backup","groq","grok","nemotron"]);
  const local = { name: "local", generate: async () => "offline" };
  const empty = await runProviderPool([], [], "", local);
  assert.equal(empty.offlineReason, "unconfigured");
  for (const [failure, reason] of [["provider_timeout","timeout"], ["(429)","rate_limit"], ["(401)","credentials"]]) {
    const provider = { name: "test", generate: async (): Promise<string> => { throw new Error(failure); } };
    const result = await runProviderPool([{ ...pool[0], provider }], [], "", local);
    assert.equal(result.offlineReason, reason);
  }
  delete process.env.NVIDIA_API_KEY;
  process.env.NETLIFY = "true";
  assert.deepEqual(new MultiAIProvider().getEvaluationProviders().map(p => p.id),
    ["gemini-backup", "groq", "gemini-1", "grok"]);
  const { handler } = await import("../netlify/functions/mindcare");
  assert.deepEqual(CHAT_LANGUAGES.map(l => l.code), Object.keys(VOICE_SAMPLES));
  aiVoiceService.saveSettings({language:"unsupported", voiceURI:"stale"});
  assert.equal(aiVoiceService.getSettings().language, CHAT_LANGUAGES[0].code);
  assert.equal(aiVoiceService.getSettings().voiceURI, undefined);
  const realFetch = global.fetch;
  let code = "en-US", mode = "gemini", narrated = "";
  const names = ["English", "Hindi", "Tamil", "Telugu", "Nepali"];
  let expected = "";
  Object.assign(globalThis, {window:{}, Audio: class { play() {} pause() {} }});
  global.fetch = async (url, init) => {
    const path = String(url);
    const body = JSON.parse(String(init?.body));
    if (path.endsWith("/api/speak")) {
      assert.equal(body.language, code);
      narrated = body.text;
      return new Response("mock", {headers:{"Content-Type":"audio/mpeg"}});
    }
    if (mode === "offline") return new Response("",{status:503});
    if (path.includes("generativelanguage.googleapis.com")) {
      assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "test");
      assert(!path.includes("key="));
      if (mode === "groq" || (mode === "backup" && !path.includes("gemini-3.1-flash-lite"))) return new Response("", {status:429});
      const audio = body.contents[0].parts[0].inlineData;
      const prompt = body.system_instruction.parts[0].text;
      assert(prompt.includes(expected));
      const value = audio ? JSON.stringify({text:VOICE_SAMPLES[code]}) : VOICE_SAMPLES[code];
      return Response.json({candidates:[{content:{parts:[{thought:true,text:"hidden"},{text:value.slice(0,2)},{text:value.slice(2)}]}}]});
    }
    const host = new URL(path).hostname;
    assert(["api.groq.com","api.x.ai","integrate.api.nvidia.com"].includes(host));
    if (host === "api.groq.com") assert.equal(body.model,"openai/gpt-oss-20b");
    return Response.json({choices:[{message:{content:host}}]});
  };
  async function post(path:string, body: object, audio=false) {
    const [route, query] = path.split("?");
    const r = await handler({
      httpMethod: "POST", path: "/.netlify/functions/mindcare/api/" + route,
      queryStringParameters: Object.fromEntries(new URLSearchParams(query)),
      headers: {"content-type":audio?"audio/wav":"application/json"},
      isBase64Encoded: audio, body: audio ? Buffer.alloc(200).toString("base64") : JSON.stringify(body),
    }, {});
    assert.equal(r.statusCode, 200, r.body);
    return JSON.parse(r.body);
  }
  try {
    for (const [index,language] of Object.keys(VOICE_SAMPLES).entries()) {
      code = language;
      expected = names[index];
      const {text} = await post("transcribe?language="+language,{},true);
      assert.equal(text, VOICE_SAMPLES[code]);
      aiVoiceService.saveSettings({language});
      for (const voiceCall of [false,true]) {
        const data = await post("chat",{language,voiceCall,message:text,conversationId:crypto.randomUUID()});
        assert.equal(data.model,"gemini-3.1-flash-lite");
        assert.equal(data.reply,text);
        narrated = "";
        await aiVoiceService.speak(data.reply,voiceCall?"voice-client-call":"chat");
        assert.equal(narrated,text);
        aiVoiceService.stop();
      }
      console.log(language, "mock transcription, chat, call and narration passed");
    }
    for (const entry of pool.slice(2)) {
      const reply = await entry.provider.generate([{role:"user",content:"hello"}],"");
      assert.equal(reply,({groq:"api.groq.com",grok:"api.x.ai",nemotron:"integrate.api.nvidia.com"} as Record<string,string>)[entry.id]);
    }
    const turn = {language:code,message:"नमस्कार",conversationId:crypto.randomUUID()};
    mode="backup";
    assert.equal((await post("chat",turn)).model,"gemini-3.1-flash-lite");
    mode="groq";
    assert.equal((await post("chat",turn)).provider,"Groq Cloud");
    mode="offline";
    const fallback = await post("chat",turn);
    assert.equal(fallback.provider,"Mindful Local");
    assert.equal(fallback.offlineReason,"unavailable");
    assert.match(fallback.reply,/अहिले/);
  } finally {
    global.fetch = realFetch;
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
