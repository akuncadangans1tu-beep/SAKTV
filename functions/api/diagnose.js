import { buildSupportReport, diagnoseChannel, sanitizeSupportInput } from '../../public/diagnostics.js';
import { aiCapabilities, summarizeDiagnosis } from '../../src/ai-assistant.js';
import {
  aiRateLimit,
  errorResponse,
  jsonResponse,
  readHealthReport,
  readJsonBody,
} from '../../src/pages-functions-shared.js';

export async function onRequestPost(context) {
  try {
    const body = await readJsonBody(context.request, 8 * 1024);
    const input = sanitizeSupportInput(body);
    if (!input.channel && !input.tvgId) {
      return jsonResponse({ error: 'Isi nama kanal atau tvg-id terlebih dahulu.' }, 400);
    }

    const healthReport = await readHealthReport(context);
    const diagnosis = diagnoseChannel(input, healthReport);
    const ai = aiCapabilities(context.env);
    let aiSummary = '';
    let aiStatus = input.consentToAI ? 'not-configured' : 'not-requested';

    if (input.consentToAI && ai.enabled) {
      if (!diagnosis.aiEligible) {
        aiStatus = 'insufficient-data';
      } else {
        const retryAfterSeconds = await aiRateLimit(context.request, context.env);
        if (retryAfterSeconds) {
          return jsonResponse({
            error: 'Batas permintaan AI tercapai.',
            retryAfterSeconds,
            diagnosis,
          }, 429, { 'Retry-After': String(retryAfterSeconds) });
        }
        try {
          aiSummary = await summarizeDiagnosis({
            profile: input,
            diagnosis,
            consentToAI: true,
            environment: context.env,
          });
          aiStatus = 'generated';
        } catch {
          aiStatus = 'failed';
        }
      }
    }

    return jsonResponse({
      diagnosis,
      supportReport: buildSupportReport(input, diagnosis),
      aiSummary,
      aiStatus,
    });
  } catch (error) {
    return errorResponse(error, 'Permintaan diagnosis gagal.');
  }
}
