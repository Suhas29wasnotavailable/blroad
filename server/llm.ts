import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

// One structured-output call to Claude, shared by the single reviewer and the review board.
//
// - The reply is constrained to a Zod schema and parsed (`parsed_output`).
// - The shared system prompt (persona, rules, the full hotspot list) is a separate block marked for
//   prompt caching, and any role-specific instructions come after it. The shared block is the
//   same on every request, so once written it is read from cache at a tenth of the input price, and
//   the four panelists and the chair all reuse one cached prefix. (Caching applies once the prefix
//   is above the model's minimum cacheable length; `usage.cacheRead` shows whether it hit.)
// - Server-side refusal fallbacks are on: if the model declines, the API re-runs the request on a
//   fallback model inside the same call instead of returning nothing.

export const MODEL = process.env.BLROAD_MODEL || "claude-opus-5-5";

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

/** Lets tests stand in a fake client; never used in the app itself. */
export function setClientForTests(fake: unknown): void {
  client = fake as Anthropic;
}

export interface CallUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export async function structured<T extends z.ZodType>(
  schema: T,
  system: string | { shared: string; role: string },
  user: string,
  { effort = "medium" as "low" | "medium" | "high", maxTokens = 16000 } = {},
): Promise<{ value: z.infer<T>; usage: CallUsage }> {
  const response = await getClient().beta.messages.parse({
    model: MODEL,
    max_tokens: maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort, format: betaZodOutputFormat(schema) },
    system:
      typeof system === "string"
        ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }]
        : [
            { type: "text", text: system.shared, cache_control: { type: "ephemeral" } },
            { type: "text", text: system.role },
          ],
    messages: [{ role: "user", content: user }],
  });

  if (response.stop_reason === "refusal") {
    throw new Error("The model declined to evaluate this proposal. Try rephrasing it.");
  }
  if (response.stop_reason === "max_tokens" || !response.parsed_output) {
    throw new Error("The model's answer was incomplete. Please try again.");
  }
  const u = response.usage;
  return {
    value: response.parsed_output as z.infer<T>,
    usage: {
      input: u.input_tokens,
      output: u.output_tokens,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
    },
  };
}
