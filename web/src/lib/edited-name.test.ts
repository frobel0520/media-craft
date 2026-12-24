import { expect, it } from 'vitest';
import { editedName } from './edited-name';

it('names the file after the format it was saved in', () => {
  expect(editedName('id.card.JPEG', 'image/jpeg', 'redacted')).toBe('id.card-redacted.jpg');
  expect(editedName('a.webp', 'image/png', 'redacted')).toBe('a-redacted.png');
  expect(editedName('.png', 'image/webp', 'annotated')).toBe('image-annotated.webp');
});
