import assert from "node:assert/strict";
import { test } from "node:test";
import { anyPracticeProblemOf, PRACTICE_PROBLEM_TOOL, PRACTICE_CONCLUDE_TOOL, modelSolutionForConclude, problemInputForConclude, activeProblemOccurrenceOf, activeProblemOf, needsContinuation, pendingProblemDismissalOf, practiceProblemForCall, type LhMessage } from "../src/core/native-messages.ts";
import { pluginProblemById, pluginProblemForCall, type PluginProblemSnapshot } from "../src/core/plugin-problems.ts";
import { projectView } from "../src/core/view.ts";
import { sideChatLessonDocument } from "../src/core/side-chat.ts";
import { CONCLUDE_ACK_TEXT } from "../src/core/contracts/chat.ts";
import { assistantIndexById } from "../src/core/message-index.ts";

function counted(messages: LhMessage[]): { proxy: LhMessage[]; reads(): number } {
  let reads = 0;
  const proxy = new Proxy(messages, { get(target, key, receiver) { if (typeof key === "string" && /^\d+$/.test(key)) reads++; return Reflect.get(target, key, receiver); } });
  return { proxy, reads: () => reads };
}
function teachHistory(pairs: number): LhMessage[] {
  const out: LhMessage[] = [];
  for (let i = 0; i < pairs; i++) {
    out.push({ id: `a${i}`, role: "assistant", content: [{ type: "toolCall", id: `c${i}`, name: "web_search", arguments: {} }], timestamp: 2 * i } as unknown as LhMessage);
    out.push({ id: `r${i}`, role: "toolResult", toolCallId: `c${i}`, toolName: "web_search", content: [], isError: false, timestamp: 2 * i + 1 } as unknown as LhMessage);
  }
  return out;
}
function problem(): PluginProblemSnapshot {
  return { protocolVersion: 1, problemId: "problem", pluginId: "coding", typeId: "code", label: "Code", contractVersion: 1,
    input: { statement: "Write code.", mode: "composition", modelSolution: "solution", payload: { source: "starter" } },
    problemSchema: { type: "object", properties: { source: { type: "string" } }, required: ["source"] }, submissionSchema: { type: "string" }, requiresSubmissionRefinement: false, requiresProcessing: false };
}

test("problem scans read each message a bounded number of times", () => {
  const scans: [string, (h: LhMessage[]) => unknown, unknown, unknown?][] = [
    ["activeProblemOf", h => activeProblemOf(h), null],
    ["activeProblemOccurrenceOf", h => activeProblemOccurrenceOf(h), null],
    ["pendingProblemDismissalOf", h => pendingProblemDismissalOf(h), null],
    ["needsContinuation", h => needsContinuation(h), true, false],
    ["pluginProblemById", h => pluginProblemById(h, "missing"), null],
    ["projectView", h => projectView(h).length, 1, 0],
    ["sideChatLessonDocument", h => typeof sideChatLessonDocument(h), "string"],
    ["anyPracticeProblemOf", h => anyPracticeProblemOf(h), false],
  ];
  for (const [name, scan, expected, emptyExpected = expected] of scans) {
    const c = counted(teachHistory(1000));
    assert.equal(scan(c.proxy), expected, name);
    assert.ok(c.reads() <= 20 * 2000, `${name} read ${c.reads()} times`);
    assert.equal(scan([]), emptyExpected, `${name} on empty history`);
  }
});

test("indexed lookups match unindexed lookups, including duplicate assistant ids", () => {
  const h = [
    { id: "pose", role: "assistant", content: [{ type: "toolCall", id: "p1", name: "code_problem", arguments: {} }], timestamp: 1 },
    { id: "ack", role: "toolResult", toolCallId: "p1", toolName: "code_problem", content: [], isError: false, details: { pluginProblem: problem() }, timestamp: 2 },
    { id: "dup", role: "assistant", content: [{ type: "toolCall", id: "d1", name: "web_search", arguments: {} }], timestamp: 3 },
    { id: "dup", role: "assistant", content: [{ type: "toolCall", id: "d2", name: "code_problem", arguments: {} }, { type: "toolCall", id: "d3", name: "web_search", arguments: {} }], timestamp: 4 },
    { id: "dack", role: "toolResult", toolCallId: "d2", toolName: "code_problem", content: [], isError: false, details: { pluginProblem: problem() }, timestamp: 5 },
  ] as unknown as LhMessage[];
  const index = assistantIndexById(h);
  assert.equal(index.get("dup"), 2);
  let posed = 0;
  for (const message of h) if (message.role === "assistant") for (const [contentIndex, call] of message.content.entries()) {
    if (call.type !== "toolCall") continue;
    const occ: { messageId: string; contentIndex: number; toolCallId: string; toolName: string } = { messageId: message.id, contentIndex, toolCallId: call.id, toolName: call.name };
    assert.deepEqual(pluginProblemForCall(h, occ), pluginProblemForCall(h, occ, index));
    assert.deepEqual(practiceProblemForCall(h, occ), practiceProblemForCall(h, occ, index));
    if (pluginProblemForCall(h, occ)) posed++;
  }
  assert.ok(posed >= 1, "fixture must contain a valid pose");
});

test("anyPracticeProblemOf recognises a native practice pose", () => {
  const posed = [...teachHistory(3), { id: "pose", role: "assistant", content: [{ type: "toolCall", id: "pp", name: PRACTICE_PROBLEM_TOOL, arguments: { statement: "s" } }], timestamp: 99 } as unknown as LhMessage];
  assert.equal(anyPracticeProblemOf(posed), true);
  assert.equal(anyPracticeProblemOf(teachHistory(3)), false);
});

test("projectView joins the pose's solution and input onto the conclude part", () => {
  const args = { statement: "Show that...", mode: "recall", modelSolution: "sol" };
  const h = [
    { id: "pose", role: "assistant", content: [{ type: "toolCall", id: "p1", name: PRACTICE_PROBLEM_TOOL, arguments: args }], timestamp: 1 },
    { id: "pose-ack", role: "toolResult", toolCallId: "p1", toolName: PRACTICE_PROBLEM_TOOL, content: [{ type: "text", text: "Problem posed" }], details: null, isError: false, timestamp: 2 },
    { id: "end", role: "assistant", content: [{ type: "toolCall", id: "c1", name: PRACTICE_CONCLUDE_TOOL, arguments: { outcome: "solved" } }], timestamp: 3 },
    { id: "end-ack", role: "toolResult", toolCallId: "c1", toolName: PRACTICE_CONCLUDE_TOOL, content: [{ type: "text", text: CONCLUDE_ACK_TEXT }], details: null, isError: false, timestamp: 4 },
  ] as unknown as LhMessage[];
  const part = projectView(h).flatMap(m => m.parts as unknown as { toolCallId?: string; reveal?: unknown; problemInput?: unknown }[]).find(p => p.toolCallId === "c1");
  assert.ok(part, "conclude part is projected");
  assert.equal(part.reveal, "sol");
  assert.deepEqual(part.problemInput, args);
  assert.equal(part.reveal, modelSolutionForConclude(h, "c1"));
  assert.deepEqual(part.problemInput, problemInputForConclude(h, "c1"));
});
