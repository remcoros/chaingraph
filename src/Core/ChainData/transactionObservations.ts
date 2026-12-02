import { MAX_MONEY_SATS, previousOutputsConflict, sats, type Network } from '../Bitcoin';
import type { Transaction } from './transaction';
/** Preserve compatible enrichment when a status refresh returns less verbose data. */
export function mergeTransactionObservations(
  previous: Transaction | undefined,
  incoming: Transaction,
  network: Network,
): Transaction {
  if (!previous || previous.txid !== incoming.txid) return incoming;
  const vin = incoming.vin.map((input, index) => {
    const before = previous.vin[index];
    if (
      !before ||
      before.txid !== input.txid ||
      before.vout !== input.vout ||
      before.coinbase !== input.coinbase
    )
      return input;
    if (!input.prevout) return before.prevout ? { ...input, prevout: before.prevout } : input;
    if (!before.prevout) return input;
    const n = input.vout!;
    if (previousOutputsConflict({ n, ...before.prevout }, { n, ...input.prevout }, network))
      throw new Error('Conflicting previous-output observations.');
    const beforeScript = before.prevout.scriptPubKey;
    const script = input.prevout.scriptPubKey;
    return {
      ...input,
      prevout: {
        ...before.prevout,
        ...input.prevout,
        scriptPubKey: {
          ...beforeScript,
          ...script,
          type:
            script.type && script.type !== 'nonstandard'
              ? script.type
              : (beforeScript.type ?? script.type),
        },
      },
    };
  });
  const inputTotal = vin.reduce(
    (total, input) => total + (input.prevout ? sats(input.prevout.value) : 0),
    0,
  );
  if (inputTotal > MAX_MONEY_SATS)
    throw new Error('Transaction previous-output total exceeds the Bitcoin money limit.');
  const vout = incoming.vout.map((output) => {
    const before = previous.vout[output.n];
    const script = output.scriptPubKey;
    if (
      !before ||
      before.n !== output.n ||
      before.scriptPubKey.hex === undefined ||
      script.hex !== undefined ||
      script.address !== undefined ||
      script.addresses?.length ||
      previousOutputsConflict(before, output, network)
    )
      return output;
    return {
      ...output,
      scriptPubKey: {
        ...before.scriptPubKey,
        type:
          script.type && script.type !== 'nonstandard'
            ? script.type
            : (before.scriptPubKey.type ?? script.type),
      },
    };
  });
  let status =
    !incoming.status || (incoming.status.kind === 'unknown' && previous.status?.kind !== 'unknown')
      ? (previous.status ?? incoming.status)
      : incoming.status;
  if (
    status?.kind === 'confirmed' &&
    status.blockHeight === undefined &&
    status.blockhash !== undefined &&
    previous.status?.kind === 'confirmed' &&
    previous.status.blockhash === status.blockhash &&
    previous.status.blockHeight !== undefined
  )
    status = { ...status, blockHeight: previous.status.blockHeight };
  return status !== incoming.status ||
    vin.some((input, index) => input !== incoming.vin[index]) ||
    vout.some((output, index) => output !== incoming.vout[index])
    ? { ...incoming, vin, vout, status }
    : incoming;
}
