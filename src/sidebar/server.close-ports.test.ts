import { describe, expect, it } from "vitest";
import { loadPlugin } from "./test-server";

describe("closeThreadPorts RPC", () => {
  it("refuses a thread that is not settled and sends nothing to the host", async () => {
    const harness = await loadPlugin();
    const input = { threadId: "thr_1", ports: [{ port: 3000, pid: 4242 }] };

    await expect(harness.behavior.callRpc("closeThreadPorts", input)).rejects.toThrow("no longer settled");

    await harness.behavior.callRpc("park", { threadId: "thr_1" });
    await expect(harness.behavior.callRpc("closeThreadPorts", input)).rejects.toThrow("no longer settled");

    await harness.behavior.callRpc("settle", { threadId: "thr_1" });
    await harness.behavior.callRpc("unsettle", { threadId: "thr_1" });
    await expect(harness.behavior.callRpc("closeThreadPorts", input)).rejects.toThrow("no longer settled");

    expect(harness.inspection.experimental_hostRpcCalls).toEqual([]);
  });
});
