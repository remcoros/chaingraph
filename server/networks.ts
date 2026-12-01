import { NETWORKS, type Network, type NetworkConfig, type ServerConfig } from './config';
import { CoreClient } from './core';
import { ElectrumClient } from './electrum';
import { SafeError } from './errors';
import { validateSpenderResult } from './rpc-schema';

const genesisByNetwork = {
  mainnet: '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
  testnet4: '00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043',
} satisfies Record<Network, string>;

function spenderUnavailable(status = 503) {
  return new SafeError(
    'Bitcoin RPC spender lookup is unavailable; retry later',
    status,
    'core_spender_unavailable',
  );
}

/** Connection metadata only. Each pair owns its sockets, queues and genesis identity. */
class NetworkPair {
  readonly core: CoreClient;
  readonly electrum: ElectrumClient;
  private cachedGenesis?: string;
  // Operational capability metadata only. Never retain outpoints or results.
  private spenderRetryAt = 0;
  constructor(readonly config: NetworkConfig) {
    this.core = new CoreClient(config);
    this.electrum = new ElectrumClient(config);
  }
  async genesis(signal: AbortSignal): Promise<string> {
    if (this.cachedGenesis) return this.cachedGenesis;
    const result = await this.core.call('getblockhash', [0], signal);
    if (typeof result !== 'string' || !/^[0-9a-f]{64}$/i.test(result))
      throw new SafeError('Invalid Bitcoin genesis block');
    const genesis = result.toLowerCase();
    if (genesis !== genesisByNetwork[this.config.network])
      throw new SafeError('Bitcoin RPC genesis does not match the configured network', 503);
    this.cachedGenesis = genesis;
    return this.cachedGenesis;
  }
  async spendingPrevouts(params: unknown[], signal: AbortSignal) {
    if (!this.config.useTxoSpenderIndex || Date.now() < this.spenderRetryAt)
      throw new SafeError(
        'Bitcoin RPC spender lookup is unavailable',
        503,
        'core_spender_unavailable',
      );
    const outputs = [
      ...new Map(
        (params[0] as { txid: string; vout: number }[]).map(({ txid, vout }) => [
          `${txid.toLowerCase()}:${vout}`,
          { txid: txid.toLowerCase(), vout },
        ]),
      ).values(),
    ];
    try {
      await this.core.chainInfo(signal);
    } catch (error) {
      if (signal.aborted) throw error;
      // The browser can still try history if this attempt could not check Core.
      throw spenderUnavailable(error instanceof SafeError ? error.status : 502);
    }
    try {
      const result = await this.core.call(
        'gettxspendingprevout',
        [outputs, { mempool_only: false, return_spending_tx: false }],
        signal,
      );
      return validateSpenderResult(result, outputs);
    } catch (error) {
      // A caller changing workspace must not disable this capability for others.
      if (signal.aborted) throw error;
      // Queue admission and response limits apply to this request only.
      if (
        error instanceof SafeError &&
        (error.status === 413 ||
          (error.status === 503 && error.code !== 'core_spender_unavailable'))
      )
        throw spenderUnavailable(error.status);
      this.spenderRetryAt = Date.now() + 30_000;
      throw spenderUnavailable();
    }
  }
  close() {
    this.core.close();
    this.electrum.close();
  }
}

export class NetworkRegistry {
  private readonly pairs = new Map<Network, NetworkPair>();
  constructor(config: ServerConfig) {
    for (const network of NETWORKS) {
      const pair = config.networks[network];
      if (pair) this.pairs.set(network, new NetworkPair(pair));
    }
  }
  configured(): Network[] {
    return [...this.pairs.keys()];
  }
  spenderIndexNetworks(): Network[] {
    return [...this.pairs]
      .filter(([, pair]) => pair.config.useTxoSpenderIndex)
      .map(([network]) => network);
  }
  get(network: unknown): NetworkPair {
    if (typeof network !== 'string' || !NETWORKS.includes(network as Network))
      throw new SafeError('Specify a supported Bitcoin network', 400);
    const pair = this.pairs.get(network as Network);
    if (!pair)
      throw new SafeError(
        `This backend does not support ${network}`,
        404,
        'network_not_configured',
      );
    return pair;
  }
  close() {
    for (const pair of this.pairs.values()) pair.close();
  }
}
