import { parseTransaction, transactionPlacementSchema } from './transactionValidation';
import { statusFromPlacement } from './transactionStatus';

/** RPC fields are not the application document. Upstreams cannot supply application status. */
export function parseVerboseTransaction(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return parseTransaction(value);
  return parseTransaction({
    ...value,
    status: statusFromPlacement(transactionPlacementSchema.parse(value)),
  });
}
