export class SendError extends Error {
  constructor(
    message: string,
    /** False when retrying cannot help (bad number, template rejected, not configured). */
    readonly retryable: boolean,
  ) {
    super(message);
  }
}
