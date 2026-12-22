import { expect, it } from 'vitest';
import { describeTags } from './metadata-labels';

it('names what was found in plain words, once each', () => {
  expect(describeTags(['EXIF', 'eXIf', 'Camera', 'GPS', 'XMP'])).toBe('EXIF、相機、拍攝地點、XMP');
});
