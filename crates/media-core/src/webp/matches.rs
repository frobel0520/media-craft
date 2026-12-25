//! Finds pixels that repeat earlier ones, and chooses the cheapest way to store a picture.

/// The longest copy a single step can hold.
pub const MAX_LENGTH: usize = 4096;
/// The first distances are for pixels close to the current one; larger ones count pixels.
pub const NEAR: usize = 120;
/// How far back a copy may reach.
const WINDOW: usize = (1 << 20) - NEAR;
/// Copies this long are good enough to stop looking for a better one.
const NICE_LENGTH: usize = 256;

/// Columns to the left and rows up for each of the near distances, from the specification.
pub const NEAR_OFFSETS: [(i8, i8); NEAR] = [
    (0, 1), (1, 0), (1, 1), (-1, 1), (0, 2), (2, 0), (1, 2), (-1, 2), (2, 1), (-2, 1), (2, 2), (-2, 2), (0, 3), (3, 0), (1, 3), (-1, 3),
    (3, 1), (-3, 1), (2, 3), (-2, 3), (3, 2), (-3, 2), (0, 4), (4, 0), (1, 4), (-1, 4), (4, 1), (-4, 1), (3, 3), (-3, 3), (2, 4), (-2, 4),
    (4, 2), (-4, 2), (0, 5), (3, 4), (-3, 4), (4, 3), (-4, 3), (5, 0), (1, 5), (-1, 5), (5, 1), (-5, 1), (2, 5), (-2, 5), (5, 2), (-5, 2),
    (4, 4), (-4, 4), (3, 5), (-3, 5), (5, 3), (-5, 3), (0, 6), (6, 0), (1, 6), (-1, 6), (6, 1), (-6, 1), (2, 6), (-2, 6), (6, 2), (-6, 2),
    (4, 5), (-4, 5), (5, 4), (-5, 4), (3, 6), (-3, 6), (6, 3), (-6, 3), (0, 7), (7, 0), (1, 7), (-1, 7), (5, 5), (-5, 5), (7, 1), (-7, 1),
    (4, 6), (-4, 6), (6, 4), (-6, 4), (2, 7), (-2, 7), (7, 2), (-7, 2), (3, 7), (-3, 7), (7, 3), (-7, 3), (5, 6), (-5, 6), (6, 5), (-6, 5),
    (8, 0), (4, 7), (-4, 7), (7, 4), (-7, 4), (8, 1), (8, 2), (6, 6), (-6, 6), (8, 3), (5, 7), (-5, 7), (7, 5), (-7, 5), (8, 4), (6, 7),
    (-6, 7), (7, 6), (-7, 6), (8, 5), (7, 7), (-7, 7), (8, 6), (8, 7),
];

/// Turns a distance in pixels into the number that is stored.
pub struct Distances {
    width: usize,
    near: [[u8; 16]; 8],
}

impl Distances {
    pub fn new(width: usize) -> Self {
        let mut near = [[0; 16]; 8];
        for (at, (left, up)) in NEAR_OFFSETS.iter().enumerate() {
            near[*up as usize][(left + 7) as usize] = at as u8 + 1;
        }
        Distances { width, near }
    }

    pub fn code(&self, distance: usize) -> u32 {
        let (up, left) = (distance / self.width, distance % self.width);
        let near = if left <= 8 && up < 8 {
            self.near[up][left + 7]
        } else if left + 7 >= self.width && up < 7 {
            self.near[up + 1][left + 7 - self.width]
        } else {
            0
        };
        if near > 0 { u32::from(near) } else { (distance + NEAR) as u32 }
    }
}

/// One step: a single pixel when the length is 1 and the distance 0, otherwise a copy of earlier pixels.
/// Every pixel has several of these, so both numbers share 32 bits: 20 for the distance and 12 for the length less one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step(u32);

const PIXEL: Step = Step(0);

impl Step {
    fn copy(length: usize, distance: usize) -> Self {
        debug_assert!((1..=MAX_LENGTH).contains(&length) && distance <= WINDOW);
        Step((length as u32 - 1) << 20 | distance as u32)
    }

    pub fn length(self) -> usize {
        (self.0 >> 20) as usize + 1
    }

    pub fn distance(self) -> usize {
        (self.0 & 0xf_ffff) as usize
    }
}

/// For every pixel, the longest copy that can start there and the longest one from a neighbour.
pub struct Matches {
    longest: Vec<Step>,
    near: Vec<Step>,
}

fn same_length(pixels: &[u32], from: usize, at: usize, limit: usize) -> usize {
    pixels[from..].iter().zip(&pixels[at..at + limit]).take_while(|(a, b)| a == b).count()
}

