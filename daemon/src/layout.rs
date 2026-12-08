//! Geometry on the landscape canvas (x along the bar, y across it).

/// Pixels between neighbouring buttons.
pub const GAP: i32 = 12;
/// Vertical inset of a button's visible background (matches tiny-dfr: y=1..59, h=58 on 60px bar).
pub const MARGIN_Y: i32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Rect {
        Rect { x, y, w, h }
    }

    pub fn is_empty(&self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x as f64
            && x < (self.x + self.w) as f64
            && y >= self.y as f64
            && y < (self.y + self.h) as f64
    }

    pub fn union(&self, other: &Rect) -> Rect {
        if self.is_empty() {
            return *other;
        }
        if other.is_empty() {
            return *self;
        }
        let x0 = self.x.min(other.x);
        let y0 = self.y.min(other.y);
        let x1 = (self.x + self.w).max(other.x + other.w);
        let y1 = (self.y + self.h).max(other.y + other.h);
        Rect::new(x0, y0, x1 - x0, y1 - y0)
    }

    pub fn intersect(&self, other: &Rect) -> Rect {
        let x0 = self.x.max(other.x);
        let y0 = self.y.max(other.y);
        let x1 = (self.x + self.w).min(other.x + other.w);
        let y1 = (self.y + self.h).min(other.y + other.h);
        Rect::new(x0, y0, (x1 - x0).max(0), (y1 - y0).max(0))
    }

    pub fn offset(&self, dx: i32, dy: i32) -> Rect {
        Rect::new(self.x + dx, self.y + dy, self.w, self.h)
    }
}

/// Splits `width` pixels into one span `(x, w)` per button, sized by its width
/// units, with `gap` pixels between buttons. Spans are whole pixels and the
/// last one ends exactly at `width`.
pub fn spans(units: &[u32], width: i32, gap: i32) -> Vec<(i32, i32)> {
    let n = units.len() as i32;
    let total: u32 = units.iter().sum();
    if n == 0 || total == 0 {
        return Vec::new();
    }
    let avail = (width - gap * (n - 1)).max(0) as f64;
    let unit = avail / total as f64;
    let mut done = 0u32;
    units
        .iter()
        .enumerate()
        .map(|(i, &u)| {
            let start = (done as f64 * unit).round() as i32 + gap * i as i32;
            done += u;
            let end = (done as f64 * unit).round() as i32 + gap * i as i32;
            (start, end - start)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spans_fill_width_with_gaps() {
        let s = spans(&[1, 6, 1, 1], 2008, GAP);
        assert_eq!(s.len(), 4);
        assert_eq!(s[0].0, 0);
        let last = s.last().unwrap();
        assert_eq!(last.0 + last.1, 2008);
        for pair in s.windows(2) {
            assert_eq!(pair[1].0 - (pair[0].0 + pair[0].1), GAP);
        }
        // The 6-unit slot is about six times as wide as a 1-unit button.
        assert!((s[1].1 as f64 / s[0].1 as f64 - 6.0).abs() < 0.1);
    }

    #[test]
    fn rect_helpers() {
        let a = Rect::new(0, 0, 10, 10);
        let b = Rect::new(5, 5, 10, 10);
        assert_eq!(a.union(&b), Rect::new(0, 0, 15, 15));
        assert_eq!(a.intersect(&b), Rect::new(5, 5, 5, 5));
        assert!(a.intersect(&Rect::new(20, 0, 5, 5)).is_empty());
        assert!(a.contains(9.5, 0.0));
        assert!(!a.contains(10.0, 0.0));
        assert_eq!(Rect::default().union(&b), b);
    }
}
