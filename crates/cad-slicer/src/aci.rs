//! AutoCAD Colour Index: DXF R12 has no true colour, so a layer coloured by property takes the
//! index whose standard RGB is nearest.

/// RGB of an index in the standard palette. Indices 10 to 249 are 24 hues in 15° steps, each
/// in five shades, full and pastel; 250 to 255 are greys.
fn aci_rgb(index: u8) -> [u8; 3] {
    match index {
        1 => [255, 0, 0],
        2 => [255, 255, 0],
        3 => [0, 255, 0],
        4 => [0, 255, 255],
        5 => [0, 0, 255],
        6 => [255, 0, 255],
        8 => [128, 128, 128],
        9 => [192, 192, 192],
        10..=249 => {
            let hue = u32::from(index - 10) / 10;
            let shade = u32::from(index - 10) % 10;
            let full = hue_rgb(hue);
            let pastel = shade % 2 == 1;
            let value = [1.0, 0.65, 0.5, 0.3, 0.15][(shade / 2) as usize];
            full.map(|c| {
                let c = f64::from(c);
                let c = if pastel { 127.5 + c / 2.0 } else { c };
                (c * value).floor() as u8
            })
        }
        250 => [51, 51, 51],
        251 => [80, 80, 80],
        252 => [105, 105, 105],
        253 => [130, 130, 130],
        254 => [190, 190, 190],
        // 7 and 255: white, or black on a light background.
        _ => [255, 255, 255],
    }
}

/// Full-saturation colour of hue `step` (0 to 23, 15° each).
fn hue_rgb(step: u32) -> [u8; 3] {
    let degrees = f64::from(step) * 15.0;
    let sector = (degrees / 60.0).floor() as u32;
    let fraction = degrees / 60.0 - f64::from(sector);
    let rise = (255.0 * fraction).floor() as u8;
    let fall = (255.0 * (1.0 - fraction)).floor() as u8;
    match sector {
        0 => [255, rise, 0],
        1 => [fall, 255, 0],
        2 => [0, 255, rise],
        3 => [0, fall, 255],
        4 => [rise, 0, 255],
        _ => [255, 0, fall],
    }
}

/// Hands each colour an index of its own while any is free, so two colours that round to the
/// same index still look different in CAD. Each takes the nearest index nobody has; the same
/// colour always gets the same one. Once every index is taken, colours share the nearest.
#[derive(Debug, Default)]
pub(crate) struct AciPicker {
    used: std::collections::BTreeSet<u8>,
    given: std::collections::HashMap<[u8; 3], u8>,
}

impl AciPicker {
    /// `reserved`: indices the file's own layers already mean something by, such as 8 for
    /// hidden lines.
    pub(crate) fn new(reserved: &[u8]) -> Self {
        Self { used: reserved.iter().copied().collect(), given: Default::default() }
    }

    pub(crate) fn pick(&mut self, rgb: [u8; 3]) -> u8 {
        if let Some(index) = self.given.get(&rgb) {
            return *index;
        }
        let index = nearest_among(rgb, |index| !self.used.contains(&index))
            .unwrap_or_else(|| nearest_aci(rgb));
        self.used.insert(index);
        self.given.insert(rgb, index);
        index
    }
}

/// The colour index nearest to `rgb`. Never 7 or 255, which CAD shows as white or black
/// depending on the background, so a coloured layer always keeps a colour of its own.
pub fn nearest_aci(rgb: [u8; 3]) -> u8 {
    nearest_among(rgb, |_| true).unwrap_or(1)
}

fn nearest_among(rgb: [u8; 3], allowed: impl Fn(u8) -> bool) -> Option<u8> {
    let mut best: Option<(u32, u8)> = None;
    for index in (1..=254u8).filter(|index| *index != 7 && allowed(*index)) {
        let candidate = aci_rgb(index);
        let distance: u32 = rgb
            .iter()
            .zip(candidate)
            .map(|(a, b)| {
                let d = i32::from(*a) - i32::from(b);
                (d * d) as u32
            })
            .sum();
        if best.is_none_or(|(d, _)| distance < d) {
            best = Some((distance, index));
        }
    }
    best.map(|(_, index)| index)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_standard_palette_samples() {
        assert_eq!(aci_rgb(10), [255, 0, 0]);
        assert_eq!(aci_rgb(11), [255, 127, 127]);
        assert_eq!(aci_rgb(12), [165, 0, 0]);
        assert_eq!(aci_rgb(20), [255, 63, 0]);
        assert_eq!(aci_rgb(30), [255, 127, 0]);
        assert_eq!(aci_rgb(50), [255, 255, 0]);
        assert_eq!(aci_rgb(130), [0, 255, 255]);
        assert_eq!(aci_rgb(170), [0, 0, 255]);
    }

    #[test]
    fn picks_exact_and_nearby_indices() {
        assert_eq!(nearest_aci([255, 0, 0]), 1);
        assert_eq!(nearest_aci([0, 0, 255]), 5);
        assert_eq!(aci_rgb(nearest_aci([249, 115, 22])), aci_rgb(nearest_aci([250, 112, 20])));
        // A slate grey lands on a grey, never on the background-dependent 7.
        let grey = nearest_aci([100, 116, 139]);
        assert_ne!(grey, 7);
        assert_ne!(nearest_aci([255, 255, 255]), 7);
        assert_ne!(nearest_aci([0, 0, 0]), 7);
    }

    #[test]
    fn the_picker_keeps_close_colours_apart_and_the_same_colour_together() {
        let mut picker = AciPicker::new(&[8]);
        let dark_blue = picker.pick([0, 0, 250]);
        let darker_blue = picker.pick([0, 0, 240]);
        assert_eq!(dark_blue, 5);
        assert_ne!(darker_blue, dark_blue, "both round to 5, yet they get two indices");
        assert_eq!(picker.pick([0, 0, 250]), dark_blue);
        // The reserved hidden-line grey is never handed out.
        assert_ne!(picker.pick([128, 128, 128]), 8);
    }

    #[test]
    fn once_every_index_is_taken_colours_share_the_nearest() {
        let mut picker = AciPicker::new(&[]);
        let mut seen = std::collections::BTreeSet::new();
        for i in 0..300u32 {
            let index = picker.pick([(i * 7 % 256) as u8, (i * 13 % 256) as u8, (i * 29 % 256) as u8]);
            assert_ne!(index, 7);
            seen.insert(index);
        }
        assert_eq!(seen.len(), 253, "every index but 7 and 255 is used before any repeats");
    }
}
