import { runConnectionScan, ScanBudgetExceeded, type ScanNeighbors } from './connectionScan';
import type { ScanWorkerInput, ScanWorkerOutput } from './connectionScanProtocol';
const controller = new AbortController();
let started = false;
let sequence = 0;
type NeighborReply = Extract<ScanWorkerInput, { type: 'neighbors' }>;
const pending = new Map<number, (reply: NeighborReply) => void>();
const send = (message: ScanWorkerOutput) => self.postMessage(message);
self.onmessageerror = () => {
  controller.abort();
  send({ type: 'error' });
};
self.onmessage = (event: MessageEvent<ScanWorkerInput>) => {
  const message = event.data;
  if (message.type === 'cancel') {
    controller.abort();
    return;
  }
  if (message.type === 'neighbors') {
    pending.get(message.id)?.(message);
    return;
  }
  if (started) return;
  started = true;
  void runConnectionScan({
    ...message.request,
    resolverOwnsTransactionBudget: true,
    signal: controller.signal,
    onProgress: (run) => send({ type: 'progress', run }),
    resolveNeighbors: async (nodeId, direction, budget, signal): Promise<ScanNeighbors> => {
      signal.throwIfAborted();
      const id = ++sequence;
      const response = await new Promise<NeighborReply>((resolve, reject) => {
        const cleanup = () => {
          pending.delete(id);
          signal.removeEventListener('abort', abort);
        };
        const abort = () => {
          cleanup();
          reject(new DOMException('Scan cancelled.', 'AbortError'));
        };
        pending.set(id, (value) => {
          cleanup();
          resolve(value);
        });
        signal.addEventListener('abort', abort, { once: true });
        try {
          send({ type: 'resolve', id, nodeId, direction, examinedTxids: budget.examinedTxids });
        } catch (error) {
          cleanup();
          reject(error);
        }
      });
      for (const txid of response.examinedTxids) budget.examine(txid);
      if (
        response.error === 'transactions' ||
        response.error === 'time' ||
        response.error === 'cancelled'
      )
        throw new ScanBudgetExceeded(response.error);
      if (response.error) throw new Error('Scan evidence unavailable.');
      return response.neighbors ?? { nodeIds: [], stopReason: 'unknown' };
    },
  }).then(
    (run) => send({ type: 'complete', run }),
    () => send({ type: 'error' }),
  );
};
