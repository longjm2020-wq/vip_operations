import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  batchRequest,
  parseWorkCommand,
  watchComplete,
  workCommands,
} from "../../packages/contracts/src/workspace-cli.js";
import { submitWorkspaceBatch } from "../../apps/api/src/modules/workspace/desktop-local-script.js";
const one = vi.hoisted(() => vi.fn());
vi.mock("../../packages/database/src/index.js", async (original) => ({
  ...(await original<typeof import("../../packages/database/src/index.js")>()),
  one,
}));
const requestId = randomUUID(),
  deviceId = randomUUID();
const input = { command: "files inventory", requestId, deviceId };
const ctx = {
  actor: { id: "123", permissions: ["product.read", "product.update"] },
} as unknown as Parameters<typeof submitWorkspaceBatch>[0];
test("registered reads and local actions", () => {
  expect(workCommands).toHaveLength(12);
  for (const [key, , kind, hint] of workCommands) {
    const cmd = parseWorkCommand("xuti " + key + (hint ? " " + requestId : ""));
    expect(Boolean(cmd.path)).toBe(kind !== "本机");
    if (kind === "本机")
      expect(
        batchRequest.safeParse({ ...input, command: key, prefix: cmd.arg })
          .success,
      ).toBe(true);
  }
  expect(parseWorkCommand('knowledge search "a b&c"').path).toBe(
    "knowledge?q=a%20b%26c",
  );
  for (const line of [
    "shell run",
    "task show ../x",
    "goal deliveries",
    "task list | more",
    "employee list\ntask list",
  ])
    expect(() => parseWorkCommand(line)).toThrow();
  expect(watchComplete("RUNNING")).toBe(false);
  for (const status of ["NEEDS_USER", "FAILED", "DONE", "CANCELED"])
    expect(watchComplete(status)).toBe(true);
});
test("reject raw paths and unsafe prefixes", () => {
  for (const extra of [
    { inputDir: "D:\\输入" },
    { prefix: "../" },
    { command: "files rename-copy" },
    { command: "shell run" },
  ])
    expect(batchRequest.safeParse({ ...input, ...extra }).success).toBe(false);
});
test("require permission, recent selection and single use", async () => {
  const pick = (age: number) => ({
    folder_pick_state: {
      requestId,
      status: "DONE",
      path: "D:\\测试工作目录",
      updatedAt: new Date(Date.now() - age).toISOString(),
    },
  });
  await expect(
    submitWorkspaceBatch(
      { ...ctx, actor: { ...ctx.actor, permissions: [] } },
      input,
    ),
  ).rejects.toMatchObject({ response: { error: { code: "FORBIDDEN" } } });
  expect(one).not.toHaveBeenCalled();
  one.mockResolvedValueOnce(pick(301000));
  await expect(submitWorkspaceBatch(ctx, input)).rejects.toMatchObject({
    response: { error: { code: "PICK_REQUIRED" } },
  });
  one
    .mockResolvedValueOnce(pick(0))
    .mockResolvedValueOnce({ id: deviceId })
    .mockResolvedValueOnce(null);
  await expect(submitWorkspaceBatch(ctx, input)).rejects.toMatchObject({
    response: { error: { code: "DUPLICATE_JOB" } },
  });
  const insert = one.mock.calls.at(-1)!;
  expect(insert[1]).toContain("ON CONFLICT (id) DO NOTHING");
  expect(insert.slice(2, 5)).toEqual([requestId, "123", deviceId]);
  expect(JSON.parse(insert[10])).toMatchObject({
    inputDir: "D:\\测试工作目录",
    operation: "folder_inventory",
    recursive: false,
  });
});
