//! Rounds SVG coordinates to a fixed number of decimals.
//!
//! Relative path commands add up: rounding each one on its own lets the error grow with every
//! segment. The path writer therefore tracks both the exact pen position and the position the
//! rounded output has reached, and emits the difference. The drift never exceeds half a unit
//! in the last kept decimal, however long the path is.

const MAX_UNITS: f64 = 1e15;
const MAX_EXTRA_DECIMALS: u32 = 6;

/// Attributes holding user-space coordinates. Opacities, gradient offsets and transforms are left
/// alone: they are ratios or factors, where the same rounding would be clearly visible.
const COORDINATE_ATTRIBUTES: &[&str] = &[
    "cx", "cy", "dx", "dy", "height", "r", "rx", "ry", "stroke-dasharray", "stroke-dashoffset", "stroke-width", "width",
    "x", "x1", "x2", "y", "y1", "y2",
];

const COORDINATE_ELEMENTS: &[&str] = &[
    "circle", "ellipse", "g", "image", "line", "path", "polygon", "polyline", "rect", "text", "tspan", "use",
];

/// Returns the shortened attribute value, or `None` when it should stay as it is.
pub fn round_attribute(element: &str, name: &str, value: &str, decimals: u32) -> Option<String> {
    if !COORDINATE_ELEMENTS.contains(&element) {
        return None;
    }
    let rounded = match name {
        "d" => round_path(value, decimals)?,
        "points" => round_numbers(value, decimals, true)?,
        _ if COORDINATE_ATTRIBUTES.contains(&name) => round_numbers(value, decimals, false)?,
        _ => return None,
    };
    (rounded.len() < value.len()).then_some(rounded)
}

/// Extra decimals for tiny coordinate systems, so an icon drawn in a 1×1 view box keeps its shape.
fn extra_decimals(view_box: &str) -> u32 {
    let mut scanner = Scanner::new(view_box);
    let mut values = [0.0f64; 4];
    for slot in &mut values {
        match scanner.number() {
            Some(v) => *slot = v,
            None => return 0,
        }
    }
    let mut size = values[2].max(values[3]);
    let mut extra = 0;
    while size > 0.0 && size < 10.0 && extra < 4 {
        size *= 10.0;
        extra += 1;
    }
    extra
}

/// How much a `transform` attribute enlarges what it applies to.
fn transform_scale(transform: &str) -> f64 {
    transform.split(')').fold(1.0, |total, call| {
        let Some((name, arguments)) = call.split_once('(') else { return total };
        let mut scanner = Scanner::new(arguments);
        let v: Vec<f64> = core::iter::from_fn(|| scanner.number()).collect();
        total
            * match (name.trim_matches(|c: char| c == ',' || c.is_whitespace()), v.as_slice()) {
                ("scale", [x]) => x.abs(),
                ("scale", [x, y]) => x.abs().max(y.abs()),
                ("matrix", [a, b, c, d, _, _]) => a.hypot(*b).max(c.hypot(*d)),
                _ => 1.0,
            }
    })
}

/// Finds how many extra decimals the smallest coordinate system in the document needs.
///
/// One number covers the whole file: `use` can draw any element inside any other coordinate system.
#[derive(Default)]
pub struct PrecisionScan {
    /// Enlargement of each open element, including its ancestors.
    open: Vec<f64>,
    largest: f64,
    largest_use: f64,
    view_box_extra: u32,
}

impl PrecisionScan {
    pub fn start(&mut self, element: &str, attrs: &[(&str, String)], self_closing: bool) {
        let mut scale = self.open.last().copied().unwrap_or(1.0);
        for (name, value) in attrs {
            match *name {
                "transform" => scale *= transform_scale(value),
                "viewBox" => self.view_box_extra = self.view_box_extra.max(extra_decimals(value)),
                _ => {}
            }
        }
        let largest = if element == "use" { &mut self.largest_use } else { &mut self.largest };
        *largest = largest.max(scale);
        if !self_closing {
            self.open.push(scale);
        }
    }

    pub fn end(&mut self) {
        self.open.pop();
    }

