//! Plain section drawings in the combined master grid DXF.
//!
//! Each drawing is cut in a Worker of its own, so a finished drawing travels to the Worker that
//! lays out the grid as a compact 2D "grid cell": its frame, depth and geometry layers (cut loops,
//! visible, hidden and hatch lines, and each layer's colour). Space labels, dimensions and
//! diagnostics stay behind, since the grid draws none of them. [`section_grid_sheet`] then
//! places it like a clash section.

use crate::clash_dxf::{ClashDxfMeta, ClashSectionSheet};
use crate::{Drawing, Frame, Layer, Loop, Segment};
use glam::{DVec2, DVec3};

const MAGIC: &[u8; 4] = b"GSC2";

/// Encodes the drawing's frame, depth and geometry layers as a grid cell.
pub fn encode_grid_cell(drawing: &Drawing) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    for v in [
        drawing.frame.origin,
        drawing.frame.look,
        drawing.frame.right,
        drawing.frame.up,
    ] {
        put_f64(&mut out, v.x);
        put_f64(&mut out, v.y);
        put_f64(&mut out, v.z);
    }
    put_f64(&mut out, drawing.depth.unwrap_or(f64::NAN));
    put_u32(&mut out, drawing.layers.len() as u32);
    for layer in &drawing.layers {
        put_u32(&mut out, layer.name.len() as u32);
        out.extend_from_slice(layer.name.as_bytes());
        match layer.colour {
            Some(rgb) => {
                out.push(1);
                out.extend_from_slice(&rgb);
            }
            None => out.push(0),
        }
        put_u32(&mut out, layer.loops.len() as u32);
        for ring in &layer.loops {
            out.push(u8::from(ring.closed));
            put_u32(&mut out, ring.points.len() as u32);
            for p in &ring.points {
                put_f64(&mut out, p.x);
                put_f64(&mut out, p.y);
            }
        }
        for segments in [&layer.visible, &layer.hidden, &layer.hatch] {
            put_u32(&mut out, segments.len() as u32);
            for seg in segments {
                put_f64(&mut out, seg.a.x);
                put_f64(&mut out, seg.a.y);
                put_f64(&mut out, seg.b.x);
                put_f64(&mut out, seg.b.y);
            }
        }
    }
    out
}

/// Decodes [`encode_grid_cell`]'s bytes. `None` for anything malformed; never panics, and never
/// allocates more than the bytes could hold.
pub fn decode_grid_cell(bytes: &[u8]) -> Option<Drawing> {
    let mut r = Reader { bytes };
    if r.take(4)? != MAGIC {
        return None;
    }
    let mut vec3 = || -> Option<DVec3> { Some(DVec3::new(r.f64()?, r.f64()?, r.f64()?)) };
    let frame = Frame {
        origin: vec3()?,
        look: vec3()?,
        right: vec3()?,
        up: vec3()?,
    };
    let depth = r.f64()?;
    let layer_count = r.count(4)?;
    let mut layers = Vec::with_capacity(layer_count);
    for _ in 0..layer_count {
        let name_len = r.count(1)?;
        let name = String::from_utf8(r.take(name_len)?.to_vec()).ok()?;
        let colour = match r.take(1)?[0] {
            0 => None,
            1 => Some(<[u8; 3]>::try_from(r.take(3)?).ok()?),
            _ => return None,
        };
        let loop_count = r.count(5)?;
        let mut loops = Vec::with_capacity(loop_count);
        for _ in 0..loop_count {
            let closed = r.take(1)?[0] != 0;
            let n = r.count(16)?;
            let mut points = Vec::with_capacity(n);
            for _ in 0..n {
                points.push(DVec2::new(r.f64()?, r.f64()?));
            }
            loops.push(Loop { points, closed });
        }
        let mut lists: [Vec<Segment>; 3] = Default::default();
        for list in &mut lists {
            let n = r.count(32)?;
            list.reserve_exact(n);
            for _ in 0..n {
                let a = DVec2::new(r.f64()?, r.f64()?);
                let b = DVec2::new(r.f64()?, r.f64()?);
                list.push(Segment { a, b });
            }
        }
        let [visible, hidden, hatch] = lists;
        layers.push(Layer {
            name,
            loops,
            visible,
            hidden,
            hatch,
            colour,
        });
    }
    if !r.bytes.is_empty() {
        return None;
    }
    Some(Drawing {
        frame,
        depth: (!depth.is_nan()).then_some(depth),
        layers,
        spaces: Vec::new(),
        dimensions: None,
        diagnostics: Vec::new(),
    })
}

/// A section drawing as a master grid sheet: moved so its lower-left corner is `(0, 0)`, with
/// the cut's origin (the alignment axis for a PK section) marked as the axis line, and `title`
/// written over the cell. The cell widens to keep the axis inside its frame.
pub fn section_grid_sheet(
    drawing: &Drawing,
    pk_m: f64,
    pk_label: impl Into<String>,
    title: impl Into<String>,
) -> ClashSectionSheet {
    let axis = drawing.frame.project(drawing.frame.origin);
    let axis = axis.is_finite().then_some(axis);
    let mut low = DVec2::splat(f64::INFINITY);
    let mut high = DVec2::splat(f64::NEG_INFINITY);
    if let Some((lo, hi)) = drawing.bounds_2d() {
        low = lo;
        high = hi;
        if let Some(axis) = axis {
            low.x = low.x.min(axis.x);
            high.x = high.x.max(axis.x);
        }
    }
    let (offset, width_m, height_m) = if low.x <= high.x && low.y <= high.y {
        (low, high.x - low.x, high.y - low.y)
    } else {
        (DVec2::ZERO, 0.0, 0.0)
    };
    let mut moved = drawing.translated(-offset);
    moved.spaces = Vec::new();
    moved.dimensions = None;
    moved.diagnostics = Vec::new();
    ClashSectionSheet {
        meta: ClashDxfMeta {
            model_id: String::new(),
            pk_m,
            pk_label: pk_label.into(),
            frame: drawing.frame,
            norm_offset: offset,
            s_min: 0.0,
            s_max: drawing.depth.unwrap_or(0.0),
            annotations: Vec::new(),
            exported_at_ms: None,
            placements: Vec::new(),
        },
        drawing: moved,
        blocks_a: Vec::new(),
        markers: Vec::new(),
        // Only drawn for a drawing with geometry: an empty cell has no extent to place it in.
        alignment_axis_x: axis
            .filter(|_| width_m > 0.0 || height_m > 0.0)
            .map(|a| a.x - offset.x),
        width_m,
        height_m,
        grid_title: Some(title.into()),
    }
}

fn put_f64(out: &mut Vec<u8>, v: f64) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn put_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

struct Reader<'a> {
    bytes: &'a [u8],
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        if self.bytes.len() < n {
            return None;
        }
        let (head, tail) = self.bytes.split_at(n);
        self.bytes = tail;
        Some(head)
    }

    fn f64(&mut self) -> Option<f64> {
        Some(f64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    /// A count of items at least `min_item_bytes` long each, rejected when the rest of the
    /// input could not hold that many, so a hostile count never reserves memory.
    fn count(&mut self, min_item_bytes: usize) -> Option<usize> {
        let n = self.u32()? as usize;
        (n.checked_mul(min_item_bytes)? <= self.bytes.len()).then_some(n)
    }
}
