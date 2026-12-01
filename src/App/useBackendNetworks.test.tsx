// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { backendNetworks, backendStatus, type BackendStatus } from '../Core/ChainData/api';
import { useBackendNetworks } from './useBackendNetworks';

vi.mock('../Core/ChainData/api', () => ({ backendNetworks: vi.fn(), backendStatus: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('requires a fresh network health probe after discovery fails', async () => {
  vi.useFakeTimers();
  const healthy: BackendStatus = { network: 'mainnet', connected: true, height: 100 };
  vi.mocked(backendNetworks)
    .mockResolvedValueOnce(['mainnet'])
    .mockResolvedValueOnce(['mainnet'])
    .mockRejectedValueOnce(new Error('Synthetic discovery failure'))
    .mockResolvedValueOnce(['mainnet']);
  let oldSignal: AbortSignal | undefined;
  let finishOld!: (status: BackendStatus) => void;
  let finishFresh!: (status: BackendStatus) => void;
  vi.mocked(backendStatus)
    .mockResolvedValueOnce(healthy)
    .mockImplementationOnce((_network, signal) => {
      oldSignal = signal;
      return new Promise((resolve) => {
        finishOld = resolve;
      });
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFresh = resolve;
        }),
    );

  const { result } = renderHook(() => useBackendNetworks(0));
  await act(async () => {});
  expect(result.current.statuses.mainnet?.connected).toBe(true);
  const tick = () => act(() => vi.advanceTimersByTimeAsync(15_000));
  await tick();
  await tick();
  expect(oldSignal?.aborted).toBe(true);
  expect(result.current.discoveryError).toBeTruthy();
  expect(result.current.statuses.mainnet).toBeUndefined();
  await tick();
  expect(result.current.discoveryError).toBe('');
  await act(async () => {
    finishOld(healthy);
  });
  expect(result.current.statuses.mainnet).toBeUndefined();
  await act(async () => {
    finishFresh({ network: 'mainnet', connected: false });
  });
  expect(result.current.statuses.mainnet?.connected).toBe(false);
});
