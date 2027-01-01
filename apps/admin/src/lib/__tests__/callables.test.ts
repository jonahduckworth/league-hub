import { expect, it, vi } from "vitest";
import { callAdmin } from "../callables";

const { invoke, client, connection } = vi.hoisted(() => ({
  invoke: vi.fn().mockResolvedValue({ data: "complete" }),
  client: vi.fn(),
  connection: {}
}));
vi.mock("../firebase", () => ({ functions: connection }));
vi.mock("firebase/functions", () => ({ httpsCallable: client }));

it("allows a full paced refresh only for the JPHL schedule", async () => {
  client.mockReturnValue(invoke);
  const jphl = { orgId: "JMl7VkKm9tAADBaxxdiI" };
  await expect(callAdmin("adminSyncSchedule", jphl)).resolves.toBe("complete");
  expect(client).toHaveBeenLastCalledWith(connection, "adminSyncSchedule", { timeout: 550_000 });
  expect(invoke).toHaveBeenCalledExactlyOnceWith(jphl);

  await callAdmin("adminSyncSchedule", { orgId: "another-league" });
  expect(client).toHaveBeenLastCalledWith(connection, "adminSyncSchedule", undefined);
  await callAdmin("adminUpdateScheduleIntegration", jphl);
  expect(client).toHaveBeenLastCalledWith(connection, "adminUpdateScheduleIntegration", undefined);
});
