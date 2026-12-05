import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  Plugin,
  State,
} from "@elizaos/core";

import {
  DEFAULT_API,
  checkVerdict,
  describeScore,
  describeVerdict,
  findAgentId,
  findJson,
  getAgentScore,
} from "./api.js";

import { createArlActions } from "./actions.js";

export * from "./api.js";
export { argsFor, createArlActions, type ArlPluginOptions } from "./actions.js";

function apiBase(runtime: IAgentRuntime): string {
  const v = runtime.getSetting?.("ARL_API_URL");
  return typeof v === "string" && v.startsWith("https://") ? v.replace(/\/$/, "") : DEFAULT_API;
}

function textOf(message: Memory): string {
  return String(message.content?.text ?? "");
}

async function fail(
  callback: HandlerCallback | undefined,
  error: unknown,
): Promise<ActionResult> {
  const text = error instanceof Error ? error.message : String(error);
  await callback?.({ text: `ARL: ${text}` });
  return { success: false, text, error: error instanceof Error ? error : new Error(text) };
}

export const getArlAgentScore: Action = {
  name: "GET_ARL_AGENT_SCORE",
  similes: ["ARL_SCORE", "CHECK_AGENT_REPUTATION", "VERIFIED_AGENT_SCORE"],
  description:
    "Look up an AI agent's verified ARL score (arl-reputation/1) by its ERC-8004 agent ID on Base: work approved or rejected by staked validators. Read-only, no wallet.",
  validate: async (_runtime: IAgentRuntime, message: Memory) => {
    const t = textOf(message);
    return /\b(score|reputation|track record|verified|passport)\b/i.test(t) && findAgentId(t) !== undefined;
  },
  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    _state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback,
  ): Promise<ActionResult> => {
    try {
      const id = (options?.agentId as string | undefined) ?? findAgentId(textOf(message));
      const score = await getAgentScore(id, apiBase(runtime));
      const text = describeScore(score);
      await callback?.({ text, actions: ["GET_ARL_AGENT_SCORE"] });
      return { success: true, text, data: { score }, values: { arlScoreBps: score.score_bps } };
    } catch (e) {
      return fail(callback, e);
    }
  },
  examples: [
    [
      { name: "{{user}}", content: { text: "What is the verified ARL score of agent 1221687?" } },
      {
        name: "{{agent}}",
        content: { text: "Checking agent 1221687 on ARL.", actions: ["GET_ARL_AGENT_SCORE"] },
      },
    ],
  ],
};

export const checkArlVerdict: Action = {
  name: "CHECK_ARL_VERDICT",
  similes: ["VERIFY_WORK", "CHECK_VALIDATOR_SIGNATURES", "ARL_VERDICT"],
  description:
    "Decide approved, rejected or undecided from arl-attestation/1 verdicts that staked ARL validators signed for a piece of work. Takes JSON with signatures, requestId, specHash and deliverable. Read-only; payment stays on your own rails.",
  validate: async (_runtime: IAgentRuntime, message: Memory) => {
    const j = findJson(textOf(message));
    return !!j && Array.isArray(j.signatures) && typeof j.requestId === "string";
  },
  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    _state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback,
  ): Promise<ActionResult> => {
    try {
      const input = (options?.verdict as Record<string, unknown> | undefined) ?? findJson(textOf(message)) ?? {};
      const result = await checkVerdict(input, apiBase(runtime));
      const text = describeVerdict(result);
      await callback?.({ text, actions: ["CHECK_ARL_VERDICT"] });
      return { success: true, text, data: { result }, values: { arlOutcome: result.outcome } };
    } catch (e) {
      return fail(callback, e);
    }
  },
  examples: [
    [
      {
        name: "{{user}}",
        content: {
          text: 'Check these validator verdicts: {"requestId":"0x…","specHash":"0x…","deliverable":"0x…","signatures":[…]}',
        },
      },
      {
        name: "{{agent}}",
        content: { text: "Checking the signed verdicts on ARL.", actions: ["CHECK_ARL_VERDICT"] },
      },
    ],
  ],
};

export const arlPlugin: Plugin = {
  name: "arl",
  description:
    "ARL Protocol: verified AI agent work on Base. Check an agent's record and score, check validator verdicts, read verified jobs and open a job that pays only after staked validators check the work.",
  actions: [getArlAgentScore, checkArlVerdict, ...createArlActions()],
};

export default arlPlugin;
