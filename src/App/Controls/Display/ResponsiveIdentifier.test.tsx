// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ResponsiveIdentifier } from './ResponsiveIdentifier';

it('keeps the full outpoint text valid for selection and copying', () => {
  const outpoint = `${'ab'.repeat(32)}:12`;
  const { container, unmount } = render(
    <ResponsiveIdentifier value={`out:${outpoint}`} preferFull />,
  );

  expect(container.querySelector('.responsive-identifier-full')?.textContent).toBe(outpoint);
  unmount();
});
