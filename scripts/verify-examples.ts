import { examplesForNetwork } from './exampleVerificationExamples';
import { parseVerboseTransaction } from '../src/Core/ChainData/verboseTransaction';
import { decodeRawTransaction } from '../src/Core/ChainData/rawTransactionInspection';
import {
  type Network,
  addressToScriptHash,
  isOpReturn,
  outputScriptType,
  sats,
} from '../src/Core/Bitcoin';
import type { Transaction } from '../src/Core/ChainData';

// Uses a running proxy only. Does not load environment files or print destinations.
const base = process.env.CHAINGRAPH_PROXY_URL ?? 'http://127.0.0.1:4000';
let calls = 0,
  passed = 0;
let stage = 'network discovery';
let currentNetwork: Network | undefined;
let currentExample: string | undefined;
const transactions = new Map<string, Transaction>();
const addresses = new Set<string>();
async function rpc(
  network: Network,
  target: 'core' | 'electrum',
  method: string,
  params: unknown[],
): Promise<unknown> {
  calls++;
  const response = await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ network, target, method, params }),
    signal: AbortSignal.timeout(45000),
  });
  const body = await response.json();
  if (!response.ok || body.error) throw new Error('Proxy request failed');
  return body.result;
}
async function transaction(network: Network, id: string) {
  let result = transactions.get(`${network}:${id}`);
  if (!result) {
    result = parseVerboseTransaction(await rpc(network, 'core', 'getrawtransaction', [id, 1]));
    if (result.txid !== id) throw new Error('Unexpected transaction identity');
    transactions.set(`${network}:${id}`, result);
  }
  return result;
}
try {
  const capabilityResponse = await fetch(`${base}/api/networks`, {
    signal: AbortSignal.timeout(45000),
  });
  const capabilities = await capabilityResponse.json();
  if (
    !capabilityResponse.ok ||
    !Array.isArray(capabilities.networks) ||
    !capabilities.networks.length ||
    !capabilities.networks.every(
      (network: unknown) => network === 'mainnet' || network === 'testnet4',
    )
  )
    throw new Error('Configured networks required');
  for (const network of capabilities.networks as Network[]) {
    stage = 'backend readiness';
    currentNetwork = network;
    currentExample = undefined;
    const statusResponse = await fetch(`${base}/api/status?network=${network}`, {
      signal: AbortSignal.timeout(45000),
    });
    const status = await statusResponse.json();
    if (!statusResponse.ok || status?.connected !== true || status.network !== network)
      throw new Error('Matching backend required');
    for (const example of examplesForNetwork(network)) {
      stage = 'transaction structure';
      currentExample = example.id;
      const tx = await transaction(network, example.txid);
      if (
        !(tx.status?.confirmations && tx.status?.confirmations > 0) ||
        tx.vin.length !== example.evidence.inputCount ||
        tx.vout.length !== example.evidence.outputCount
      )
        throw new Error('Transaction structure changed');
      stage = 'transaction bytes';
      const coreRaw = await rpc(network, 'core', 'getrawtransaction', [tx.txid, 0]);
      const electrumRaw = await rpc(network, 'electrum', 'blockchain.transaction.get', [
        tx.txid,
        false,
      ]);
      if (typeof coreRaw !== 'string' || coreRaw !== electrumRaw)
        throw new Error('Upstreams disagree on transaction bytes');
      const decoded = decodeRawTransaction(coreRaw, tx);
      stage = 'example output evidence';
      const output = tx.vout.find((o) => o.n === example.vout);
      if (example.vout !== undefined && !output) throw new Error('Example output missing');
      if (example.evidence.address && output?.scriptPubKey.address !== example.evidence.address)
        throw new Error('Example output changed');
      if (
        example.evidence.eachOutputSats !== undefined &&
        tx.vout.some((o) => sats(o.value) !== example.evidence.eachOutputSats)
      )
        throw new Error('Example output amounts changed');
      const expectedScript = example.evidence.outputScriptType;
      if (
        expectedScript &&
        (output ? [output] : tx.vout).some((o) => {
          const hex = decoded.outputs[o.n].script;
          return expectedScript === 'op-return'
            ? !isOpReturn(hex)
            : outputScriptType({ ...o, scriptPubKey: { hex } }) !== expectedScript;
        })
      )
        throw new Error('Example output scripts changed');

      stage = 'funding evidence';
      for (const funding of example.evidence.funding) {
        if (!tx.vin.some((input) => input.txid === funding.txid && input.vout === funding.vout))
          throw new Error('Funding link missing');
        const parent = await transaction(network, funding.txid);
        if (!parent.vout.some((o) => o.n === funding.vout))
          throw new Error('Funding output missing');
      }
      let history: { tx_hash: string; height: number }[] | undefined;
      if (example.evidence.address) {
        stage = 'address history';
        addresses.add(`${network}:${example.evidence.address}`);
        history = (await rpc(network, 'electrum', 'blockchain.scripthash.get_history', [
          addressToScriptHash(example.evidence.address, network),
        ])) as Array<{ tx_hash: string; height: number }>;
        if (
          !Array.isArray(history) ||
          history.length > 50 ||
          !history.some((item) => item.tx_hash === tx.txid)
        )
          throw new Error('History unavailable or outside verification budget');
      }
      if (example.evidence.spending.length) {
        stage = 'spending evidence';
        if (!output) throw new Error('Spending evidence needs an example output');
        for (const spending of example.evidence.spending) {
          if (history && !history.some((entry) => entry.tx_hash === spending.txid))
            throw new Error('Expected spending history missing');
          const child = await transaction(network, spending.txid),
            input = child.vin[spending.vin];
          if (
            input?.txid !== tx.txid ||
            input.vout !== output.n ||
            !child.status?.confirmations ||
            child.status?.confirmations < 1
          )
            throw new Error('Confirmed spending link missing');
        }
        if ((await rpc(network, 'core', 'gettxout', [tx.txid, output.n, true])) !== null)
          throw new Error('Expected spent output is unspent');
      }
      passed++;
    }
  }
  console.log(
    JSON.stringify({
      examples: 'passed',
      passed,
      failed: 0,
      verifiedTransactions: transactions.size,
      verifiedAddresses: addresses.size,
      rpcCalls: calls,
      verifiedAt: new Date().toISOString(),
    }),
  );
} catch {
  console.error(
    JSON.stringify({
      examples: 'failed',
      network: currentNetwork,
      example: currentExample,
      stage,
      passed,
      failed: 1,
      rpcCalls: calls,
    }),
  );
  process.exitCode = 1;
}
