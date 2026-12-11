import { ApiError as GeminiError, GoogleGenAI, ThinkingLevel } from '@google/genai';
import { ApiError } from '../../utils/api-error.js';

/**
 * The one place that talks to the AI model (Google Gemini, via @google/genai). Everything else asks
 * for JSON matching a schema through `generateJson`, so the provider can be swapped here alone.
 * Tests replace it with a fake (`configureAi`).
 */
export type ChatTurn = { role: 'user' | 'model'; text: string };
export type JsonRequest = {
  /** Instructions and the trip's details. */
  system: string;
  /** The conversation so far; the last turn is the user's. */
  turns: ChatTurn[];
  /** JSON Schema the answer must follow. */
  schema: Record<string, unknown>;
};
export type AiProvider = (request: JsonRequest) => Promise<unknown>;

let provider: AiProvider | null = null;
/** How long one AI answer may take (the app waits 90 seconds). */
const TIMEOUT_MS = 40_000;

/** Sets the provider (null turns AI off). */
export function configureAi(next: AiProvider | null) {
  provider = next;
}

/** Google Gemini with structured JSON output. */
export function geminiProvider(apiKey: string, model: string): AiProvider {
  const ai = new GoogleGenAI({ apiKey });
  return async ({ system, turns, schema }) => {
    const ask = () => ai.models.generateContent({
      model,
      contents: turns.map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] })),
      config: {
        systemInstruction: system,
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
        // Little thinking keeps answers to seconds instead of minutes; travel ideas don't need more.
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        httpOptions: { timeout: TIMEOUT_MS },
      },
    });
    let response;
    try {
      try {
        response = await ask();
      } catch (error) {
        // "High demand" on the free tier is usually over in a moment: try once more.
        if (!(error instanceof GeminiError) || (error.status !== 503 && error.status !== 500)) throw error;
        response = await ask();
      }
    } catch (error) {
      if (error instanceof GeminiError) {
        if (error.status === 429) throw new ApiError(429, 'The AI has reached its free limit for now. Please try again in a minute.');
        if (error.status === 503) throw new ApiError(503, 'The AI is very busy right now. Please try again in a minute.');
        if (error.status === 400 || error.status === 401 || error.status === 403) throw new ApiError(503, 'The AI is not set up correctly on this server.');
      }
      throw new ApiError(502, 'The AI is not reachable right now. Please try again later.');
    }
    const text = response.text;
    if (!text) throw new ApiError(502, 'The AI did not answer. Please try again.');
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiError(502, 'The AI gave an answer we could not read. Please try again.');
    }
  };
}

/** Asks the AI for JSON; 503 when AI is not set up on this server. */
export async function generateJson(request: JsonRequest) {
  if (!provider) throw new ApiError(503, 'AI features are not set up on this server (GEMINI_API_KEY).');
  return provider(request);
}
