// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MultiSelectFilter, type MultiSelectFilterGroup } from './MultiSelectFilter';

afterEach(cleanup);

it('restores hidden options and groups when showing all options', () => {
  const groups: MultiSelectFilterGroup[] = [
    {
      id: 'visible',
      label: 'Visible group',
      options: [
        { id: 'present', label: 'Present', description: 'Present option', count: 2 },
        { id: 'empty', label: 'Empty', description: 'Empty option', count: 0 },
      ],
    },
    {
      id: 'empty-group',
      label: 'Empty group',
      options: [{ id: 'also-empty', label: 'Also empty', description: 'Empty option', count: 0 }],
    },
  ];
  render(
    createElement(MultiSelectFilter, { active: true, groups, selectedIds: [], onChange: vi.fn() }),
  );
  fireEvent.click(screen.getByRole('button', { name: /filter options/i }));
  const filter = within(screen.getByRole('dialog'));
  expect(filter.getByRole('checkbox', { name: 'Present' })).toBeTruthy();
  expect(filter.queryByRole('checkbox', { name: 'Empty' })).toBeNull();
  expect(filter.queryByRole('group', { name: 'Empty group' })).toBeNull();

  fireEvent.click(filter.getByRole('button', { name: /show all/i }));
  expect(filter.getByRole('checkbox', { name: 'Empty' })).toBeTruthy();
  const restoredGroup = within(filter.getByRole('group', { name: 'Empty group' }));
  expect(restoredGroup.getByRole('checkbox', { name: 'Also empty' })).toBeTruthy();
});
