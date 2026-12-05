import assert from "node:assert/strict";
import { describe, it } from "node:test";

import plugin, {
  checkVerdict,
  describeScore,
  findAgentId,
  findJson,
  getAgentScore,
  parseAgentId,
  argsFor,
  createArlActions,
} from "../dist/index.js";

const H = "0x" + "1".repeat(64);
const fakeFetch = (body, status = 200, seen = []) => async (url, init) => {
  seen.push({ url, init });
  return new Response(JSON.stringify(body), { status });
};

describe("inputs", () => {
  it("reads agent ids", () => {
    assert.equal(parseAgentId(" 0042 "), "42");
    for (const bad of ["", "x1", "-3", "1.5"]) assert.throws(() => parseAgentId(bad));
    assert.equal(findAgentId("score of agent 1221687 please"), "1221687");
    assert.equal(findAgentId("hello"), undefined);
  });

  it("finds JSON in chat text", () => {
    assert.deepEqual(findJson('check {"a":1} now'), { a: 1 });
    assert.equal(findJson("no json"), undefined);
  });

  it("refuses bad verdict input before calling the API", async () => {
    const never = async () => assert.fail("API was called");
    await assert.rejects(checkVerdict({ signatures: [], requestId: "0x12", specHash: H, deliverable: H }, undefined, never), /requestId/);
    await assert.rejects(checkVerdict({ signatures: "x", requestId: H, specHash: H, deliverable: H }, undefined, never), /array/);
  });
});

describe("API calls", () => {
  it("reads a score and describes it", async () => {
    const seen = [];
    const s = await getAgentScore("7", "https://x.test/api/v1", fakeFetch({ agentId: "7", score_bps: 9500, completed: 19, rejected: 1, expired: 0, disputed: 0, clients: 3 }, 200, seen));
    assert.equal(seen[0].url, "https://x.test/api/v1/agents/7/score");
    assert.match(describeScore(s), /95\.00%.*19 approved/);
    assert.match(describeScore({ agentId: "8", score_bps: null, completed: 0, rejected: 0 }), /no verified outcome/);
  });

  it("posts a verdict check", async () => {
    const seen = [];
    const r = await checkVerdict({ signatures: [], requestId: H, specHash: H, deliverable: H }, "https://x.test/api/v1", fakeFetch({ outcome: "undecided", threshold: 2, approvals: [], rejections: [], ignored: [] }, 200, seen));
    assert.equal(r.outcome, "undecided");
    assert.equal(seen[0].init.method, "POST");
  });

  it("passes API errors on", async () => {
    await assert.rejects(getAgentScore("7", "https://x.test", fakeFetch({ error: "boom" }, 500)), /boom/);
  });
});

describe("plugin", () => {
  it("keeps the score and verdict actions first", async () => {
    assert.equal(plugin.name, "arl");
    assert.deepEqual(plugin.actions.map((a) => a.name).slice(0, 2), ["GET_ARL_AGENT_SCORE", "CHECK_ARL_VERDICT"]);
    const [score, verdict] = plugin.actions;
    const msg = (text) => ({ content: { text } });
    assert.equal(await score.validate({}, msg("verified score of agent 1221687?")), true);
    assert.equal(await score.validate({}, msg("hi there")), false);
    assert.equal(await verdict.validate({}, msg(`{"requestId":"${H}","signatures":[]}`)), true);
  });
});

describe("job, task and agent actions", () => {
  const runtime = (settings = {}) => ({ getSetting: (k) => settings[k] });
  const say = (text) => ({ content: { text } });
  const setup = () => {
    const asked = [];
    const sent = [];
    const wallet = {
      getAddress: () => "0x1111111111111111111111111111111111111111",
      getPublicClient: () => ({}),
      sendTransaction: async (tx) => (sent.push(tx), "0x" + "0".repeat(64)),
      waitForTransactionReceipt: async () => ({ status: "success", logs: [] }),
    };
    const fetch = async (url) => (asked.push(url), new Response(JSON.stringify({ registered: true })));
    const actions = createArlActions({ wallet: () => wallet, fetch });
    return { asked, sent, action: (n) => actions.find((a) => a.name === n) };
  };

  it("adds seven actions, each with a description, an example and its parameters", () => {
    assert.deepEqual(plugin.actions.map((a) => a.name).slice(2), [
      "ARL_CHECK_TASK",
      "ARL_LIST_POLICIES",
      "ARL_GET_JOB",
      "ARL_CHECK_EVIDENCE",
      "ARL_GET_AGENT",
      "ARL_LIST_VALIDATORS",
      "ARL_OPEN_TASK",
    ]);
    for (const a of plugin.actions.slice(2)) {
      assert.ok(a.description.length > 20 && a.similes.length > 0, a.name);
      assert.equal(a.examples[0][1].content.actions[0], a.name);
      for (const p of a.parameters) assert.ok(p.required && p.schema.type, p.name);
    }
  });

  it("reads arguments from parameters, JSON or a plain sentence", () => {
    assert.deepEqual(argsFor("arl_get_agent", "x", { parameters: { agentId: "7" } }), { agentId: "7" });
    assert.deepEqual(argsFor("arl_get_job", "status of USDC job 12 please"), { token: "USDC", jobId: "12" });
    assert.deepEqual(argsFor("arl_get_job", "job 5?"), { token: "ARL", jobId: "5" });
    assert.deepEqual(argsFor("arl_check_task", 'check {"schema":"arl-task/1"}'), { task: { schema: "arl-task/1" } });
  });

  it("looks an agent up and lists the policies without sending anything", async () => {
    const { action, asked, sent } = setup();
    const said = [];
    const agent = await action("ARL_GET_AGENT").handler(runtime(), say("record of agent 1221687?"), undefined, undefined, async (r) => said.push(r.text));
    assert.equal(agent.success, true);
    assert.deepEqual(asked, ["https://arlcoin.io/api/v1/agents/1221687"]);
    assert.equal(said.length, 1);
    const policies = await action("ARL_LIST_POLICIES").handler(runtime(), say("policies?"));
    assert.equal(policies.success, true, policies.text);
    assert.equal(sent.length, 0);
  });

  it("says what is missing", async () => {
    const { action, asked } = setup();
    const r = await action("ARL_GET_AGENT").handler(runtime(), say("which agent?"));
    assert.equal(r.success, false);
    assert.equal(r.text, "ARL_GET_AGENT needs agentId.");
    assert.equal(asked.length, 0);
  });

  it("offers ARL_OPEN_TASK only when the operator allows spending, and refuses a bad task unsent", async () => {
    const { action, sent } = setup();
    const open = action("ARL_OPEN_TASK");
    const parameters = {
      task: { schema: "nope" },
      taskUri: "https://example.com/task.json",
      provider: "0x2222222222222222222222222222222222222222",
      committee: ["0x3333333333333333333333333333333333333333"],
    };
    assert.equal(await open.validate(runtime(), say("open it")), false);
    assert.equal(await action("ARL_GET_JOB").validate(runtime(), say("job 5")), true);
    const off = await open.handler(runtime(), say("open it"), undefined, { parameters });
    assert.equal(off.success, false);
    assert.match(off.text, /ARL_ALLOW_SPEND/);
    const allowed = runtime({ ARL_ALLOW_SPEND: "true" });
    assert.equal(await open.validate(allowed, say("open it")), true);
    const bad = await open.handler(allowed, say("open it"), undefined, { parameters });
    assert.equal(bad.success, false);
    assert.equal(sent.length, 0);
  });
});