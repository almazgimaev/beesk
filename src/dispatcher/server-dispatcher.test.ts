import { experimental_BbHttpError as BbHttpError } from "@get-bb/plugin-sdk";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "../../server";
import { createFakePluginHost, disposers } from "../sidebar/test-server";

afterEach(async () => {
  await Promise.all(disposers.splice(0).map((dispose) => dispose()));
});

async function load(getThread: (threadId: string) => Promise<ReturnType<typeof makeThreadResponse>>) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "beesk",
    sdk: { threads: { get: async ({ threadId }) => getThread(threadId) } },
  });
  await plugin(bb);
  disposers.push(() => harness.lifecycle.dispose());
  return harness;
}

const found = async (threadId: string) => makeThreadResponse({ id: threadId });

describe("dispatcher server", () => {
  it("starts with no dispatcher and accepts nullish input", async () => {
    const harness = await load(found);
    for (const input of [{}, null, undefined]) {
      await expect(harness.behavior.callRpc("getDispatcherGroups", input as never)).resolves.toMatchObject({
        thread: null,
        categories: {},
        labels: { work: "Work", personal: "Personal" },
      });
    }
  });

  it("reports a missing thread as a user error and any other lookup failure as itself", async () => {
    const missing = await load(async () => {
      throw new BbHttpError({ body: null, code: "thread_not_found", message: "no such thread", status: 404 });
    });
    await expect(missing.behavior.callRpc("setDispatcher", { threadId: "thr_x" })).rejects.toThrow(/does not exist/);

    const broken = await load(async () => {
      throw new BbHttpError({ body: null, code: null, message: "upstream exploded", status: 500 });
    });
    const failure = await broken.behavior.callRpc("setDispatcher", { threadId: "thr_x" }).then(
      () => new Error("resolved"),
      (error: unknown) => error as Error,
    );
    expect(String(failure.message)).toContain("upstream exploded");
    expect(String(failure.message)).not.toContain("does not exist");
  });

  it("rejects equal or empty group names, ignoring case", async () => {
    const harness = await load(found);
    await expect(
      harness.behavior.callRpc("updateDispatcherSettings", { labels: { work: "Home", personal: "home" } }),
    ).rejects.toThrow();
    await expect(
      harness.behavior.callRpc("updateDispatcherSettings", { labels: { work: "Home", personal: "  " } }),
    ).rejects.toThrow();
    await expect(
      harness.behavior.callRpc("updateDispatcherSettings", { labels: { work: " Clients ", personal: "Home" } }),
    ).resolves.toMatchObject({ labels: { work: "Clients", personal: "Home" } });
  });
});
