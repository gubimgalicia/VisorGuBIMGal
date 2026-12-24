//! Flat little-endian binary wire packing for `WireBatch` and `ElementShape` (E8).
//!
//! Used by the native desktop host to transfer geometry across `WebView2 SharedBuffer` (and to
//! persist batches in the local disk cache) without JSON encoding or per-array IPC chatter.
//!
//! The `WireBatch` layout mirrors `src/infrastructure/kernel/geometryCache.ts` (`CACHE_FORMAT = 2`):
//! - 120-byte batch header:
//!   - `0..24`:   `origin` (`3 × f64`)
//!   - `24..48`:  `box` (`min[3], max[3]` as `6 × f32`)
//!   - `48..72`:  `quantBox` (`min[3], max[3]` as `6 × f32`, zeros when absent)
//!   - `72..76`:  `flags` (`u32`: bit 0 = Q16, bit 1 = HasQuantBox, bit 2 = IndicesU16)
//!   - `76..88`:  `sequence`, `processedElements`, `totalElements` (`3 × u32`)
//!   - `88..116`: counts of `positions`, `normals`, `indices`, `meshTable`, `instanceTable`,
//!     `instanceTransforms`, `shapes` (`7 × u32`)
//!   - `116..120`: reserved (`0u32`)
//! - Batch arrays in order: `positions`, `normals`, `indices`, `meshTable`, `instanceTable`,
//!   `instanceTransforms`, each padded with zero bytes to a multiple of 4 bytes.
//! - Each shape:
//!   - 48-byte shape header:
//!     - `0..4`:   `shapeId` (`u32`)
//!     - `4..8`:   `flags` (`u32`: bit 0 = Q16, bit 2 = IndicesU16, bit 3 = Closed)
//!     - `8..32`:  `box` (`min[3], max[3]` as `6 × f32`)
//!     - `32..44`: counts of `positions`, `normals`, `indices` (`3 × u32`)
//!     - `44..48`: reserved (`0u32`)
//!   - Shape arrays in order: `positions`, `normals`, `indices`, each padded to 4 bytes.

use crate::shape::ElementShape;
use crate::wire::{Indices, Vertices, WireBatch, WireShape};

pub const BATCH_HEAD_BYTES: usize = 120;
pub const SHAPE_HEAD_BYTES: usize = 48;
pub const FLAG_Q16: u32 = 1;
pub const FLAG_HAS_QUANT_BOX: u32 = 2;
pub const FLAG_INDICES_U16: u32 = 4;
pub const FLAG_CLOSED: u32 = 8;

const fn padded4(len: usize) -> usize {
    (len + 3) & !3
}

