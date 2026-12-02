// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceHome } from './WorkspaceHome';

afterEach(cleanup);

it('finds the visible legacy workspace name and keeps search available after deletion', () => {
  const savedAt = '2026-01-01T00:00:00.000Z';
  const named = { id: 'named', publicName: 'Saved investigation', savedAt };
  const legacy = { id: 'legacy', savedAt };
  const props = {
    sessions: [],
    onCreate: vi.fn(),
    onExamples: vi.fn(),
    onTemplate: vi.fn(),
    onOpenFile: vi.fn(),
    onActivate: vi.fn(),
    onUnlock: vi.fn(),
    onDelete: vi.fn(),
  };
  const { rerender } = render(<WorkspaceHome {...props} saved={[named, legacy]} />);
  const search = () => screen.getByRole('textbox', { name: /find saved/i });
  fireEvent.change(search(), { target: { value: 'Encrypted workspace 1' } });
  expect(screen.getByText('Encrypted workspace 1')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /delete saved workspace/i }));
  expect(props.onDelete).toHaveBeenCalledWith(legacy);
  rerender(<WorkspaceHome {...props} saved={[named]} />);
  fireEvent.change(search(), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: /^saved investigation/i }));
  expect(props.onUnlock).toHaveBeenCalledWith(named);
});
