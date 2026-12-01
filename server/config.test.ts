import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, loadEnvironment, loadNetworkConfig } from './config';

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
const values = (network: string) => ({
  BITCOIN_RPC_URL: `https://${network}.invalid:8332`,
  BITCOIN_RPC_USER: `${network}-user`,
  BITCOIN_RPC_PASSWORD: `${network}-password`,
  FULCRUM_HOST: `${network}-electrum.invalid`,
  FULCRUM_PORT: network === 'mainnet' ? '50002' : '51002',
  FULCRUM_TLS: 'true',
});
const text = (env: Record<string, string>) =>
  Object.entries(env)
    .map(([key, value]) => `${key}='${value}'`)
    .join('\n');
async function directory() {
  const value = await mkdtemp(path.join(tmpdir(), 'chaingraph-network-config-'));
  directories.push(value);
  return value;
}

describe('isolated runtime network configuration', () => {
  it('discovers both files without mixing credentials or mutating the process environment', async () => {
    const dir = await directory();
    const main = {
      ...values('mainnet'),
      BITCOIN_RPC_PASSWORD: 'literal$HOME${USER}#password',
      SERVER_PORT: '9999',
    };
    const test = {
      ...values('testnet4'),
      BITCOIN_RPC_PASSWORD: 'different-password',
      CORE_RPC_MAX_CONCURRENCY: '2',
      FULCRUM_MAX_CONCURRENCY: '3',
      CHAINGRAPH_USE_TXOSPENDERINDEX: 'true',
    };
    await writeFile(path.join(dir, '.env.mainnet'), text(main));
    await writeFile(path.join(dir, '.env.testnet4'), text(test));
    const fileKeys = new Set([...Object.keys(main), ...Object.keys(test)]);
    const ambientValue = 'synthetic-ambient-value';
    for (const key of fileKeys) vi.stubEnv(key, ambientValue);
    const config = loadEnvironment({
      ...values('ignored-ambient'),
      CHAINGRAPH_NETWORK_CONFIG_DIR: dir,
      SERVER_PORT: '4321',
      CHAINGRAPH_USE_TXOSPENDERINDEX: 'true',
    });
    expect(Object.keys(config.networks)).toEqual(['mainnet', 'testnet4']);
    expect(config.port).toBe(4321);
    expect(config.networks.mainnet).toMatchObject({
      network: 'mainnet',
      coreUrl: new URL(main.BITCOIN_RPC_URL).href,
      coreUser: 'mainnet-user',
      corePassword: main.BITCOIN_RPC_PASSWORD,
      electrumHost: main.FULCRUM_HOST,
      electrumPort: Number(main.FULCRUM_PORT),
      electrumTls: true,
      coreConcurrency: 16,
      electrumConcurrency: 16,
      useTxoSpenderIndex: false,
    });
    expect(config.networks.testnet4).toMatchObject({
      network: 'testnet4',
      coreUrl: new URL(test.BITCOIN_RPC_URL).href,
      coreUser: 'testnet4-user',
      corePassword: test.BITCOIN_RPC_PASSWORD,
      electrumHost: test.FULCRUM_HOST,
      electrumPort: Number(test.FULCRUM_PORT),
      coreConcurrency: 2,
      electrumConcurrency: 3,
      useTxoSpenderIndex: true,
    });
    for (const key of fileKeys) expect(process.env[key], key).toBe(ambientValue);
    expect(Object.isFrozen(config.networks.mainnet)).toBe(true);
    expect(Object.isFrozen(config.networks)).toBe(true);
  });
  it('supports either network alone and rejects absent files despite ambient upstream credentials', async () => {
    for (const network of ['mainnet', 'testnet4'] as const) {
      const dir = await directory();
      expect(() =>
        loadEnvironment({ ...values(network), CHAINGRAPH_NETWORK_CONFIG_DIR: dir }),
      ).toThrow('No network configuration found');
      await writeFile(path.join(dir, `.env.${network}`), text(values(network)));
      expect(Object.keys(loadEnvironment({ CHAINGRAPH_NETWORK_CONFIG_DIR: dir }).networks)).toEqual(
        [network],
      );
    }
  });
  it('rejects filename/network mismatches and partial configuration rather than borrowing another pair', async () => {
    const dir = await directory();
    await writeFile(path.join(dir, '.env.mainnet'), text(values('mainnet')));
    await writeFile(
      path.join(dir, '.env.testnet4'),
      text({ ...values('testnet4'), BITCOIN_NETWORK: 'mainnet' }),
    );
    expect(() => loadEnvironment({ CHAINGRAPH_NETWORK_CONFIG_DIR: dir })).toThrow(
      'Invalid testnet4 configuration file',
    );
    const incomplete: Record<string, string> = values('testnet4');
    delete incomplete.BITCOIN_RPC_PASSWORD;
    await writeFile(path.join(dir, '.env.testnet4'), text(incomplete));
    expect(() =>
      loadEnvironment({ ...values('mainnet'), CHAINGRAPH_NETWORK_CONFIG_DIR: dir }),
    ).toThrow('Invalid testnet4 configuration file');
  });
  it('retains cookie authentication and reports malformed or oversized files without their contents', async () => {
    const dir = await directory();
    const env = values('mainnet');
    delete (env as Partial<typeof env>).BITCOIN_RPC_USER;
    delete (env as Partial<typeof env>).BITCOIN_RPC_PASSWORD;
    await writeFile(
      path.join(dir, '.env.mainnet'),
      text({ ...env, BITCOIN_RPC_COOKIE_FILE: '/run/cookies/mainnet.cookie' }),
    );
    expect(
      loadEnvironment({ CHAINGRAPH_NETWORK_CONFIG_DIR: dir }).networks.mainnet?.coreCookieFile,
    ).toBe('/run/cookies/mainnet.cookie');
    await writeFile(
      path.join(dir, '.env.mainnet'),
      text({
        ...values('mainnet'),
        BITCOIN_RPC_URL: 'https://private-user:private-password@private.invalid',
      }),
    );
    expect(() => loadEnvironment({ CHAINGRAPH_NETWORK_CONFIG_DIR: dir })).toThrow(
      /^Invalid mainnet configuration file$/,
    );
    const baseConfig = `${text(values('mainnet'))}\n#`;
    const maxConfig = baseConfig.padEnd(65_536, 'x');
    await writeFile(path.join(dir, '.env.mainnet'), maxConfig);
    expect(loadEnvironment({ CHAINGRAPH_NETWORK_CONFIG_DIR: dir }).networks.mainnet?.network).toBe(
      'mainnet',
    );
    await writeFile(path.join(dir, '.env.mainnet'), `${maxConfig}x`);
    expect(() => loadEnvironment({ CHAINGRAPH_NETWORK_CONFIG_DIR: dir })).toThrow(
      /^Unable to load mainnet configuration file$/,
    );
    await rm(path.join(dir, '.env.mainnet'));
    await mkdir(path.join(dir, '.env.mainnet'));
    expect(() => loadEnvironment({ CHAINGRAPH_NETWORK_CONFIG_DIR: dir })).toThrow(
      /^Unable to load mainnet configuration file$/,
    );
  });
  it('rejects invalid shared/network bounds and validates configured pair identities', () => {
    const mainnet = loadNetworkConfig('mainnet', values('mainnet'));
    expect(() => loadConfig({}, {})).toThrow('at least one');
    expect(() => loadConfig({}, { testnet4: mainnet })).toThrow('valid network pair');
    expect(() =>
      loadConfig({ CORS_ALLOW_ORIGINS: 'https://host.invalid/path' }, { mainnet }),
    ).toThrow('CORS_ALLOW_ORIGINS');
    expect(() => loadNetworkConfig('mainnet', { ...values('mainnet'), FULCRUM_PORT: '0' })).toThrow(
      'FULCRUM_PORT',
    );
    expect(() =>
      loadNetworkConfig('mainnet', {
        ...values('mainnet'),
        FULCRUM_HOST: 'https://endpoint.invalid',
      }),
    ).toThrow('FULCRUM_HOST');
    expect(() =>
      loadNetworkConfig('mainnet', { ...values('mainnet'), BITCOIN_RPC_COOKIE_FILE: '/cookie' }),
    ).toThrow('authentication mode');
  });
  it('requires bare hosts and accepts an IPv6 address without brackets', () => {
    const mainnet = loadNetworkConfig('mainnet', {
      ...values('mainnet'),
      FULCRUM_HOST: '2001:db8::1',
    });
    expect(mainnet.electrumHost).toBe('2001:db8::1');
    expect(loadConfig({ SERVER_HOST: '::1' }, { mainnet }).host).toBe('::1');
    for (const host of ['localhost:51002', '[::1]']) {
      expect(() =>
        loadNetworkConfig('mainnet', { ...values('mainnet'), FULCRUM_HOST: host }),
      ).toThrow('FULCRUM_HOST');
      expect(() => loadConfig({ SERVER_HOST: host }, { mainnet })).toThrow('SERVER_HOST');
    }
  });
  it('allows colons in the basic authentication password only', () => {
    expect(
      loadNetworkConfig('mainnet', { ...values('mainnet'), BITCOIN_RPC_PASSWORD: 'pass:word' })
        .corePassword,
    ).toBe('pass:word');
    expect(() =>
      loadNetworkConfig('mainnet', { ...values('mainnet'), BITCOIN_RPC_USER: 'user:name' }),
    ).toThrow('BITCOIN_RPC_USER');
  });
  it('defaults spender lookup off and accepts only literal boolean configuration values', () => {
    for (const setting of [undefined, 'false'])
      expect(
        loadNetworkConfig('mainnet', {
          ...values('mainnet'),
          CHAINGRAPH_USE_TXOSPENDERINDEX: setting,
        }).useTxoSpenderIndex,
      ).toBe(false);
    expect(
      loadNetworkConfig('mainnet', { ...values('mainnet'), CHAINGRAPH_USE_TXOSPENDERINDEX: 'true' })
        .useTxoSpenderIndex,
    ).toBe(true);
    for (const setting of ['', '1', 'TRUE', 'yes'])
      expect(() =>
        loadNetworkConfig('mainnet', {
          ...values('mainnet'),
          CHAINGRAPH_USE_TXOSPENDERINDEX: setting,
        }),
      ).toThrow('CHAINGRAPH_USE_TXOSPENDERINDEX');
  });
});