fn push_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn push_f32(out: &mut Vec<u8>, v: f32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn push_f64(out: &mut Vec<u8>, v: f64) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn push_pad4(out: &mut Vec<u8>, byte_len: usize) {
    let pad = padded4(byte_len) - byte_len;
    for _ in 0..pad {
        out.push(0);
    }
}

fn push_u16_slice(out: &mut Vec<u8>, slice: &[u16]) {
    for &v in slice {
        out.extend_from_slice(&v.to_le_bytes());
    }
    push_pad4(out, std::mem::size_of_val(slice));
}

fn push_i16_slice(out: &mut Vec<u8>, slice: &[i16]) {
    for &v in slice {
        out.extend_from_slice(&v.to_le_bytes());
    }
    push_pad4(out, std::mem::size_of_val(slice));
}

fn push_u32_slice(out: &mut Vec<u8>, slice: &[u32]) {
    for &v in slice {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn push_f32_slice(out: &mut Vec<u8>, slice: &[f32]) {
    for &v in slice {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn push_f64_slice(out: &mut Vec<u8>, slice: &[f64]) {
    for &v in slice {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn vertex_counts(vertices: &Vertices) -> (usize, usize, bool) {
    match vertices {
        Vertices::F32 { positions, normals } => (positions.len(), normals.len(), false),
        Vertices::Q16 { positions, normals } => (positions.len(), normals.len(), true),
    }
}

fn vertex_bytes(vertices: &Vertices) -> usize {
    match vertices {
        Vertices::F32 { positions, normals } => {
            std::mem::size_of_val(positions.as_slice()) + std::mem::size_of_val(normals.as_slice())
        }
        Vertices::Q16 { positions, normals } => {
            padded4(std::mem::size_of_val(positions.as_slice()))
                + padded4(std::mem::size_of_val(normals.as_slice()))
        }
    }
}

fn index_count_and_bytes(indices: &Indices) -> (usize, usize, bool) {
    match indices {
        Indices::U32(v) => (v.len(), std::mem::size_of_val(v.as_slice()), false),
        Indices::U16(v) => (v.len(), padded4(std::mem::size_of_val(v.as_slice())), true),
    }
}

fn write_vertices(out: &mut Vec<u8>, vertices: &Vertices) {
    match vertices {
        Vertices::F32 { positions, normals } => {
            push_f32_slice(out, positions);
            push_f32_slice(out, normals);
        }
        Vertices::Q16 { positions, normals } => {
            push_u16_slice(out, positions);
            push_i16_slice(out, normals);
        }
    }
}

fn write_indices(out: &mut Vec<u8>, indices: &Indices) {
    match indices {
        Indices::U32(v) => push_u32_slice(out, v),
        Indices::U16(v) => push_u16_slice(out, v),
    }
}

fn shape_encoded_bytes(shape: &WireShape) -> usize {
    let (_, idx_bytes, _) = index_count_and_bytes(&shape.indices);
    SHAPE_HEAD_BYTES + vertex_bytes(&shape.vertices) + idx_bytes
}

/// Encodes one `WireBatch` into a 4-byte-aligned little-endian binary packet.
pub fn encode_wire_batch(
    batch: &WireBatch,
    sequence: u32,
    processed_elements: u32,
    total_elements: u32,
) -> Vec<u8> {
    let (pos_len, norm_len, is_q16) = vertex_counts(&batch.vertices);
    let (idx_len, idx_bytes, is_u16_idx) = index_count_and_bytes(&batch.indices);
    let shapes_bytes: usize = batch.shapes.iter().map(shape_encoded_bytes).sum();
    let total_bytes = BATCH_HEAD_BYTES
        + vertex_bytes(&batch.vertices)
        + idx_bytes
        + std::mem::size_of_val(batch.mesh_table.as_slice())
        + std::mem::size_of_val(batch.instance_table.as_slice())
        + std::mem::size_of_val(batch.instance_transforms.as_slice())
        + shapes_bytes;

    let mut out = Vec::with_capacity(total_bytes);

    // 0..24: origin (3 x f64)
    for &c in &batch.origin {
        push_f64(&mut out, c);
    }
    // 24..48: box (min[3], max[3] as f32)
    for &c in &batch.min {
        push_f32(&mut out, c);
    }
    for &c in &batch.max {
        push_f32(&mut out, c);
    }
    // 48..72: quantBox (zeros if absent)
    if let Some((qmin, qmax)) = batch.quant {
        for &c in &qmin {
            push_f32(&mut out, c);
        }
        for &c in &qmax {
            push_f32(&mut out, c);
        }
    } else {
        for _ in 0..6 {
            push_f32(&mut out, 0.0);
        }
    }
    // 72..76: flags
    let mut flags = 0u32;
    if is_q16 {
        flags |= FLAG_Q16;
    }
    if batch.quant.is_some() {
        flags |= FLAG_HAS_QUANT_BOX;
    }
    if is_u16_idx {
        flags |= FLAG_INDICES_U16;
    }
    push_u32(&mut out, flags);
    // 76..88: sequence, processed, total
    push_u32(&mut out, sequence);
    push_u32(&mut out, processed_elements);
    push_u32(&mut out, total_elements);
    // 88..116: 7 counts
    push_u32(&mut out, pos_len as u32);
    push_u32(&mut out, norm_len as u32);
    push_u32(&mut out, idx_len as u32);
    push_u32(&mut out, batch.mesh_table.len() as u32);
    push_u32(&mut out, batch.instance_table.len() as u32);
    push_u32(&mut out, batch.instance_transforms.len() as u32);
    push_u32(&mut out, batch.shapes.len() as u32);
    // 116..120: reserved
    push_u32(&mut out, 0);
    debug_assert_eq!(out.len(), BATCH_HEAD_BYTES);

    write_vertices(&mut out, &batch.vertices);
    write_indices(&mut out, &batch.indices);
    push_u32_slice(&mut out, &batch.mesh_table);
    push_u32_slice(&mut out, &batch.instance_table);
    push_f32_slice(&mut out, &batch.instance_transforms);

    for shape in &batch.shapes {
        let (sp_len, sn_len, sq16) = vertex_counts(&shape.vertices);
        let (si_len, _, su16) = index_count_and_bytes(&shape.indices);
        let mut sflags = 0u32;
        if sq16 {
            sflags |= FLAG_Q16;
        }
        if su16 {
            sflags |= FLAG_INDICES_U16;
        }
        if shape.closed {
            sflags |= FLAG_CLOSED;
        }
        let head_start = out.len();
        push_u32(&mut out, shape.shape_id);
        push_u32(&mut out, sflags);
        for &c in &shape.min {
            push_f32(&mut out, c);
        }
        for &c in &shape.max {
            push_f32(&mut out, c);
        }
        push_u32(&mut out, sp_len as u32);
        push_u32(&mut out, sn_len as u32);
        push_u32(&mut out, si_len as u32);
        push_u32(&mut out, 0);
        debug_assert_eq!(out.len() - head_start, SHAPE_HEAD_BYTES);

        write_vertices(&mut out, &shape.vertices);
        write_indices(&mut out, &shape.indices);
    }

    debug_assert_eq!(out.len(), total_bytes);
    out
}

/// Encodes an `ElementShape` into an 8-byte-aligned little-endian binary packet:
/// `[positions_len: u32, indices_len: u32, edges_len: u32, reserved: u32, positions: f64[],
/// indices: u32[], edges: u32[]]`.
pub fn encode_element_shape(shape: &ElementShape) -> Vec<u8> {
    let total = 16
        + std::mem::size_of_val(shape.positions.as_slice())
        + std::mem::size_of_val(shape.indices.as_slice())
        + std::mem::size_of_val(shape.edges.as_slice());
    let mut out = Vec::with_capacity(total);
    push_u32(&mut out, shape.positions.len() as u32);
    push_u32(&mut out, shape.indices.len() as u32);
    push_u32(&mut out, shape.edges.len() as u32);
    push_u32(&mut out, 0);
    push_f64_slice(&mut out, &shape.positions);
    push_u32_slice(&mut out, &shape.indices);
    push_u32_slice(&mut out, &shape.edges);
    debug_assert_eq!(out.len(), total);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::batches::Batch;
    use crate::wire::pack;

    fn read_u32(bytes: &[u8], at: usize) -> u32 {
        u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
    }

    fn read_f64(bytes: &[u8], at: usize) -> f64 {
        f64::from_le_bytes(bytes[at..at + 8].try_into().unwrap())
    }

    #[test]
    fn encodes_q16_batch_with_shapes_and_4_byte_alignment() {
        let mut raw = Batch {
            origin: [500_000.0, 4_700_000.0, 12.5],
            positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            normals: vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
            indices: vec![0, 1, 2], // odd count of u16 -> needs 2 bytes padding
            mesh_table: vec![42, 0, 3, 0, 3, 0xAABB_CCFF, 0],
            min: [0.0, 0.0, 0.0],
            max: [1.0, 1.0, 0.0],
            draw_min: [0.0, 0.0, 0.0],
            draw_max: [2.0, 2.0, 1.0],
            draws: true,
            ..Batch::default()
        };
        raw.instance_table = vec![99, 1, 0x1122_33FF, 0];
        raw.instance_transforms = vec![1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.5];
        let mut wire = pack(raw);
        wire.shapes.push(WireShape {
            shape_id: 1,
            min: [0.0, 0.0, 0.0],
            max: [1.0, 1.0, 1.0],
            closed: true,
            vertices: Vertices::Q16 {
                positions: vec![0, 0, 0, 0, 65535, 0, 0, 0, 0, 65535, 0, 0],
                normals: vec![0, 0, 0, 0, 0, 0],
            },
            indices: Indices::U16(vec![0, 1, 2]),
        });

        let bytes = encode_wire_batch(&wire, 7, 10, 25);
        assert_eq!(bytes.len() % 4, 0);
        assert_eq!(read_f64(&bytes, 0), 500_000.0);
        assert_eq!(read_f64(&bytes, 8), 4_700_000.0);
        assert_eq!(read_f64(&bytes, 16), 12.5);
        assert_eq!(read_u32(&bytes, 72), FLAG_Q16 | FLAG_HAS_QUANT_BOX | FLAG_INDICES_U16);
        assert_eq!(read_u32(&bytes, 76), 7);
        assert_eq!(read_u32(&bytes, 80), 10);
        assert_eq!(read_u32(&bytes, 84), 25);
        // counts: positions=12 (3*4), normals=6 (3*2), indices=3, mesh_table=7, instances=4, transforms=12, shapes=1
        assert_eq!(read_u32(&bytes, 88), 12);
        assert_eq!(read_u32(&bytes, 92), 6);
        assert_eq!(read_u32(&bytes, 96), 3);
        assert_eq!(read_u32(&bytes, 100), 7);
        assert_eq!(read_u32(&bytes, 104), 4);
        assert_eq!(read_u32(&bytes, 108), 12);
        assert_eq!(read_u32(&bytes, 112), 1);

        // Compute offset to first shape header and verify its fields.
        let shape_at = BATCH_HEAD_BYTES
            + padded4(12 * 2)
            + padded4(6 * 2)
            + padded4(3 * 2)
            + 7 * 4
            + 4 * 4
            + 12 * 4;
        assert_eq!(read_u32(&bytes, shape_at), 1);
        assert_eq!(
            read_u32(&bytes, shape_at + 4),
            FLAG_Q16 | FLAG_INDICES_U16 | FLAG_CLOSED
        );
        assert_eq!(read_u32(&bytes, shape_at + 32), 12);
        assert_eq!(read_u32(&bytes, shape_at + 36), 6);
        assert_eq!(read_u32(&bytes, shape_at + 40), 3);
    }

    #[test]
    fn encodes_element_shape_with_8_byte_aligned_positions() {
        let shape = ElementShape {
            positions: vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0],
            indices: vec![0, 1, 2],
            edges: vec![0, 1, 1, 2, 0, 2],
        };
        let bytes = encode_element_shape(&shape);
        assert_eq!(read_u32(&bytes, 0), 9);
        assert_eq!(read_u32(&bytes, 4), 3);
        assert_eq!(read_u32(&bytes, 8), 6);
        assert_eq!(read_f64(&bytes, 16), 1.0);
        assert_eq!(read_f64(&bytes, 16 + 8 * 8), 9.0);
        let idx_at = 16 + 9 * 8;
        assert_eq!(read_u32(&bytes, idx_at), 0);
        assert_eq!(read_u32(&bytes, idx_at + 8), 2);
        let edge_at = idx_at + 3 * 4;
        assert_eq!(read_u32(&bytes, edge_at + 5 * 4), 2);
    }
}
