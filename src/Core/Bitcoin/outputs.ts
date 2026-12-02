import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { type Network } from './network';
import { sats } from './amount';
import { addressToScript, scriptHashHex, scriptToAddress } from './scripts';
import type { TxOutput } from './transaction';

export type OutputScriptType =
  | 'pubkeyhash'
  | 'scripthash'
  | 'witness_v0_keyhash'
  | 'witness_v0_scripthash'
  | 'witness_v1_taproot'
  | 'pubkey'
  | 'multisig'
  | 'anchor';

const reportedScriptTypes = new Set<OutputScriptType>([
  'pubkeyhash',
  'scripthash',
  'witness_v0_keyhash',
  'witness_v0_scripthash',
  'witness_v1_taproot',
  'pubkey',
  'multisig',
  'anchor',
]);

function isReportedScriptType(type: string | undefined): type is OutputScriptType {
  return reportedScriptTypes.has(type as OutputScriptType);
}

function exactOutputScriptType(hex: string | undefined): OutputScriptType | undefined {
  if (hex === undefined) return undefined;
  if (/^76a914[0-9a-f]{40}88ac$/i.test(hex)) return 'pubkeyhash';
  if (/^a914[0-9a-f]{40}87$/i.test(hex)) return 'scripthash';
  if (/^0014[0-9a-f]{40}$/i.test(hex)) return 'witness_v0_keyhash';
  if (/^0020[0-9a-f]{64}$/i.test(hex)) return 'witness_v0_scripthash';
  if (/^5120[0-9a-f]{64}$/i.test(hex)) return 'witness_v1_taproot';
  if (/^51024e73$/i.test(hex)) return 'anchor';
  return undefined;
}

function normalizedScriptReport(type: string | undefined, exact: OutputScriptType | undefined) {
  // Bitcoin Core versions before P2A recognition reported this exact script as unknown witness.
  return type === 'witness_unknown' && exact === 'anchor' ? 'anchor' : type;
}

/** Raw bytes establish an exact outer script type. A known report can fill a missing raw type. */
export function outputScriptType(output: TxOutput): OutputScriptType | undefined {
  const decoded = exactOutputScriptType(output.scriptPubKey.hex);
  const reported = normalizedScriptReport(output.scriptPubKey.type, decoded);
  if (decoded && reported && reported !== 'nonstandard' && decoded !== reported) return undefined;
  if (output.scriptPubKey.hex !== undefined && !decoded) {
    // These reported types have no exact template decoder here.
    if (reported === 'pubkey' || reported === 'multisig') return reported;
    return undefined;
  }
  return decoded ?? (isReportedScriptType(reported) ? reported : undefined);
}

export function outputScriptHex(output: TxOutput, network: Network): string | undefined {
  if (output.scriptPubKey.hex !== undefined) return output.scriptPubKey.hex.toLowerCase();
  const reported =
    output.scriptPubKey.address ??
    (output.scriptPubKey.addresses?.length === 1 ? output.scriptPubKey.addresses[0] : undefined);
  if (!reported) return undefined;
  try {
    return bytesToHex(addressToScript(reported, network));
  } catch {
    return undefined;
  }
}

export function outputScriptHash(output: TxOutput, network: Network): string | undefined {
  try {
    const hex = outputScriptHex(output, network);
    return hex === undefined ? undefined : scriptHashHex(hex);
  } catch {
    return undefined;
  }
}

/** The one address encoded by raw script bytes or a validated address claim. */
export function outputScriptAddress(output: TxOutput, network: Network): string | undefined {
  try {
    const hex = outputScriptHex(output, network);
    return hex === undefined ? undefined : scriptToAddress(hexToBytes(hex), network);
  } catch {
    return undefined;
  }
}

export function previousOutputsConflict(
  left: TxOutput,
  right: TxOutput,
  network: Network,
): boolean {
  if (sats(left.value) !== sats(right.value)) return true;
  const leftScript = outputScriptHex(left, network);
  const rightScript = outputScriptHex(right, network);
  if (leftScript !== undefined && rightScript !== undefined && leftScript !== rightScript)
    return true;
  const leftExact = exactOutputScriptType(left.scriptPubKey.hex);
  const rightExact = exactOutputScriptType(right.scriptPubKey.hex);
  const leftHasHex = left.scriptPubKey.hex !== undefined;
  const rightHasHex = right.scriptPubKey.hex !== undefined;
  const leftReport = normalizedScriptReport(
    left.scriptPubKey.type,
    leftHasHex ? leftExact : rightExact,
  );
  const rightReport = normalizedScriptReport(
    right.scriptPubKey.type,
    rightHasHex ? rightExact : leftExact,
  );
  const leftType =
    !rightHasHex && isReportedScriptType(rightReport) ? (leftExact ?? leftReport) : leftReport;
  const rightType =
    !leftHasHex && isReportedScriptType(leftReport) ? (rightExact ?? rightReport) : rightReport;
  return Boolean(
    leftType &&
    rightType &&
    leftType !== 'nonstandard' &&
    rightType !== 'nonstandard' &&
    leftType !== rightType,
  );
}

/** The single address a loaded output pays, when it has exactly one. */
export function outputAddress(output: TxOutput) {
  return (
    output.scriptPubKey.address ??
    (output.scriptPubKey.addresses?.length === 1 ? output.scriptPubKey.addresses[0] : undefined)
  );
}
