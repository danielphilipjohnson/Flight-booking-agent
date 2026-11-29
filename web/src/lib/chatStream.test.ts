import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendAssistantNote,
  appendAssistantPlaceholder,
  appendTokenToLastAssistant,
  appendToolChip,
  attachCardToLastAssistant,
  appendUserTurn,
  createSseParser,
  finalizeLastAssistant,
  formatMessageTime,
  fromStoredMessages,
  markLastUserDelivered,
  removeEmptyTrailingAssistant,
  streamChatTurn,
  type ChatMessage,
  type ChatStreamEvent,
  type SseFrame,
} from "./chatStream.ts";
import { parseSeatMapPayload, type SeatMapCard } from "./seatMap.ts";

function sampleSeatMapCard(): SeatMapCard {
  const parsed = parseSeatMapPayload({
    kind: "seat_map",
    flight_id: "f1",
    flight_no: "FF104",
    origin: "LHR",
    destination: "LIS",
    date: "2026-11-27",
    departs_at: "2026-11-27T09:40:00.000Z",
    airline: { code: "FF", name: "FlyFast" },
    cabin: null,
    currency: "EUR",
    letters: ["A", "B", "C", "D", "E", "F"],
    rows: [1, 2],
    seats: [
      { seat_no: "1A", class: "business", price: 296.44, fare_brand: "flex", status: "available", position: "window" },
      { seat_no: "2A", class: "economy", price: 70.25, fare_brand: "standard", status: "booked", position: "window" },
    ],
    computed: {
      available: 1,
      min_price: 296.44,
      cheapest_overall: { seat_no: "1A", price: 296.44, position: "window" },
      cheapest_window: { seat_no: "1A", price: 296.44, position: "window" },
      cheapest_aisle: null,
    },
  });
  assert.ok(parsed);
  return parsed;
}

test("SSE parser handles events split across chunk boundaries", () => {
  const frames: SseFrame[] = [];
  const parse = createSseParser((f) => frames.push(f));
  const wire =
    'event: token\ndata: {"text":"Hel"}\n\nevent: done\ndata: {"reply":"hi"}\n\n';
  parse(wire.slice(0, 10));
  parse(wire.slice(10, 25));
  parse(wire.slice(25));
  assert.equal(frames.length, 2);
  assert.equal(frames[0]!.event, "token");
  assert.equal(JSON.parse(frames[0]!.data).text, "Hel");
  assert.equal(frames[1]!.event, "done");
});

test("streamChatTurn emits the exact event sequence from a canned SSE stream", async () => {
  const sse =
    'event: typing\ndata: {}\n\n' +
    'event: token\ndata: {"text":"Hel"}\n\n' +
    'event: token\ndata: {"text":"lo"}\n\n' +
    'event: tool\ndata: {"name":"search_flights","status":"ok","summary":"3 results"}\n\n' +
    'event: done\ndata: {"reply":"Hello","toolTrace":[],"pendingConfirmation":null,"stats":{"latencyMs":5}}\n\n';
  const fetchImpl = (async () => new Response(sse, { status: 200 })) as typeof fetch;
  const events: ChatStreamEvent[] = [];
  await streamChatTurn({ sessionId: "s1", message: "hi", fetchImpl }, (e) => events.push(e));
  assert.deepEqual(
    events.map((e) => e.type),
    ["typing", "token", "token", "tool", "done"],
  );
  const done = events[4] as Extract<ChatStreamEvent, { type: "done" }>;
  assert.equal(done.reply, "Hello");
  assert.equal((done.stats as { latencyMs: number }).latencyMs, 5);
});

test("streamChatTurn emits a synthetic error when the stream ends without done (#17)", async () => {
  const sse = 'event: token\ndata: {"text":"partial"}\n\n';
  const fetchImpl = (async () => new Response(sse, { status: 200 })) as typeof fetch;
  const events: ChatStreamEvent[] = [];
  await streamChatTurn({ sessionId: "s1", message: "hi", fetchImpl }, (e) => events.push(e));
  const last = events[events.length - 1]!;
  assert.equal(last.type, "error");
  assert.match((last as { error: string }).error, /ended before/);
});

