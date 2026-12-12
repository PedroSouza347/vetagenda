import { describe, expect, it } from "vitest";
import { drainQueue, type InboundQueue, type QueuedMessage, readBatch } from "./queue";

/** In-memory queue with the same rule as claim_whatsapp_messages. */
function memoryQueue() {
  const waiting: QueuedMessage[] = [];
  let busy = false;
  const queue: InboundQueue = {
    async claim() {
      if (busy) return [];
      busy = waiting.length > 0;
      return waiting.splice(0);
    },
    async complete() {
      busy = false;
    },
  };
  return { queue, add: (id: string, text: string | null = id) => waiting.push({ id, text }) };
}

describe("drainQueue", () => {
  it("answers messages that arrive during a turn together, after it, without overlapping", async () => {
    const { queue, add } = memoryQueue();
    const turns: string[][] = [];
    let running = 0;
    const handle = async (batch: QueuedMessage[]) => {
      expect(++running).toBe(1);
      turns.push(batch.map((m) => m.id));
      if (turns.length === 1) {
        add("b");
        await drainQueue(queue, handle); // the webhook call of "b" finds the sender busy and leaves
        add("c");
      }
      running--;
    };
    add("a");
    await drainQueue(queue, handle);
    expect(turns).toEqual([["a"], ["b", "c"]]);
  });

  it("releases the sender when a message fails", async () => {
    const { queue, add } = memoryQueue();
    add("a");
    await expect(drainQueue(queue, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    add("b");
    const seen: string[] = [];
    await drainQueue(queue, async (batch) => void seen.push(...batch.map((m) => m.id)));
    expect(seen).toEqual(["b"]);
  });
});

describe("readBatch", () => {
  const batch = (...texts: (string | null)[]) => readBatch(texts.map((text, i) => ({ id: String(i), text })));

  it("joins the texts, sets opt-out apart and notices media", () => {
    expect(batch("oi", null, "quero marcar")).toEqual({ optOut: false, text: "oi\nquero marcar", onlyMedia: false });
    expect(batch("sair")).toEqual({ optOut: true, text: "", onlyMedia: false });
    expect(batch("Sair", "tem vaga amanhã?")).toEqual({ optOut: true, text: "tem vaga amanhã?", onlyMedia: false });
    expect(batch(null, " ")).toEqual({ optOut: false, text: "", onlyMedia: true });
  });
});
