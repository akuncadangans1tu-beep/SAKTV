import { aiCapabilities } from '../../src/ai-assistant.js';
import { jsonResponse } from '../../src/pages-functions-shared.js';

export function onRequestGet({ env }) {
  const ai = aiCapabilities(env);
  return jsonResponse({ ai, diagnosis: true, metadataSuggestions: ai.enabled });
}
