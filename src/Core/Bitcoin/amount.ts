const SATOSHIS_PER_BTC = 100_000_000;
export const MAX_MONEY_BTC = 21_000_000;
export const MAX_MONEY_SATS = MAX_MONEY_BTC * SATOSHIS_PER_BTC;
export const sats = (btc: number) => Math.round(btc * SATOSHIS_PER_BTC);
