export const CHAT_LANGUAGES = [
  { code: "en-US", name: "English" }, { code: "hi-IN", name: "Hindi / हिन्दी" },
  { code: "ta-IN", name: "Tamil / தமிழ்" }, { code: "te-IN", name: "Telugu / తెలుగు" },
  { code: "ne-NP", name: "Nepali / नेपाली" },
] as const;

export function offlineNotice(reason: unknown): string | null {
  switch (reason) {
    case "unconfigured": return "Offline mode. The server has no chat provider configured.";
    case "credentials": return "Offline mode. The AI providers rejected the server’s credentials.";
    case "rate_limit": return "Offline mode. An AI provider reached its request limit. Try again later.";
    case "timeout": return "Offline mode. An AI provider took too long to respond. Try again shortly.";
    case "unavailable": return "Offline mode. No AI provider returned a reply. Please try again later.";
    default: return null;
  }
}

export const VOICE_SAMPLES: Record<string, string> = {
  "en-US": "Hello, I'm here to listen. How are you today?",
  "hi-IN": "नमस्ते। मैं आपकी बात सुनने के लिए यहाँ हूँ। आज आप कैसे हैं?",
  "ta-IN": "வணக்கம். நான் உங்கள் பேச்சைக் கேட்க வந்திருக்கிறேன். இன்று எப்படி இருக்கிறீர்கள்?",
  "te-IN": "నమస్కారం. మీ మాట వినడానికి నేను ఇక్కడ ఉన్నాను. ఈ రోజు ఎలా ఉన్నారు?",
  "ne-NP": "नमस्कार। म तपाईंको कुरा सुन्न यहाँ छु। आज तपाईंलाई कस्तो छ?",
};
