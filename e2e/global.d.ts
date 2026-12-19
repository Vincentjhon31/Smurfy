// The bridge the preload exposes, as seen from page.evaluate() in tests.
interface Window {
  smurfy: {
    invoke(channel: string, input?: unknown): Promise<unknown>;
    on(event: string, callback: (payload: unknown) => void): () => void;
    platform: string;
  };
}