impl Matches {
    /// `effort` is how many earlier places are compared for each pixel.
    pub fn find(pixels: &[u32], width: usize, effort: usize) -> Self {
        let count = pixels.len();
        let bits = (usize::BITS - count.leading_zeros()).clamp(8, 18);
        let mut newest = vec![u32::MAX; 1 << bits];
        let mut older = vec![u32::MAX; count];
        let mut longest = vec![PIXEL; count];
        let mut near = vec![PIXEL; count];
        let neighbours = [1, width, width + 1, width.saturating_sub(1), 2, 2 * width];
        for at in 0..count {
            let limit = (count - at).min(MAX_LENGTH);
            // A copy that started one pixel earlier still works here, one pixel shorter.
            let carried = |found: &[Step]| match at.checked_sub(1).map(|last| found[last]) {
                Some(step) if step.length() > 2 => Step::copy(step.length() - 1, step.distance()),
                _ => PIXEL,
            };
            let mut best = carried(&near);
            if best.length() < NICE_LENGTH {
                for distance in neighbours {
                    if distance == 0 || distance > at || distance == best.distance() {
                        continue;
                    }
                    let length = same_length(pixels, at - distance, at, limit);
                    if length > best.length() || (length > 1 && best.distance() == 0) {
                        best = Step::copy(length, distance);
                    }
                }
            }
            near[at] = best;
            let carry = carried(&longest);
            if carry.length() > best.length() {
                best = carry;
            }
            if limit >= 2 {
                let key = (u64::from(pixels[at]) << 32 | u64::from(pixels[at + 1])).wrapping_mul(0x9e37_79b9_7f4a_7c15) >> (64 - bits);
                let mut from = newest[key as usize];
                older[at] = from;
                newest[key as usize] = at as u32;
                let mut left = effort;
                while left > 0 && from != u32::MAX && best.length() < NICE_LENGTH.min(limit) {
                    let start = from as usize;
                    if at - start > WINDOW {
                        break;
                    }
                    let reach = best.length();
                    if pixels[start + reach] == pixels[at + reach] && pixels[start] == pixels[at] {
                        let length = same_length(pixels, start, at, limit);
                        if length > reach {
                            best = Step::copy(length, at - start);
                        }
                    }
                    from = older[start];
                    left -= 1;
                }
            }
            longest[at] = best;
        }
        Matches { longest, near }
    }

    /// Takes the longest copy everywhere, unless waiting one pixel gives a longer one. Copies from far away take many bits;
    /// `near` leaves them out.
    pub fn greedy(&self, near: bool) -> Vec<Step> {
        let mut steps = Vec::new();
        let mut at = 0;
        let copies = if near { &self.near } else { &self.longest };
        while at < copies.len() {
            let found = copies[at];
            let useful = found.length() >= 3 || (found.length() == 2 && self.near[at].length() == 2);
            let waits = copies.get(at + 1).is_some_and(|next| next.length() > found.length() + 1);
            let step = if useful && !waits { found } else { PIXEL };
            at += step.length();
            steps.push(step);
        }
        steps
    }

    /// Finds the steps that together take the fewest bits, given what each pixel by itself, each length and each distance take.
    pub fn cheapest(&self, pixel_costs: &[f32], length_costs: &[f32], distance_cost: impl Fn(usize) -> f32) -> Vec<Step> {
        let count = self.longest.len();
        let mut total = vec![f32::INFINITY; count + 1];
        let mut arrived = vec![PIXEL; count + 1];
        total[0] = 0.0;
        let mut at = 0;
        while at < count {
            let here = total[at];
            let single = here + pixel_costs[at];
            if single < total[at + 1] {
                total[at + 1] = single;
                arrived[at + 1] = PIXEL;
            }
            for (index, step) in [self.longest[at], self.near[at]].into_iter().enumerate() {
                if step.length() < 2 || (index == 1 && step == self.longest[at]) {
                    continue;
                }
                let base = here + distance_cost(step.distance());
                let full = step.length();
                // Of very long copies only the whole one is worth trying.
                let shortest = if full >= NICE_LENGTH { full } else { 2 };
                for length in shortest..=full {
                    let cost = base + length_costs[length];
                    if cost < total[at + length] {
                        total[at + length] = cost;
                        arrived[at + length] = Step::copy(length, step.distance());
                    }
                }
            }
            at += 1;
        }
        let mut steps = Vec::new();
        while at > 0 {
            steps.push(arrived[at]);
            at -= arrived[at].length();
        }
        steps.reverse();
        steps
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distance_codes_lead_back_to_the_same_distance() {
        for width in [1, 2, 3, 7, 8, 9, 15, 16, 17, 100] {
            let distances = Distances::new(width);
            for distance in 1..width * 9 + 20 {
                let code = distances.code(distance) as usize;
                let back = match NEAR_OFFSETS.get(code - 1) {
                    Some(&(left, up)) => (isize::from(left) + isize::from(up) * width as isize).max(1) as usize,
                    None => code - NEAR,
                };
                assert_eq!(back, distance, "width {width}");
            }
        }
        assert_eq!([1, 100, 101, 99, 93].map(|distance| Distances::new(100).code(distance)), [2, 1, 3, 4, 119 - 40 + 1]);
    }

    #[test]
    fn copies_repeat_earlier_pixels() {
        let pixels: Vec<u32> = (0..600).map(|at: u32| if at % 97 < 40 { at % 5 } else { at / 60 }).collect();
        let found = Matches::find(&pixels, 30, 32);
        for (steps, most) in [(found.greedy(false), 150), (found.greedy(true), 250), (found.cheapest(&[8.0; 600], &[4.0; 600], |_| 6.0), 150)] {
            let mut built: Vec<u32> = Vec::new();
            for step in &steps {
                for _ in 0..step.length() {
                    let at = built.len();
                    built.push(if step.distance() == 0 { pixels[at] } else { built[at - step.distance()] });
                }
            }
            assert_eq!(built, pixels);
            assert!(steps.len() < most, "{}", steps.len());
        }
    }
}
