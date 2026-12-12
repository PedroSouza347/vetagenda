import { isOptOutKeyword } from "./webhook";

export interface QueuedMessage {
  id: string;
  /** Null for media. */
  text: string | null;
}

/** Waiting messages of one sender. See claim_whatsapp_messages. */
export interface InboundQueue {
  /** Every waiting message in arrival order; empty while another worker has the sender. */
  claim(): Promise<QueuedMessage[]>;
  complete(ids: string[]): Promise<void>;
}

/**
 * Answers a sender until nothing is waiting. Messages that arrive meanwhile are left
 * by their own webhook call and handled here, together, in the next round.
 */
export async function drainQueue(queue: InboundQueue, handle: (batch: QueuedMessage[]) => Promise<void>): Promise<void> {
  for (let batch = await queue.claim(); batch.length > 0; batch = await queue.claim()) {
    try {
      await handle(batch);
    } finally {
      // Also after an error: a message that always fails must not block the sender.
      await queue.complete(batch.map((m) => m.id));
    }
  }
}

/** What a batch asks for: opt-out keywords are handled apart, the remaining texts make one turn. */
export function readBatch(batch: QueuedMessage[]): { optOut: boolean; text: string; onlyMedia: boolean } {
  const texts = batch.flatMap((m) => (m.text?.trim() ? [m.text.trim()] : []));
  return {
    optOut: texts.some(isOptOutKeyword),
    text: texts.filter((t) => !isOptOutKeyword(t)).join("\n"),
    onlyMedia: texts.length === 0,
  };
}
