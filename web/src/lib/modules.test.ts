import { expect, it } from 'vitest';
import { MODULES, hashOf, placeFromHash } from './modules';

it('opens only known tools from the address', () => {
  expect(placeFromHash('#pdf')).toEqual({ tool: 'pdf' });
  expect(placeFromHash('#pdf/export')).toEqual({ tool: 'pdf', mode: 'export' });
  expect(placeFromHash('')).toBeNull();
  expect(placeFromHash('#constructor')).toBeNull();
  for (const { id } of MODULES) expect(placeFromHash(hashOf({ tool: id, mode: 'x' }))).toEqual({ tool: id, mode: 'x' });
});
