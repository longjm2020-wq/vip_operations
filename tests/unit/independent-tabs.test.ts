import { test } from "vitest";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";

test("MV3 binds tasks to the caller document, spends each observation once, stops on activation", async () => {
  let active = false,
    sent = 0;
  const state: Record<string, unknown> = {};
  const event = { addListener: () => {} };
  const chrome = {
    runtime: { onMessage: event, onInstalled: event },
    storage: {
      session: {
        get: async () => ({ ...state }),
        set: async (value: Record<string, unknown>) =>
          Object.assign(state, value),
        remove: async (id: string) => {
          delete state[id];
        },
      },
    },
    tabs: {
      onRemoved: event,
      onUpdated: event,
      onActivated: event,
      create: async (args: { active: boolean }) => {
        assert.equal(args.active, false);
        return { id: 87 };
      },
      get: async () => ({
        active,
        status: "complete",
        url: "https://example.org/",
      }),
      sendMessage: async (
        id: number,
        data: { packet: { op: string; requireHidden: boolean } },
      ) => {
        assert.equal(id, 87);
        assert.ok(data.packet.requireHidden);
        if (data.packet.op === "act") sent++;
        return { ok: true, revision: "123" };
      },
    },
  };
  const apply = runInNewContext(
    readFileSync("apps/browser-extension/background.js", "utf8") +
      "\ndedicatedTab",
    { chrome, URL },
  );
  const sender = {
    tab: { id: 10, windowId: 4 },
    origin: "https://vip-web-production.up.railway.app",
    documentId: "doc",
  };
  const request = {
    run: "f5afaaad-4087-44ce-bc5e-cd9475d94e32",
    url: "https://example.org/",
    revision: "123",
  };
  await apply(sender, "open", request);
  await assert.rejects(
    apply({ ...sender, documentId: "replaced" }, "inspect", request),
  );
  await assert.rejects(apply(sender, "act", request));
  await apply(sender, "inspect", request);
  await apply(sender, "act", request);
  await assert.rejects(apply(sender, "act", request));
  await apply(sender, "inspect", request);
  active = true;
  await assert.rejects(apply(sender, "act", request));
  assert.equal(sent, 1);
  assert.equal(Object.keys(state).length, 0);
});
