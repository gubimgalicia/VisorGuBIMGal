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

/// The colour index nearest to `rgb`. Never 7 or 255, which CAD shows as white or black
/// depending on the background, so a coloured layer always keeps a colour of its own.
pub fn nearest_aci(rgb: [u8; 3]) -> u8 {
    let mut best = (u32::MAX, 1u8);
    for index in (1..=254u8).filter(|index| *index != 7) {
        let candidate = aci_rgb(index);
        let distance: u32 = rgb
            .iter()
            .zip(candidate)
            .map(|(a, b)| {
                let d = i32::from(*a) - i32::from(b);
                (d * d) as u32
            })
            .sum();
        if distance < best.0 {
            best = (distance, index);
        }
    }
    best.1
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
}
