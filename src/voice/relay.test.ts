import { describe, expect, it } from "vitest";
import { makeCall, matchIntent, speakable, SPOKEN_MAX_CHARS, spokenReply, transcriptText } from "./relay";

describe("spokenReply", () => {
  it("reads only the lead line and strips markdown", () => {
    expect(spokenReply("Voice: See [the plan](https://example.com) **now**.\n\nDetails")).toBe("See the plan now.");
    expect(spokenReply("  voice:   **Done**")).toBe("Done");
  });
  it("follows the configured prefix", () => {
    expect(spokenReply("Say: Hi\nrest", "Say")).toBe("Hi");
    expect(spokenReply("Voice: Hi\nrest", "Say")).toBe("Voice: Hi rest");
    expect(spokenReply("A (b)+c: d", "A (b)+c")).toBe("d");
  });
  it("without a lead line reads the first paragraph, cut at a word", () => {
    expect(spokenReply("First line\ncontinues.\n\nSecond paragraph.")).toBe("First line continues.");
    const long = spokenReply(`${"word ".repeat(100)}`);
    expect(long.length).toBeLessThanOrEqual(SPOKEN_MAX_CHARS);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("speakable", () => {
  it("drops fenced and inline code", () => {
    expect(speakable("Run this:\n```sh\nrm -rf build\n```\nthen `npm test` again.")).toBe("Run this: then again.");
    expect(speakable("Unclosed ```code to the end")).toBe("Unclosed");
  });
  it("drops links, absolute paths and opaque runs", () => {
    expect(speakable("See https://example.com/a?b=1 and www.example.org now.")).toBe("See and now.");
    expect(speakable("Edited /usr/local/bin/tool and ~/notes/a.md and ./src/a.ts.")).toBe("Edited and and");
    expect(speakable("Saved to C:\\Users\\me\\file.txt ok")).toBe("Saved to ok");
    expect(speakable("Commit 3f9a1c07d2b84e5f6a7b8c9d0e1f2a3b4c5d6e7f merged")).toBe("Commit merged");
    expect(speakable(`Token ${"Ab1+".repeat(10)} gone`)).toBe("Token gone");
  });
  it("keeps ordinary prose", () => {
    expect(speakable("Use and/or, v1.2 is ready at 10/12.")).toBe("Use and/or, v1.2 is ready at 10/12.");
  });
  it("caps the passage and is idempotent", () => {
    const once = speakable("word ".repeat(200));
    expect(once.length).toBeLessThanOrEqual(SPOKEN_MAX_CHARS);
    expect(once.endsWith("…")).toBe(true);
    expect(speakable(once)).toBe(once);
  });
  it("applies to the lead line and skips code-only paragraphs", () => {
    expect(spokenReply("Voice: Fixed in /tmp/a/b.ts, see https://x.dev/y")).toBe("Fixed in, see");
    expect(spokenReply("```\ncode\n\nmore\n```\n\nThe summary.")).toBe("The summary.");
  });
});

describe("matchIntent", () => {
  it("matches whole utterances only, ignoring case and punctuation", () => {
    expect(matchIntent("Transfer.")).toBe("transfer");
    expect(matchIntent("  NOT   now! ")).toBe("later");
    expect(matchIntent("Cancel the transfer")).toBe("cancel");
    expect(matchIntent("Remind me later")).toBeNull();
    expect(matchIntent("transfer the invoice to Anna")).toBeNull();
    expect(matchIntent("")).toBeNull();
  });
});

describe("makeCall", () => {
  it("collapses whitespace, ignores empty text and delivers each id once, in order", async () => {
    const seen: string[] = [];
    const call = makeCall(async (text) => void seen.push(text));
    expect(transcriptText(" a \n b ")).toBe("a b");
    await expect(call.deliverOnce("e", "   ")).resolves.toBe(false);
    const all = await Promise.all([
      call.deliverOnce("1", "one"),
      call.deliverOnce("2", "two"),
      call.deliverOnce("1", "one"),
    ]);
    expect(all).toEqual([true, true, true]);
    expect(seen).toEqual(["one", "two"]);
  });
  it("keeps the receipt after a failure, so a retry cannot run the instruction twice", async () => {
    let calls = 0;
    const call = makeCall(async () => {
      calls += 1;
      throw new Error("lost");
    });
    await expect(call.deliverOnce("1", "x")).rejects.toThrow("lost");
    await expect(call.deliverOnce("1", "x")).rejects.toThrow("lost");
    expect(calls).toBe(1);
  });
});
