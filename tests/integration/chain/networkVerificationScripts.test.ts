import { address, Transaction as BitcoinTransaction } from 'bitcoinjs-lib';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CuratedExample,
  examplesForNetwork,
} from '../../../scripts/exampleVerificationExamples';
import { loadEnvironment } from '../../../server/config';

vi.mock('../../../scripts/exampleVerificationExamples', () => ({ examplesForNetwork: vi.fn() }));
vi.mock('../../../server/config', () => ({ loadEnvironment: vi.fn() }));
vi.mock('../../../server/app', () => ({ createApp: () => ({ app() {}, close() {} }) }));

const network = 'mainnet';
const addressText = address.toBech32(new Uint8Array(20).fill(5), 0, 'bc');
const script = address.toOutputScript(addressText);
const raw = new BitcoinTransaction();
raw.addInput(new Uint8Array(32).fill(0x11), 0);
raw.addOutput(script, 546n);
const tx = {
  txid: raw.getId(),
  vin: [{ txid: '11'.repeat(32), vout: 0 }],
  vout: [
    { n: 0, value: 0.00000546, scriptPubKey: { hex: bytesToHex(script), address: addressText } },
  ],
  confirmations: 3,
};
const example: CuratedExample = {
  id: 'public-fixture',
  network,
  title: 'Public fixture',
  description: '',
  verifiedAt: '',
  sources: [],
  txid: tx.txid,
  vout: 0,
  evidence: {
    inputCount: 1,
    outputCount: 1,
    eachOutputSats: 546,
    address: addressText,
    funding: [],
    spending: [],
  },
};
const otherId = 'bb'.repeat(32);
const blockhash = 'aa'.repeat(32);
let previousExitCode: typeof process.exitCode;
let logs: unknown[];

beforeEach(() => {
  vi.resetModules();
  previousExitCode = process.exitCode;
  logs = [];
  for (const method of ['log', 'error'] as const)
    vi.spyOn(console, method).mockImplementation((entry) => logs.push(JSON.parse(entry)));
});

afterEach(() => {
  process.exitCode = previousExitCode;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function proxy(options: {
  discoveryStatus?: number;
  status?: Response;
  rpc: (method: string, params: unknown[]) => unknown;
}) {
  const methods: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, request?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === '/api/networks') {
        return Response.json({ networks: [network] }, { status: options.discoveryStatus });
      }
      if (path === '/api/status')
        return options.status ?? Response.json({ network, connected: true, height: 100 });
      const { method, params } = JSON.parse(String(request?.body));
      methods.push(method);
      return Response.json({ result: options.rpc(method, params) });
    }),
  );
  return methods;
}