test("streamChatTurn surfaces server error events and does not double-report", async () => {
  const sse = 'event: error\ndata: {"error":"agent backend failed: boom"}\n\n';
  const fetchImpl = (async () => new Response(sse, { status: 200 })) as typeof fetch;
  const events: ChatStreamEvent[] = [];
  await streamChatTurn({ sessionId: "s1", message: "hi", fetchImpl }, (e) => events.push(e));
  assert.equal(events.length, 1);
  assert.equal(events[0]!.type, "error");
  assert.match((events[0] as { error: string }).error, /boom/);
});

test("streamChatTurn maps non-OK HTTP responses to an error event with the server message", async () => {
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ error: "unknown session — log in first" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  const events: ChatStreamEvent[] = [];
  await streamChatTurn({ sessionId: "nope", message: "hi", fetchImpl }, (e) => events.push(e));
  assert.equal(events.length, 1);
  assert.equal(events[0]!.type, "error");
  assert.match((events[0] as { error: string }).error, /unknown session/);
});

test("message updaters are named pure functions with explicit behavior", () => {
  let messages: ChatMessage[] = [];
  messages = appendUserTurn(messages, "hello");
  messages = appendAssistantPlaceholder(messages);
  assert.equal(messages.length, 2);
  assert.equal(messages[0]!.role, "user");
  assert.equal(messages[1]!.role, "assistant");
  assert.notEqual(messages[0]!.id, messages[1]!.id);
  assert.ok(messages[0]!.ts);
  assert.ok(messages[1]!.ts);
  assert.equal(messages[0]!.status, "sent");

  messages = appendTokenToLastAssistant(messages, "Hel");
  messages = appendTokenToLastAssistant(messages, "lo");
  assert.equal(messages[1]!.content, "Hello");

  messages = appendToolChip(messages, { name: "search_flights", status: "ok", summary: "3 results" });
  assert.equal(messages[1]!.toolTrace!.length, 1);

  messages = markLastUserDelivered(messages);
  assert.equal(messages[0]!.status, "delivered");
  assert.equal(messages[1]!.status, undefined);

  const assistantTs = messages[1]!.ts;
  messages = finalizeLastAssistant(messages, "final reply", []);
  assert.equal(messages[1]!.content, "final reply");
  assert.equal(messages[1]!.toolTrace!.length, 0);
  assert.equal(messages[1]!.ts, assistantTs);

  messages = appendAssistantNote(messages, "Declined — no changes were made.");
  assert.equal(messages[2]!.content, "Declined — no changes were made.");
});

