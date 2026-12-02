// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PUBLIC_ZPUB } from '../../../../../tests/fixtures/bitcoin';
import { WalletDialog } from './WalletDialog';

afterEach(cleanup);

it('keeps the submitted wallet fields available when addition is rejected', () => {
  const onClose = vi.fn();
  const onAdd = vi.fn(() => 'That wallet is already in this workspace.');
  render(<WalletDialog network="mainnet" onAdd={onAdd} onClose={onClose} />);
  const key = screen.getByRole('textbox', { name: /extended public key/i });
  fireEvent.change(key, { target: { value: PUBLIC_ZPUB } });
  fireEvent.click(screen.getByRole('button', { name: /add wallet/i }));
  expect(onAdd).toHaveBeenCalledOnce();
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(key).toHaveProperty('value', PUBLIC_ZPUB);
  expect(onClose).not.toHaveBeenCalled();
});