    pub fn extra(&self) -> u32 {
        let mut scale = self.largest.max(1.0) * self.largest_use.max(1.0);
        let mut extra = self.view_box_extra;
        // Doubling a rounding error is still invisible, and icons are often scaled slightly.
        while scale > 2.0 && extra < MAX_EXTRA_DECIMALS {
            scale /= 10.0;
            extra += 1;
        }
        extra
    }
}

struct Scanner<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Scanner<'a> {
    fn new(text: &'a str) -> Self {
        Scanner { bytes: text.as_bytes(), pos: 0 }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_separators(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r' | 0x0c | b',')) {
            self.pos += 1;
        }
    }

    fn at_end(&mut self) -> bool {
        self.skip_separators();
        self.pos >= self.bytes.len()
    }

    fn digits(&mut self) -> usize {
        let start = self.pos;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.pos += 1;
        }
        self.pos - start
    }

    fn number(&mut self) -> Option<f64> {
        self.skip_separators();
        let start = self.pos;
        if matches!(self.peek(), Some(b'+' | b'-')) {
            self.pos += 1;
        }
        let mut count = self.digits();
        if self.peek() == Some(b'.') {
            self.pos += 1;
            count += self.digits();
        }
        if count == 0 {
            return None;
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            let before_exponent = self.pos;
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if self.digits() == 0 {
                self.pos = before_exponent; // `e` starts something else, such as an `em` unit
            }
        }
        let text = core::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
        text.parse::<f64>().ok().filter(|v| v.is_finite())
    }

    /// Arc flags are single characters and may be written without separators (`a1 1 0 01.5.5`).
    fn flag(&mut self) -> Option<bool> {
        self.skip_separators();
        let flag = match self.peek()? {
            b'0' => false,
            b'1' => true,
            _ => return None,
        };
        self.pos += 1;
        Some(flag)
    }
}

/// Joins numbers with the fewest separators the SVG grammar allows.
struct NumberWriter {
    out: String,
    after_number: bool,
    last_has_point: bool,
    decimals: u32,
}

impl NumberWriter {
    fn new(capacity: usize, decimals: u32) -> Self {
        NumberWriter { out: String::with_capacity(capacity), after_number: false, last_has_point: false, decimals }
    }

    fn command(&mut self, letter: u8) {
        self.out.push(letter as char);
        self.after_number = false;
    }

    fn units(&mut self, units: i64) {
        let scale = 10i64.pow(self.decimals);
        let magnitude = units.unsigned_abs();
        let whole = magnitude / scale as u64;
        let fraction = magnitude % scale as u64;
        let mut text = String::new();
        if units < 0 {
            text.push('-');
        }
        if whole > 0 || fraction == 0 {
            text.push_str(&whole.to_string());
        }
        if fraction > 0 {
            let digits = format!("{fraction:0width$}", width = self.decimals as usize);
            text.push('.');
            text.push_str(digits.trim_end_matches('0'));
        }
        let joins = text.starts_with('-') || (text.starts_with('.') && self.last_has_point);
        if self.after_number && !joins {
            self.out.push(' ');
        }
        self.after_number = true;
        self.last_has_point = fraction > 0;
        self.out.push_str(&text);
    }

    fn flag(&mut self, on: bool) {
        if self.after_number {
            self.out.push(' ');
        }
        self.out.push(if on { '1' } else { '0' });
        self.after_number = true;
        self.last_has_point = false;
    }
}

fn to_units(value: f64, scale: f64) -> Option<i64> {
    let units = (value * scale).round();
    (units.abs() < MAX_UNITS).then_some(units as i64)
}

/// `allow_zero` is false for lengths: a small radius or stroke must not disappear.
fn round_numbers(value: &str, decimals: u32, allow_zero: bool) -> Option<String> {
    let scale = 10f64.powi(decimals as i32);
    let mut scanner = Scanner::new(value);
    let mut writer = NumberWriter::new(value.len(), decimals);
    while !scanner.at_end() {
        let number = scanner.number()?; // units such as `%` or `em` end up here and keep the value untouched
        let units = to_units(number, scale)?;
        if units == 0 && number != 0.0 && !allow_zero {
            return None;
        }
        writer.units(units);
    }
    writer.after_number.then_some(writer.out)
}

