import { expect, it } from 'vitest';
import { Fft } from './fft';

it('matches the plain definition and can be undone', () => {
  const size = 32;
  const re = Float64Array.from({ length: size }, (_, index) => Math.sin(index * 1.3) + (index % 5));
  const im = Float64Array.from({ length: size }, (_, index) => Math.cos(index * 0.7) * 2);
  const [a, b] = [re.slice(), im.slice()];
  const fft = new Fft(size);
  fft.forward(a, b);
  for (let bin = 0; bin < size; bin++) {
    let [x, y] = [0, 0];
    for (let index = 0; index < size; index++) {
      const angle = (-2 * Math.PI * bin * index) / size;
      x += re[index]! * Math.cos(angle) - im[index]! * Math.sin(angle);
      y += re[index]! * Math.sin(angle) + im[index]! * Math.cos(angle);
    }
    expect(a[bin]).toBeCloseTo(x, 8);
    expect(b[bin]).toBeCloseTo(y, 8);
  }
  fft.inverse(a, b);
  a.forEach((value, index) => expect(value).toBeCloseTo(re[index]!, 10));
  b.forEach((value, index) => expect(value).toBeCloseTo(im[index]!, 10));
  expect(() => new Fft(24)).toThrow('power of two');
});
