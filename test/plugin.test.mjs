import assert from "node:assert/strict";
import { describe, it } from "node:test";

import plugin, {
  checkVerdict,
  describeScore,
  findAgentId,
  findJson,
  getAgentScore,
  parseAgentId,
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
  it("exposes two read-only actions", async () => {
    assert.equal(plugin.name, "arl");
    assert.deepEqual(plugin.actions.map((a) => a.name), ["GET_ARL_AGENT_SCORE", "CHECK_ARL_VERDICT"]);
    const [score, verdict] = plugin.actions;
    const msg = (text) => ({ content: { text } });
    assert.equal(await score.validate({}, msg("verified score of agent 1221687?")), true);
    assert.equal(await score.validate({}, msg("hi there")), false);
    assert.equal(await verdict.validate({}, msg(`{"requestId":"${H}","signatures":[]}`)), true);
  });
});