describe('curated example verification command', () => {
  it.each([
    { status: 503, connected: true },
    { status: 200, connected: 'false' },
  ])(
    'rejects unsuccessful or malformed readiness before loading example transactions',
    async ({ status, connected }) => {
      const methods = proxy({
        status: Response.json({ network, connected }, { status }),
        rpc() {},
      });
      await import('../../../scripts/verify-examples');
      expect(methods).toEqual([]);
      expect(logs).toEqual([
        expect.objectContaining({ examples: 'failed', stage: 'backend readiness', network }),
      ]);
    },
  );

  it.each([
    {
      rawHex: '00',
      expectedSats: 546,
      outputScriptType: 'witness_v0_keyhash',
      stage: 'transaction bytes',
    },
    {
      rawHex: raw.toHex(),
      expectedSats: 545,
      outputScriptType: 'witness_v0_keyhash',
      stage: 'example output evidence',
    },
    {
      rawHex: raw.toHex(),
      expectedSats: 546,
      outputScriptType: 'pubkeyhash',
      stage: 'example output evidence',
    },
  ] as const)(
    'checks bytes and defining output evidence before following declared links',
    async ({ rawHex, expectedSats, outputScriptType, stage }) => {
      vi.mocked(examplesForNetwork).mockReturnValue([
        {
          ...example,
          evidence: { ...example.evidence, eachOutputSats: expectedSats, outputScriptType },
        },
      ]);
      proxy({
        rpc: (method, params) => (method === 'getrawtransaction' && params[1] === 1 ? tx : rawHex),
      });
      await import('../../../scripts/verify-examples');
      expect(logs).toEqual([
        expect.objectContaining({ examples: 'failed', stage, network, example: example.id }),
      ]);
    },
  );

  it('uses only declared links and leaves unrelated address history transactions alone', async () => {
    vi.mocked(examplesForNetwork).mockReturnValue([example]);
    const methods = proxy({
      rpc(method, params) {
        if (method === 'getrawtransaction' && params[0] === tx.txid)
          return params[1] === 1 ? tx : raw.toHex();
        if (method === 'blockchain.transaction.get') return raw.toHex();
        if (method === 'blockchain.scripthash.get_history')
          return [
            { tx_hash: tx.txid, height: 5 },
            { tx_hash: otherId, height: 0 },
          ];
        throw new Error('Unexpected request');
      },
    });
    await import('../../../scripts/verify-examples');
    expect(logs).toEqual([
      expect.objectContaining({ examples: 'passed', passed: 1, verifiedTransactions: 1 }),
    ]);
    expect(methods).toEqual([
      'getrawtransaction',
      'getrawtransaction',
      'blockchain.transaction.get',
      'blockchain.scripthash.get_history',
    ]);
  });

  it('checks a declared spender even without address history evidence', async () => {
    vi.mocked(examplesForNetwork).mockReturnValue([
      {
        ...example,
        evidence: {
          ...example.evidence,
          address: undefined,
          spending: [{ txid: otherId, vin: 0 }],
        },
      },
    ]);
    const methods = proxy({
      rpc(method, params) {
        if (method === 'getrawtransaction' && params[0] === tx.txid)
          return params[1] === 1 ? tx : raw.toHex();
        if (method === 'getrawtransaction')
          return { ...tx, txid: otherId, vin: [{ txid: tx.txid, vout: 0 }] };
        if (method === 'blockchain.transaction.get') return raw.toHex();
        if (method === 'gettxout') return null;
        throw new Error('Unexpected request');
      },
    });
    await import('../../../scripts/verify-examples');
    expect(logs).toEqual([
      expect.objectContaining({ examples: 'passed', passed: 1, verifiedTransactions: 2 }),
    ]);
    expect(methods).toEqual([
      'getrawtransaction',
      'getrawtransaction',
      'blockchain.transaction.get',
      'getrawtransaction',
      'gettxout',
    ]);
  });
});

describe('live smoke checks with an isolated fake proxy', () => {
  beforeEach(() => {
    vi.mocked(loadEnvironment).mockReturnValue({
      port: 0,
      host: '127.0.0.1',
      networks: { mainnet: {} },
    } as ReturnType<typeof loadEnvironment>);
  });

  it('checks HTTP discovery status within its request deadline', async () => {
    const methods = proxy({ discoveryStatus: 503, rpc() {} });
    await import('../../../scripts/smoke-live');
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(methods).toEqual([]);
    expect(logs).toEqual([
      expect.objectContaining({ liveSmoke: 'failed', step: 'network discovery' }),
    ]);
  });

  it.each([
    { indexedHeight: 40, sampleHeight: 34 },
    { indexedHeight: 3, sampleHeight: 1 },
  ])(
    'samples a non-genesis block within the lower indexed tip',
    async ({ indexedHeight, sampleHeight }) => {
      const samples: unknown[] = [];
      proxy({
        rpc(method, params) {
          if (method === 'blockchain.headers.subscribe') return { height: indexedHeight };
          if (method === 'getblockhash') {
            samples.push(params[0]);
            return blockhash;
          }
          if (method === 'getblockheader')
            return { hash: blockhash, height: sampleHeight, confirmations: 8 };
          if (method === 'getblock') return { tx: [tx.txid] };
          return raw.toHex();
        },
      });
      await import('../../../scripts/smoke-live');
      expect(vi.mocked(loadEnvironment).mock.calls.at(-1)?.[0]?.RATE_LIMIT_MAX).toBe('0');
      expect(samples).toEqual([sampleHeight]);
      expect(logs).toEqual([expect.objectContaining({ liveSmoke: 'passed', network })]);
    },
  );

  it('reports a genesis-only index without a transaction request', async () => {
    const methods = proxy({ rpc: () => ({ height: 0 }) });
    await import('../../../scripts/smoke-live');
    expect(methods).toEqual(['blockchain.headers.subscribe']);
    expect(logs).toEqual([
      expect.objectContaining({ liveSmoke: 'failed', network, stage: 'non-genesis sample height' }),
    ]);
  });
});
