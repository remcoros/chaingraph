import { expect, it, vi } from 'vitest';
import { CoreClient } from './core';
import { loadNetworkConfig } from './config';

const { open } = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  open,
}));

it('closes the cookie file and reports cancellation when an in-flight read is aborted', async () => {
  let markReading!: () => void;
  let finishRead!: (value: { bytesRead: number }) => void;
  const reading = new Promise<void>((resolve) => {
    markReading = resolve;
  });
  const readResult = new Promise<{ bytesRead: number }>((resolve) => {
    finishRead = resolve;
  });
  const close = vi.fn(async () => {});
  open.mockResolvedValue({
    stat: async () => ({ isFile: () => true }),
    read: () => {
      markReading();
      return readResult;
    },
    close,
  });
  const client = new CoreClient(
    loadNetworkConfig('testnet4', {
      BITCOIN_RPC_URL: 'http://127.0.0.1:48332',
      BITCOIN_RPC_COOKIE_FILE: 'synthetic-cookie',
      FULCRUM_HOST: '127.0.0.1',
      FULCRUM_PORT: '51001',
    }),
  );
  const controller = new AbortController();
  try {
    const cancelled = expect(
      client.call('getblockchaininfo', [], controller.signal),
    ).rejects.toMatchObject({ status: 504 });
    await reading;
    controller.abort();
    finishRead({ bytesRead: 0 });
    await cancelled;
    expect(close).toHaveBeenCalledOnce();
  } finally {
    client.close();
  }
});
