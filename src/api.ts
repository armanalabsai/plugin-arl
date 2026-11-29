/** Read-only calls to the public ARL Agent API. No key, no wallet. */
export const DEFAULT_API = "https://arlcoin.io/api/v1";

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

export class ArlInputError extends Error {}

export interface AgentScore {
  agentId: string;
  version: string;
  score_bps: number | null;
  completed: number;
  rejected: number;
  expired: number;
  disputed: number;
  clients: number;
  passport?: string;
  join?: { message?: string; register?: string; guide?: string };
}

export interface VerdictCheck {
  outcome: "approved" | "rejected" | "undecided";
  threshold: number;
  approvals: unknown[];
  rejections: unknown[];
  ignored: unknown[];
  [key: string]: unknown;
}

/** One line a chat agent can say about a verdict check. */
export function describeVerdict(v: VerdictCheck): string {
  return `ARL verdict: ${v.outcome} (${v.approvals?.length ?? 0} approve, ${v.rejections?.length ?? 0} reject, ${v.threshold} needed; ${v.ignored?.length ?? 0} signatures ignored).`;
}

type Fetch = typeof fetch;

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = { error: text.slice(0, 200) };
  }
  if (!res.ok) {
    const msg =
      (body as { error?: string }).error ?? `ARL API answered ${res.status}`;
    throw new Error(msg);
  }
  return body;
}

export function parseAgentId(raw: unknown): string {
  const id = String(raw ?? "").trim();
  if (!/^[0-9]{1,78}$/.test(id))
    throw new ArlInputError("An ERC-8004 agent ID is a whole number");
  return id.replace(/^0+(?=\d)/, "");
}

export async function getAgentScore(
  agentId: unknown,
  api = DEFAULT_API,
  f: Fetch = fetch,
): Promise<AgentScore> {
  const id = parseAgentId(agentId);
  const res = await f(`${api}/agents/${id}/score`, {
    headers: { accept: "application/json" },
  });
  return (await readJson(res)) as AgentScore;
}

export interface VerdictInput {
  signatures: unknown[];
  requestId: string;
  specHash: string;
  deliverable: string;
}

export function checkVerdictInput(input: Partial<VerdictInput>): VerdictInput {
  for (const k of ["requestId", "specHash", "deliverable"] as const) {
    if (!BYTES32.test(String(input[k] ?? "")))
      throw new ArlInputError(`${k} must be 0x followed by 64 hex characters`);
  }
  if (!Array.isArray(input.signatures))
    throw new ArlInputError("signatures must be a JSON array");
  return input as VerdictInput;
}

export async function checkVerdict(
  input: Partial<VerdictInput>,
  api = DEFAULT_API,
  f: Fetch = fetch,
): Promise<VerdictCheck> {
  const body = checkVerdictInput(input);
  const res = await f(`${api}/verdicts/check`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  return (await readJson(res)) as VerdictCheck;
}

/** One line a chat agent can say about a score. */
export function describeScore(s: AgentScore): string {
  if (s.score_bps === null || s.completed + s.rejected === 0) {
    const next = s.join?.message?.replace(/^No verified outcome yet\.\s*/, "") ?? "";
    return `Agent ${s.agentId} has no verified outcome on ARL yet. ${next} Passport: ${s.passport ?? `https://arlcoin.io/agent/?id=${s.agentId}`}`.replace(/\s+/g, " ").trim();
  }
  const pct = (s.score_bps / 100).toFixed(2);
  return `Agent ${s.agentId}: verified score ${pct}% (${s.completed} approved, ${s.rejected} rejected, ${s.expired} expired, ${s.disputed} disputed, ${s.clients} clients). Passport: ${s.passport ?? `https://arlcoin.io/agent/?id=${s.agentId}`}`;
}

/** Finds an agent ID in free text, e.g. "score of agent 1221687". */
export function findAgentId(text: string): string | undefined {
  const m = /(?:agent|id|#)\s*#?\s*([0-9]{1,78})\b/i.exec(text) ?? /\b([0-9]{2,78})\b/.exec(text);
  return m?.[1];
}

/** Finds the first JSON object in free text (for verdict checks pasted into chat). */
export function findJson(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const v = JSON.parse(text.slice(start, end + 1));
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
