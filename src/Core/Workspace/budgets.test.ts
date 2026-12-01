import { expect, it } from 'vitest';
import { assertWorkspaceBudget } from './budgets';
import { MAX_WALLET_HISTORY_ENTRIES } from './Wallets/wallets';

it('rejects aggregate wallet address history before schema parsing', () => {
  const quarter = Math.floor(MAX_WALLET_HISTORY_ENTRIES / 4);
  expect(() =>
    assertWorkspaceBudget({
      chainData: {},
      wallets: {
        definitions: [
          {
            addresses: [
              { history: Array.from({ length: quarter }) },
              { history: Array.from({ length: quarter }) },
            ],
          },
          {
            addresses: [
              { history: Array.from({ length: quarter }) },
              { history: Array.from({ length: MAX_WALLET_HISTORY_ENTRIES - 3 * quarter + 1 }) },
            ],
          },
        ],
      },
    }),
  ).toThrow(`at most ${MAX_WALLET_HISTORY_ENTRIES.toLocaleString('en-US')} wallet address history`);
});

it('leaves malformed chain-data scalars for schema validation', () => {
  expect(() => assertWorkspaceBudget({ chainData: 'not a chain-data record' })).not.toThrow();
});