#[derive(Clone, Copy, Default)]
struct Pen {
    exact: [f64; 2],
    written: [i64; 2],
}

struct PathWriter {
    numbers: NumberWriter,
    scale: f64,
    pen: Pen,
}

impl PathWriter {
    /// Writes one coordinate and returns its exact absolute value and the position the output reached.
    fn coordinate(&mut self, axis: usize, value: f64, relative: bool) -> Option<(f64, i64)> {
        let (exact, reached, units) = if relative {
            let exact = self.pen.exact[axis] + value;
            let reached = to_units(exact, self.scale)?;
            (exact, reached, reached - self.pen.written[axis])
        } else {
            let reached = to_units(value, self.scale)?;
            (value, reached, reached)
        };
        self.numbers.units(units);
        Some((exact, reached))
    }

    fn pair(&mut self, scanner: &mut Scanner, relative: bool) -> Option<Pen> {
        let x = scanner.number()?;
        let y = scanner.number()?;
        let (exact_x, written_x) = self.coordinate(0, x, relative)?;
        let (exact_y, written_y) = self.coordinate(1, y, relative)?;
        Some(Pen { exact: [exact_x, exact_y], written: [written_x, written_y] })
    }
}

fn round_path(value: &str, decimals: u32) -> Option<String> {
    let scale = 10f64.powi(decimals as i32);
    let mut scanner = Scanner::new(value);
    let mut writer = PathWriter { numbers: NumberWriter::new(value.len(), decimals), scale, pen: Pen::default() };
    let mut start = Pen::default();
    let mut command = 0u8;
    let mut written_command = 0u8;

    while !scanner.at_end() {
        let next = scanner.peek()?;
        if next.is_ascii_alphabetic() {
            if command == 0 && !matches!(next, b'M' | b'm') {
                return None;
            }
            command = next;
            scanner.pos += 1;
        } else {
            command = match command {
                0 | b'Z' | b'z' => return None,
                b'M' => b'L',
                b'm' => b'l',
                repeated => repeated,
            };
        }

        let relative = command.is_ascii_lowercase();
        let kind = command.to_ascii_uppercase();
        if command != written_command || matches!(kind, b'M' | b'Z') {
            writer.numbers.command(command);
            written_command = command;
        }
        match kind {
            b'M' => {
                writer.pen = writer.pair(&mut scanner, relative)?;
                start = writer.pen;
            }
            b'L' | b'T' => writer.pen = writer.pair(&mut scanner, relative)?,
            b'S' | b'Q' => {
                writer.pair(&mut scanner, relative)?;
                writer.pen = writer.pair(&mut scanner, relative)?;
            }
            b'C' => {
                writer.pair(&mut scanner, relative)?;
                writer.pair(&mut scanner, relative)?;
                writer.pen = writer.pair(&mut scanner, relative)?;
            }
            b'H' | b'V' => {
                let axis = usize::from(kind == b'V');
                let target = scanner.number()?;
                let (exact, written) = writer.coordinate(axis, target, relative)?;
                writer.pen.exact[axis] = exact;
                writer.pen.written[axis] = written;
            }
            b'A' => {
                for _ in 0..2 {
                    let radius = scanner.number()?;
                    let units = to_units(radius, scale)?;
                    if units == 0 && radius != 0.0 {
                        return None; // a zero radius would turn the arc into a straight line
                    }
                    writer.numbers.units(units);
                }
                let rotation = scanner.number()?;
                writer.numbers.units(to_units(rotation, scale)?);
                let large_arc = scanner.flag()?;
                writer.numbers.flag(large_arc);
                let sweep = scanner.flag()?;
                writer.numbers.flag(sweep);
                writer.pen = writer.pair(&mut scanner, relative)?;
            }
            b'Z' => writer.pen = start,
            _ => return None,
        }
    }
    (command != 0).then_some(writer.numbers.out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(d: &str, decimals: u32) -> String {
        round_path(d, decimals).unwrap_or_else(|| panic!("cannot round {d}"))
    }

    #[test]
    fn rounds_absolute_and_relative_commands() {
        assert_eq!(path("M10.1234 20.5678L30.00001,40", 2), "M10.12 20.57L30 40");
        assert_eq!(path("M 0 0 H 10.456 V -3.999 Z", 1), "M0 0H10.5V-4Z");
        assert_eq!(path("M0 0C1.111 2.222 3.333 4.444 5.555 6.666", 1), "M0 0C1.1 2.2 3.3 4.4 5.6 6.7");
        assert_eq!(path("m1.26 1.26 1 1 1 1", 1), "m1.3 1.3l1 1 1 1");
    }

    #[test]
    fn relative_errors_do_not_accumulate() {
        let segments = 3000;
        let source = format!("M0 0{}", "l0.333 0.004".repeat(segments));
        let rounded = path(&source, 1);
        let mut scanner = Scanner::new(&rounded[rounded.find('l').unwrap() + 1..]);
        let (mut x, mut y) = (0.0, 0.0);
        for _ in 0..segments {
            x += scanner.number().unwrap();
            y += scanner.number().unwrap();
        }
        assert!(scanner.at_end());
        assert!((x - 0.333 * segments as f64).abs() <= 0.051, "{x}");
        assert!((y - 0.004 * segments as f64).abs() <= 0.051, "{y}");
    }

    #[test]
    fn close_path_returns_to_the_rounded_start() {
        // After z the pen is back at the start (0.04, 0); the next relative move must account for its rounding.
        assert_eq!(path("M0.04 0h1v1zm0.04 0h1", 1), "M0 0h1v1zm.1 0h1");
    }

    #[test]
    fn reads_compact_notation() {
        assert_eq!(path("M10-20.5.5.25", 2), "M10-20.5L.5.25");
        assert_eq!(path("M0 0a1 1 0 01.5.5", 1), "M0 0a1 1 0 0 1 .5.5");
        assert_eq!(path("M1e1 2E-1", 1), "M10 .2");
    }

    #[test]
    fn leaves_invalid_or_destructive_paths_alone() {
        for bad in ["", "L1 1", "M1", "M0 0 X1", "M0 0z1 1", "M0 0A1 1 0 2 0 1 1", "M1e300 0"] {
            assert_eq!(round_path(bad, 2), None, "{bad}");
        }
        assert_eq!(round_path("M0 0A.001 .001 0 0 0 1 1", 1), None);
    }

    #[test]
    fn attributes_only_change_when_shorter_and_safe() {
        assert_eq!(round_attribute("circle", "cx", "10.12345", 2).as_deref(), Some("10.12"));
        assert_eq!(round_attribute("polygon", "points", "0,0 10.55555,20.44444", 1).as_deref(), Some("0 0 10.6 20.4"));
        for (element, name, value) in [
            ("circle", "cx", "10"),
            ("circle", "r", "0.0004"),
            ("rect", "width", "33.33333%"),
            ("rect", "opacity", "0.12345"),
            ("path", "transform", "scale(0.12345)"),
            ("linearGradient", "x1", "0.12345"),
        ] {
            assert_eq!(round_attribute(element, name, value, 2), None, "{element} {name}");
        }
    }

    #[test]
    fn measures_how_much_transforms_enlarge() {
        for (transform, expected) in [
            ("translate(500 500) rotate(45)", 1.0),
            ("scale(4)", 4.0),
            ("scale(-1, 30), scale(2)", 60.0),
            ("matrix(0 5 -5 0 100 100)", 5.0),
            ("scale(", 1.0),
        ] {
            assert!((transform_scale(transform) - expected).abs() < 1e-9, "{transform}");
        }
    }

    #[test]
    fn tiny_view_boxes_keep_more_decimals() {
        assert_eq!(extra_decimals("0 0 24 24"), 0);
        assert_eq!(extra_decimals("0 0 1 1"), 1);
        assert_eq!(extra_decimals("0,0,0.05,0.02"), 3);
        assert_eq!(extra_decimals("bad"), 0);
    }
}