test("fromStoredMessages maps Mongo history into UI messages, tool rows become chips", () => {
  const stored = [
    { role: "user", content: "flights to Lisbon?", ts: "2026-11-21T10:00:00Z" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1" }], ts: "2026-11-21T10:00:01Z" },
    {
      role: "tool",
      tool_call_id: "c1",
      name: "search_flights",
      content: '{"results":[{"flight_id":"x"}]}',
      ts: "2026-11-21T10:00:02Z",
    },
    { role: "assistant", content: "3 flights found.", ts: "2026-11-21T10:00:03Z" },
    { role: "tool", tool_call_id: "c2", name: "hold_seat", content: '{"error":"seat 12A is held"}', ts: "2026-11-21T10:00:04Z" },
  ];
  const messages = fromStoredMessages(stored);
  assert.equal(messages.length, 2);
  assert.equal(messages[0]!.role, "user");
  assert.equal(messages[0]!.ts, "2026-11-21T10:00:00Z");
  assert.equal(messages[0]!.status, "delivered");
  assert.equal(messages[1]!.content, "3 flights found.");
  assert.equal(messages[1]!.ts, "2026-11-21T10:00:03Z");
  assert.deepEqual(
    messages[1]!.toolTrace!.map((t) => [t.name, t.status]),
    [
      ["search_flights", "ok"],
      ["hold_seat", "error"],
    ],
  );
  assert.equal(fromStoredMessages([{ role: "system", content: "sys" }]).length, 0);
});

test("timestamps format for display without breaking on missing values", () => {
  assert.match(formatMessageTime("2026-11-21T10:00:00Z"), /\d{1,2}:\d{2}/);
  assert.equal(formatMessageTime(undefined), "");
  assert.equal(formatMessageTime("not-a-date"), "");
});

test("markLastUserDelivered only touches the newest outgoing message", () => {
  const messages: ChatMessage[] = [
    { id: "a", role: "user", content: "first", status: "delivered" },
    { id: "b", role: "assistant", content: "reply" },
    { id: "c", role: "user", content: "second", status: "sent" },
    { id: "d", role: "assistant", content: "" },
  ];
  const updated = markLastUserDelivered(messages);
  assert.equal(updated[0]!.status, "delivered");
  assert.equal(updated[2]!.status, "delivered");
  assert.equal(messages[2]!.status, "sent", "input is not mutated");
});

test("streamChatTurn forwards the tool event payload (seat-map card)", async () => {
  const card = sampleSeatMapCard();
  const sse =
    'event: tool\ndata: {"name":"get_seat_map","status":"ok","summary":"1 seats available","payload":' +
    JSON.stringify(card) +
    '}\n\n' +
    'event: done\ndata: {"reply":"map above","toolTrace":[],"pendingConfirmation":null}\n\n';
  const fetchImpl = (async () => new Response(sse, { status: 200 })) as typeof fetch;
  const events: ChatStreamEvent[] = [];
  await streamChatTurn({ sessionId: "s1", message: "seats?", fetchImpl }, (e) => events.push(e));
  const tool = events.find((e) => e.type === "tool") as Extract<ChatStreamEvent, { type: "tool" }>;
  assert.equal(tool.name, "get_seat_map");
  assert.equal(parseSeatMapPayload(tool.payload)?.flight_no, "FF104");
});

test("attachCardToLastAssistant sets the card on the trailing assistant only", () => {
  const card = sampleSeatMapCard();
  let messages: ChatMessage[] = [];
  messages = appendUserTurn(messages, "seats on FF104?");
  messages = appendAssistantPlaceholder(messages);
  const placeholder = messages[1]!;
  assert.equal(placeholder.card, undefined);
  messages = attachCardToLastAssistant(messages, card);
  assert.equal(messages[1]!.card?.flight_no, "FF104");
  assert.ok(messages[0]!.card === undefined);
  // a user message at the end -> no-op, card is not lost onto a user bubble
  const withUser = attachCardToLastAssistant(appendUserTurn(messages, "hi"), card);
  assert.equal(withUser[withUser.length - 1]!.card, undefined);
  assert.equal(withUser[1]!.card?.flight_no, "FF104", "earlier card preserved");
  assert.deepEqual(attachCardToLastAssistant([], card), []);
});

test("fromStoredMessages re-attaches a persisted seat-map card to its assistant turn", () => {
  const card = sampleSeatMapCard();
  const stored = [
    { role: "user", content: "seat map for FF104?", ts: "2026-11-27T09:00:00Z" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1" }], ts: "2026-11-27T09:00:01Z" },
    { role: "tool", tool_call_id: "c1", name: "get_seat_map", content: JSON.stringify(card), ts: "2026-11-27T09:00:02Z" },
    { role: "assistant", content: "Here is the map.", ts: "2026-11-27T09:00:03Z" },
  ];
  const messages = fromStoredMessages(stored);
  assert.equal(messages.length, 2);
  const withCard = messages.find((m) => m.card);
  assert.ok(withCard, "card re-attached from history");
  assert.equal(withCard!.card?.flight_no, "FF104");
  assert.equal(withCard!.toolTrace?.[0]?.name, "get_seat_map", "chip still recorded alongside the card");
  // non-card tool rows do not produce cards
  const plain = fromStoredMessages([
    { role: "assistant", content: "", tool_calls: [{ id: "c2" }], ts: "2026-11-27T09:00:01Z" },
    { role: "tool", tool_call_id: "c2", name: "search_flights", content: '{"results":[{"flight_id":"x"}]}', ts: "2026-11-27T09:00:02Z" },
    { role: "assistant", content: "3 flights.", ts: "2026-11-27T09:00:03Z" },
  ]);
  assert.equal(plain.every((m) => !m.card), true);
});

test("updaters are safe on edge cases", () => {
  assert.deepEqual(appendTokenToLastAssistant([], "x"), []);
  assert.deepEqual(appendToolChip([], { name: "t", status: "ok", summary: "" }), []);
  assert.deepEqual(finalizeLastAssistant([], "r", []), []);
  const emptyReply = finalizeLastAssistant(appendAssistantPlaceholder([]), "   ", []);
  assert.match(emptyReply[0]!.content, /empty response/);
  const withPlaceholder = appendAssistantPlaceholder([]);
  assert.equal(removeEmptyTrailingAssistant(withPlaceholder).length, 0);
  const withText = appendUserTurn([], "hi");
  assert.equal(removeEmptyTrailingAssistant(withText).length, 1);
});
