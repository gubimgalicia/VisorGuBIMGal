//! Developed longitudinal elevation along a horizontal alignment (L3).
//!
//! Maps 3D geometry near an arbitrary horizontal alignment polyline (sampled from straight lines,
//! circular arcs and clothoid spirals) into curvilinear `(PK, lateral, Z)` coordinates so the
//! curved vertical cutting surface becomes the flat plane `Y = cut_position`. Once mapped, the
//! standard `cad-slicer` pipeline produces watertight cut loops, BVH hidden-line projection,
//! material hatching, DXF R12 and SVG with abscissa = `PK` (left-to-right) and ordinate = `Z`.

use crate::cut::{Axis, Cut, Look};
use crate::geom::{Loop, Segment};
use crate::Drawing;
use glam::{DVec2, DVec3};
use ifc_geometry::Mesh;

/// Maximum recursive subdivision depth for triangles spanning alignment curvature.
const MAX_SUBDIV_DEPTH: u8 = 8;
/// Subdivide curved triangles while an XY edge or developed PK span exceeds this length (metres).
const CURVED_MAX_EDGE_M: f64 = 2.0;
/// Cosine threshold (~1.8°) beyond which a triangle is considered to span alignment curvature.
const CURVATURE_DOT_THRESHOLD: f64 = 0.9995;
/// Minimum curvilinear metric factor `1 - kappa_right * lateral_right` before a point enters the
/// center-of-curvature singularity zone (> 4x distortion) on the concave side of an arc/spiral.
const MIN_CURVILINEAR_SCALE: f64 = 0.25;
/// Minimum tangent dot product (~60°) allowed on a fully subdivided leaf triangle before treating
/// it as jumping discontinuously across the alignment's medial axis / evolute.
const LEAF_MIN_TANGENT_DOT: f64 = 0.5;
/// Small margin (metres) around `[start_pk, end_pk]` when culling before exact clipping.
const PK_CULL_PAD_M: f64 = 1.0;

type MappedPoint = (DVec3, DVec2);
type SubdivItem = (DVec3, DVec3, DVec3, MappedPoint, MappedPoint, MappedPoint, u8);

#[derive(Debug, Clone, PartialEq)]
struct AlignSeg {
    s0: f64,
    s1: f64,
    p0: DVec2,
    p1: DVec2,
    len: f64,
    /// Unit tangent pointing along increasing PK.
    tangent: DVec2,
    /// Unit right-hand normal (`(tangent.y, -tangent.x)`).
    right: DVec2,
}

/// Horizontal alignment polyline in the drawing frame together with L3 developed-cut parameters.
#[derive(Debug, Clone, PartialEq)]
pub struct DevelopedAlignment {
    segments: Vec<AlignSeg>,
    /// Averaged right-hand normal at each vertex `0..=segments.len()` for continuous corner signs.
    vertex_right: Vec<DVec2>,
    /// Discrete signed curvature `kappa_right` (1/m, `+` = right/CW turn, `-` = left/CCW turn)
    /// at each vertex `0..=segments.len()`.
    vertex_kappa_right: Vec<f64>,
    pub start_pk: f64,
    pub end_pk: f64,
    /// Signed lateral offset from the axis (metres, positive = right of axis).
    pub lateral_offset: f64,
    /// `true`: look towards the right side of the axis; `false`: look towards the left side.
    pub look_right: bool,
}

impl DevelopedAlignment {
    /// Builds a developed alignment from `[station_pk, x, y]` samples in frame metres.
    /// Returns `None` if fewer than two valid non-degenerate samples exist or parameters are non-finite.
    pub fn from_samples(
        samples: &[[f64; 3]],
        start_pk: f64,
        end_pk: f64,
        lateral_offset: f64,
        look_right: bool,
    ) -> Option<Self> {
        if samples.len() < 2
            || !start_pk.is_finite()
            || !end_pk.is_finite()
            || !lateral_offset.is_finite()
        {
            return None;
        }
        let (lo_pk, hi_pk) = if start_pk <= end_pk {
            (start_pk, end_pk)
        } else {
            (end_pk, start_pk)
        };

        let mut segments = Vec::with_capacity(samples.len().saturating_sub(1));
        for pair in samples.windows(2) {
            let [s0, x0, y0] = pair[0];
            let [s1, x1, y1] = pair[1];
            if !(s0.is_finite()
                && x0.is_finite()
                && y0.is_finite()
                && s1.is_finite()
                && x1.is_finite()
                && y1.is_finite())
            {
                continue;
            }
            let p0 = DVec2::new(x0, y0);
            let p1 = DVec2::new(x1, y1);
            let delta = p1 - p0;
            let len = delta.length();
            if len <= 1e-9 {
                continue;
            }
            let tangent = delta / len;
            let right = DVec2::new(tangent.y, -tangent.x);
            segments.push(AlignSeg {
                s0,
                s1,
                p0,
                p1,
                len,
                tangent,
                right,
            });
        }
        if segments.is_empty() {
            return None;
        }

        let mut vertex_right = Vec::with_capacity(segments.len() + 1);
        vertex_right.push(segments[0].right);
        for i in 1..segments.len() {
            let avg = segments[i - 1].right + segments[i].right;
            let n = if avg.length_squared() > 1e-12 {
                avg.normalize()
            } else {
                segments[i].right
            };
            vertex_right.push(n);
        }
        vertex_right.push(segments[segments.len() - 1].right);

        let mut vertex_kappa_right = vec![0.0; segments.len() + 1];
        for i in 1..segments.len() {
            let ds = 0.5 * (segments[i - 1].len + segments[i].len);
            if ds > 1e-9 {
                let dt = segments[i].tangent - segments[i - 1].tangent;
                vertex_kappa_right[i] = dt.dot(vertex_right[i]) / ds;
            }
        }
        if segments.len() >= 2 {
            vertex_kappa_right[0] = vertex_kappa_right[1];
            let n = segments.len();
            vertex_kappa_right[n] = vertex_kappa_right[n - 1];
        }

        Some(Self {
            segments,
            vertex_right,
            vertex_kappa_right,
            start_pk: lo_pk,
            end_pk: hi_pk,
            lateral_offset,
            look_right,
        })
    }

    /// The flat section cut in developed `(PK, lateral_along_look, Z)` space.
    ///
    /// `Frame::of(Cut::Section { axis: Axis::Y, position, look: Look::Positive })` has:
    /// - `look = +Y` (increasing depth into the projection band)
    /// - `up = +Z` (elevation)
    /// - `right = up × (-look) = +X = +PK` (increasing left-to-right regardless of look side!)
    pub fn section_cut(&self) -> Cut {
        let position = if self.look_right {
            self.lateral_offset
        } else {
            -self.lateral_offset
        };
        Cut::Section {
            axis: Axis::Y,
            position,
            look: Look::Positive,
        }
    }

    /// Projects a 2D point `(x, y)` in frame coordinates onto the alignment polyline.
    /// Returns `(pk, signed_right_lateral, unit_tangent)` when the point lies on the valid side of
    /// the local center of curvature (`1 - kappa_right * lateral_right > MIN_CURVILINEAR_SCALE`).
    pub fn project_xy(&self, x: f64, y: f64) -> Option<(f64, f64, DVec2)> {
        if !(x.is_finite() && y.is_finite()) {
            return None;
        }
        let q = DVec2::new(x, y);
        let mut best_dist_sq = f64::INFINITY;
        let mut best_idx = 0usize;
        let mut best_t = 0.0f64;
        let mut best_proj = 0.0f64;
        let mut best_foot = self.segments[0].p0;

        for (idx, seg) in self.segments.iter().enumerate() {
            let v = q - seg.p0;
            let proj = v.dot(seg.tangent);
            let t = (proj / seg.len).clamp(0.0, 1.0);
            let foot = seg.p0 + seg.tangent * (t * seg.len);
            let dist_sq = (q - foot).length_squared();
            if dist_sq < best_dist_sq {
                best_dist_sq = dist_sq;
                best_idx = idx;
                best_t = t;
                best_proj = proj;
                best_foot = foot;
            }
        }

        let seg = &self.segments[best_idx];
        let ds_dlen = (seg.s1 - seg.s0) / seg.len;
        // Extrapolate station linearly along the start/end tangents so elements longitudinally
        // before `start_pk` or past `end_pk` are cleanly culled/clipped instead of collapsing onto
        // the alignment endpoints.
        if best_idx == 0 && best_proj < 0.0 {
            let pk = seg.s0 + best_proj * ds_dlen;
            let lateral_right = (q - seg.p0).dot(seg.right);
            let k0 = self.vertex_kappa_right[0];
            if 1.0 - k0 * lateral_right <= MIN_CURVILINEAR_SCALE {
                return None;
            }
            return Some((pk, lateral_right, seg.tangent));
        }
        if best_idx + 1 == self.segments.len() && best_proj > seg.len {
            let pk = seg.s1 + (best_proj - seg.len) * ds_dlen;
            let lateral_right = (q - seg.p1).dot(seg.right);
            let kn = self.vertex_kappa_right[self.segments.len()];
            if 1.0 - kn * lateral_right <= MIN_CURVILINEAR_SCALE {
                return None;
            }
            return Some((pk, lateral_right, seg.tangent));
        }

        let pk = seg.s0 + (seg.s1 - seg.s0) * best_t;
        let offset_vec = q - best_foot;

        // Use the averaged vertex normal when clamped to an interior corner so lateral distance
        // stays C0-continuous across convex/concave bends without sudden sign flips.
        let lateral_right = if best_t <= 1e-9 && best_idx > 0 {
            let sign = if offset_vec.dot(self.vertex_right[best_idx]) >= 0.0 {
                1.0
            } else {
                -1.0
            };
            sign * offset_vec.length()
        } else if best_t >= 1.0 - 1e-9 && best_idx + 1 < self.segments.len() {
            let sign = if offset_vec.dot(self.vertex_right[best_idx + 1]) >= 0.0 {
                1.0
            } else {
                -1.0
            };
            sign * offset_vec.length()
        } else {
            offset_vec.dot(seg.right)
        };

        let k0 = self.vertex_kappa_right[best_idx];
        let k1 = self.vertex_kappa_right[best_idx + 1];
        let kappa = k0 + (k1 - k0) * best_t;
        if 1.0 - kappa * lateral_right <= MIN_CURVILINEAR_SCALE {
            return None;
        }

        Some((pk, lateral_right, seg.tangent))
    }

    /// Maps one 3D point `(x, y, z)` to developed `(PK, lateral_along_look, Z)` plus tangent.
    fn map_point(&self, p: DVec3) -> Option<(DVec3, DVec2)> {
        let (pk, lateral_right, tangent) = self.project_xy(p.x, p.y)?;
        let lateral = if self.look_right {
            lateral_right
        } else {
            -lateral_right
        };
        Some((DVec3::new(pk, lateral, p.z), tangent))
    }

    /// Transforms `mesh` into developed `(PK, lateral_along_look, Z)` coordinates, subdividing
    /// triangles that span alignment curvature and clipping to `[start_pk, end_pk]`.
    /// Returns `None` when the entire mesh falls outside the PK range or lateral depth slab.
    pub fn develop_mesh(
        &self,
        mesh: &Mesh,
        depth: Option<f64>,
        include_projection: bool,
    ) -> Option<Mesh> {
        if mesh.positions.is_empty() || mesh.triangles.is_empty() {
            return None;
        }

        // Pre-project original vertices once for fast culling and curvature checks.
        let mut mapped_verts: Vec<Option<(DVec3, DVec2)>> = Vec::with_capacity(mesh.positions.len());
        let cut_y = if self.look_right {
            self.lateral_offset
        } else {
            -self.lateral_offset
        };
        let depth_limit = depth.filter(|d| d.is_finite() && *d >= 0.0);

        let mut min_pk = f64::INFINITY;
        let mut max_pk = f64::NEG_INFINITY;
        let mut min_d = f64::INFINITY;
        let mut max_d = f64::NEG_INFINITY;

        for &pos in &mesh.positions {
            let mapped = self.map_point(pos);
            if let Some((dev, _)) = mapped {
                min_pk = min_pk.min(dev.x);
                max_pk = max_pk.max(dev.x);
                let d = dev.y - cut_y;
                min_d = min_d.min(d);
                max_d = max_d.max(d);
            }
            mapped_verts.push(mapped);
        }

        // Fast cull against PK range and lateral slab before any subdivision or clipping.
        if !min_pk.is_finite()
            || max_pk < self.start_pk - PK_CULL_PAD_M
            || min_pk > self.end_pk + PK_CULL_PAD_M
        {
            return None;
        }
        if max_d < -1e-6 {
            return None;
        }
        if let Some(limit) = depth_limit
            && min_d > limit + 1e-6
        {
            return None;
        }
        if !include_projection && min_d > 1e-6 {
            return None;
        }

        let mut out_positions: Vec<DVec3> = Vec::new();
        let mut out_triangles: Vec<[u32; 3]> = Vec::new();
        // Because (tangent, right_normal, +Z) is left-handed (det = -1) while
        // (tangent, left_normal, +Z) is right-handed (det = +1), flip triangle winding when
        // looking right so outward normals remain outward for cut loops and backface culling.
        let flip_winding = self.look_right;

        let mut emit_tri = |a: DVec3, b: DVec3, c: DVec3| {
            let base = out_positions.len() as u32;
            out_positions.push(a);
            out_positions.push(b);
            out_positions.push(c);
            if flip_winding {
                out_triangles.push([base, base + 2, base + 1]);
            } else {
                out_triangles.push([base, base + 1, base + 2]);
            }
        };

        let mut stack: Vec<SubdivItem> = Vec::new();

        for &[ia, ib, ic] in &mesh.triangles {
            let (Some(ma), Some(mb), Some(mc)) = (
                mapped_verts.get(ia as usize).copied().flatten(),
                mapped_verts.get(ib as usize).copied().flatten(),
                mapped_verts.get(ic as usize).copied().flatten(),
            ) else {
                continue;
            };
            let pa = mesh.positions[ia as usize];
            let pb = mesh.positions[ib as usize];
            let pc = mesh.positions[ic as usize];

            stack.push((pa, pb, pc, ma, mb, mc, 0));
            while let Some((p0, p1, p2, m0, m1, m2, level)) = stack.pop() {
                if level < MAX_SUBDIV_DEPTH && needs_subdivision(p0, p1, p2, m0, m1, m2) {
                    // Split longest XY edge at its 3D midpoint so curved decks unroll smoothly.
                    let d01 = (p1.truncate() - p0.truncate()).length_squared();
                    let d12 = (p2.truncate() - p1.truncate()).length_squared();
                    let d20 = (p0.truncate() - p2.truncate()).length_squared();
                    if d01 >= d12 && d01 >= d20 {
                        let mid = (p0 + p1) * 0.5;
                        if let Some(mm) = self.map_point(mid) {
                            stack.push((p0, mid, p2, m0, mm, m2, level + 1));
                            stack.push((mid, p1, p2, mm, m1, m2, level + 1));
                        }
                        continue;
                    } else if d12 >= d20 {
                        let mid = (p1 + p2) * 0.5;
                        if let Some(mm) = self.map_point(mid) {
                            stack.push((p0, p1, mid, m0, m1, mm, level + 1));
                            stack.push((p0, mid, p2, m0, mm, m2, level + 1));
                        }
                        continue;
                    } else {
                        let mid = (p2 + p0) * 0.5;
                        if let Some(mm) = self.map_point(mid) {
                            stack.push((p0, p1, mid, m0, m1, mm, level + 1));
                            stack.push((mid, p1, p2, mm, m1, m2, level + 1));
                        }
                        continue;
                    }
                }
                if is_discontinuous_leaf(p0, p1, p2, m0, m1, m2) {
                    continue;
                }
                emit_tri(m0.0, m1.0, m2.0);
            }
        }

        if out_triangles.is_empty() {
            return None;
        }
        Some(Mesh {
            positions: out_positions,
            triangles: out_triangles,
        })
    }

    /// Clips a generated 2D developed drawing cleanly to `x ∈ [self.start_pk, self.end_pk]`,
    /// keeping cut loops closed along the PK frame borders and clipping all projected/hatch lines.
    pub fn clip_drawing(&self, drawing: &mut Drawing) {
        let min_x = self.start_pk;
        let max_x = self.end_pk;
        for layer in &mut drawing.layers {
            let mut clipped_loops = Vec::with_capacity(layer.loops.len());
            for ring in &layer.loops {
                if let Some(clipped) = clip_loop_x(&ring.points, min_x, max_x) {
                    clipped_loops.push(Loop {
                        points: clipped,
                        closed: ring.closed,
                    });
                }
            }
            layer.loops = clipped_loops;
            layer.visible = clip_segments_x(&layer.visible, min_x, max_x);
            layer.hidden = clip_segments_x(&layer.hidden, min_x, max_x);
            layer.hatch = clip_segments_x(&layer.hatch, min_x, max_x);
        }
        drawing.layers.retain(|l| {
            !l.loops.is_empty()
                || !l.visible.is_empty()
                || !l.hidden.is_empty()
                || !l.hatch.is_empty()
        });
    }
}

/// Returns `true` when the triangle spans noticeable alignment curvature and is long enough in XY
/// or developed PK to benefit from midpoint subdivision before unrolling.
fn needs_subdivision(
    p0: DVec3,
    p1: DVec3,
    p2: DVec3,
    m0: MappedPoint,
    m1: MappedPoint,
    m2: MappedPoint,
) -> bool {
    let min_dot = m0.1.dot(m1.1).min(m1.1.dot(m2.1)).min(m2.1.dot(m0.1));
    if min_dot >= CURVATURE_DOT_THRESHOLD {
        return false;
    }
    let max_edge_sq = (p1.truncate() - p0.truncate())
        .length_squared()
        .max((p2.truncate() - p1.truncate()).length_squared())
        .max((p0.truncate() - p2.truncate()).length_squared());
    if max_edge_sq > CURVED_MAX_EDGE_M * CURVED_MAX_EDGE_M {
        return true;
    }
    let max_pk_span = (m1.0.x - m0.0.x)
        .abs()
        .max((m2.0.x - m1.0.x).abs())
        .max((m0.0.x - m2.0.x).abs());
    max_pk_span > CURVED_MAX_EDGE_M
}

/// Rejects leaf sub-triangles whose vertices jump discontinuously across the alignment's medial
/// axis / center of curvature (where closest-point projection jumps between separate branches).
fn is_discontinuous_leaf(
    p0: DVec3,
    p1: DVec3,
    p2: DVec3,
    m0: MappedPoint,
    m1: MappedPoint,
    m2: MappedPoint,
) -> bool {
    let min_dot = m0.1.dot(m1.1).min(m1.1.dot(m2.1)).min(m2.1.dot(m0.1));
    if min_dot < LEAF_MIN_TANGENT_DOT {
        return true;
    }
    let max_stretch = 1.0 / MIN_CURVILINEAR_SCALE;
    for (pa, pb, ma, mb) in [(p0, p1, m0, m1), (p1, p2, m1, m2), (p2, p0, m2, m0)] {
        let d_xy = (pb.truncate() - pa.truncate()).length();
        let d_pk = (mb.0.x - ma.0.x).abs();
        if d_pk > d_xy * max_stretch + 0.5 {
            return true;
        }
    }
    false
}

fn clip_poly_halfplane(points: &[DVec2], bound: f64, keep_ge: bool) -> Vec<DVec2> {
    if points.len() < 3 {
        return Vec::new();
    }
    let inside = |p: DVec2| if keep_ge { p.x >= bound } else { p.x <= bound };
    let mut out = Vec::with_capacity(points.len() + 2);
    for i in 0..points.len() {
        let a = points[i];
        let b = points[(i + 1) % points.len()];
        let a_in = inside(a);
        let b_in = inside(b);
        if a_in {
            out.push(a);
            if !b_in {
                let denom = b.x - a.x;
                if denom.abs() > 1e-15 {
                    let t = ((bound - a.x) / denom).clamp(0.0, 1.0);
                    out.push(a.lerp(b, t));
                }
            }
        } else if b_in {
            let denom = b.x - a.x;
            if denom.abs() > 1e-15 {
                let t = ((bound - a.x) / denom).clamp(0.0, 1.0);
                out.push(a.lerp(b, t));
            }
        }
    }
    out
}

fn clip_loop_x(points: &[DVec2], min_x: f64, max_x: f64) -> Option<Vec<DVec2>> {
    let step1 = clip_poly_halfplane(points, min_x, true);
    let step2 = clip_poly_halfplane(&step1, max_x, false);
    if step2.len() >= 3 {
        Some(step2)
    } else {
        None
    }
}

fn clip_segments_x(segments: &[Segment], min_x: f64, max_x: f64) -> Vec<Segment> {
    let mut out = Vec::with_capacity(segments.len());
    for seg in segments {
        let (mut a, mut b) = (seg.a, seg.b);
        let dx = b.x - a.x;
        if dx.abs() <= 1e-15 {
            if a.x >= min_x - 1e-9 && a.x <= max_x + 1e-9 {
                out.push(Segment::new(a, b));
            }
            continue;
        }
        let mut t0 = 0.0f64;
        let mut t1 = 1.0f64;
        let t_min = (min_x - a.x) / dx;
        let t_max = (max_x - a.x) / dx;
        let (lo, hi) = if dx > 0.0 { (t_min, t_max) } else { (t_max, t_min) };
        t0 = t0.max(lo);
        t1 = t1.min(hi);
        if t1 > t0 + 1e-12 {
            let orig_a = a;
            let orig_b = b;
            a = orig_a.lerp(orig_b, t0);
            b = orig_a.lerp(orig_b, t1);
            if a.distance_squared(b) > 1e-12 {
                out.push(Segment::new(a, b));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DrawingMesh, DrawingOptions, draw};

    /// Creates a closed axis-aligned box with outward-facing triangles.
    fn make_box(min: DVec3, max: DVec3) -> Mesh {
        let p = vec![
            DVec3::new(min.x, min.y, min.z),
            DVec3::new(max.x, min.y, min.z),
            DVec3::new(max.x, max.y, min.z),
            DVec3::new(min.x, max.y, min.z),
            DVec3::new(min.x, min.y, max.z),
            DVec3::new(max.x, min.y, max.z),
            DVec3::new(max.x, max.y, max.z),
            DVec3::new(min.x, max.y, max.z),
        ];
        let tris = vec![
            [0, 3, 2], [0, 2, 1], // bottom (-Z)
            [4, 5, 6], [4, 6, 7], // top (+Z)
            [0, 1, 5], [0, 5, 4], // front (-Y)
            [2, 3, 7], [2, 7, 6], // back (+Y)
            [0, 4, 7], [0, 7, 3], // left (-X)
            [1, 2, 6], [1, 6, 5], // right (+X)
        ];
        Mesh {
            positions: p,
            triangles: tris,
        }
    }

    /// Creates a curved, sloping bridge deck along a circular arc of radius `r` centred at `(0, 0)`,
    /// from angle `0` to `pi/2`, rising linearly from `z0` to `z1`.
    fn make_curved_sloping_deck(
        r: f64,
        half_width: f64,
        thickness: f64,
        z0: f64,
        z1: f64,
        steps: usize,
    ) -> Mesh {
        let mut positions = Vec::new();
        let mut triangles = Vec::new();
        let r_in = r - half_width;
        let r_out = r + half_width;
        for i in 0..=steps {
            let frac = i as f64 / steps as f64;
            let ang = frac * std::f64::consts::FRAC_PI_2;
            let z_top = z0 + (z1 - z0) * frac;
            let z_bot = z_top - thickness;
            let (ca, sa) = (ang.cos(), ang.sin());
            // 4 ring vertices: inner-bot, outer-bot, outer-top, inner-top
            positions.push(DVec3::new(r_in * ca, r_in * sa, z_bot));
            positions.push(DVec3::new(r_out * ca, r_out * sa, z_bot));
            positions.push(DVec3::new(r_out * ca, r_out * sa, z_top));
            positions.push(DVec3::new(r_in * ca, r_in * sa, z_top));
        }
        for i in 0..steps {
            let a = (i * 4) as u32;
            let b = ((i + 1) * 4) as u32;
            for k in 0..4u32 {
                let k_next = (k + 1) % 4;
                triangles.push([a + k, b + k, b + k_next]);
                triangles.push([a + k, b + k_next, a + k_next]);
            }
        }
        // End caps
        triangles.push([0, 2, 1]);
        triangles.push([0, 3, 2]);
        let end = (steps * 4) as u32;
        triangles.push([end, end + 1, end + 2]);
        triangles.push([end, end + 2, end + 3]);

        Mesh {
            positions,
            triangles,
        }
    }

    #[test]
    fn straight_alignment_develops_cut_loops_and_clips_to_pk_range() {
        // Straight alignment along +X from PK 100 to PK 200
        let samples = [[100.0, 0.0, 0.0], [200.0, 100.0, 0.0]];
        let dev = DevelopedAlignment::from_samples(&samples, 120.0, 180.0, 0.0, true).unwrap();
        // Box straddling the axis from x=10..90 (PK 110..190), y=-2..2, z=5..9
        let box_mesh = make_box(DVec3::new(10.0, -2.0, 5.0), DVec3::new(90.0, 2.0, 9.0));
        let unrolled = dev.develop_mesh(&box_mesh, Some(5.0), true).unwrap();

        let mut drawing = draw(
            &[DrawingMesh::new(0, 1, "IfcBeam", unrolled)],
            &DrawingOptions {
                cut: dev.section_cut(),
                depth: Some(5.0),
                include_projection: true,
                include_hatching: true,
            },
        );
        dev.clip_drawing(&mut drawing);
        let (low, high) = drawing.bounds_2d().expect("non-empty developed drawing");
        assert!((low.x - 120.0).abs() < 1e-3, "min PK={}", low.x);
        assert!((high.x - 180.0).abs() < 1e-3, "max PK={}", high.x);
        assert!((low.y - 5.0).abs() < 1e-3, "min Z={}", low.y);
        assert!((high.y - 9.0).abs() < 1e-3, "max Z={}", high.y);
        assert!(!drawing.layers[0].loops.is_empty(), "expected watertight cut loop");
        assert!(!drawing.layers[0].hatch.is_empty(), "expected hatching inside cut loop");
    }

    #[test]
    fn curved_sloping_bridge_unrolls_straight_with_piers_at_exact_pk() {
        let r = 50.0;
        let arc_len = r * std::f64::consts::FRAC_PI_2; // ~78.54 m
        let mut samples = Vec::new();
        for i in 0..=60 {
            let frac = i as f64 / 60.0;
            let ang = frac * std::f64::consts::FRAC_PI_2;
            samples.push([frac * arc_len, r * ang.cos(), r * ang.sin()]);
        }

        // Cut along axis centerline (offset 0), looking right (outward from arc), depth 10 m
        let dev = DevelopedAlignment::from_samples(&samples, 0.0, arc_len, 0.0, true).unwrap();
        // Curved sloping deck rising from Z=10 at PK 0 to Z=14 at PK arc_len
        let deck = make_curved_sloping_deck(r, 4.0, 1.5, 10.0, 14.0, 24);
        let unrolled_deck = dev.develop_mesh(&deck, Some(10.0), true).unwrap();

        // Pier positioned at midpoint angle (45° -> PK = arc_len / 2), shifted 2 m right (outer side)
        let mid_ang = std::f64::consts::FRAC_PI_4;
        let pier_r = r + 2.0;
        let pc = DVec3::new(pier_r * mid_ang.cos(), pier_r * mid_ang.sin(), 0.0);
        let pier = make_box(pc - DVec3::new(1.0, 1.0, 0.0), pc + DVec3::new(1.0, 1.0, 10.5));
        let unrolled_pier = dev.develop_mesh(&pier, Some(10.0), true).unwrap();

        let drawing = draw(
            &[
                DrawingMesh::new(0, 1, "IfcBridgePart", unrolled_deck),
                DrawingMesh::new(0, 2, "IfcColumn", unrolled_pier),
            ],
            &DrawingOptions {
                cut: dev.section_cut(),
                depth: Some(10.0),
                include_projection: true,
                include_hatching: true,
            },
        );

        let (low, high) = drawing.bounds_2d().expect("curved bridge drawing");
        assert!(low.x.abs() < 0.2, "start PK={}", low.x);
        assert!((high.x - arc_len).abs() < 0.2, "end PK={} expected {}", high.x, arc_len);
        assert!(low.y.abs() < 0.1, "pier base Z={}", low.y);
        assert!((high.y - 14.0).abs() < 0.1, "deck top Z={}", high.y);

        // Both cut deck layer and projected pier layer must appear.
        assert!(drawing.layers.iter().any(|l| l.name == "IfcBridgePart" && !l.loops.is_empty()));
        assert!(drawing.layers.iter().any(|l| l.name == "IfcColumn" && !l.visible.is_empty()));
    }

    #[test]
    fn concave_elements_past_center_of_curvature_do_not_invert_or_smear_across_sheet() {
        // Horseshoe arc of radius R = 20 m centred at (0, 0) from -135° to +135° (~94.25 m).
        let r = 20.0;
        let start_ang = -3.0 * std::f64::consts::FRAC_PI_4;
        let sweep = 1.5 * std::f64::consts::PI;
        let arc_len = r * sweep;
        let mut samples = Vec::new();
        for i in 0..=96 {
            let frac = i as f64 / 96.0;
            let ang = start_ang + frac * sweep;
            samples.push([frac * arc_len, r * ang.cos(), r * ang.sin()]);
        }

        // Look left (towards the concave centre (0, 0)) with unlimited depth (None).
        let dev = DevelopedAlignment::from_samples(&samples, 0.0, arc_len, 0.0, false).unwrap();

        // Bridge pier near the crown (ang = 0 -> (20, 0), PK = arc_len / 2), 2 m inside curve (x = 18)
        let pier = make_box(DVec3::new(17.5, -0.5, 0.0), DVec3::new(18.5, 0.5, 8.0));
        let unrolled_pier = dev.develop_mesh(&pier, None, true).expect("valid concave pier");

        // Building right at the center of curvature (0, 0) and another straddling the medial axis
        // past the center of curvature at x = -12..-8, y = -2..2, z = 0..25: neither may smear!
        let center_box = make_box(DVec3::new(-1.0, -1.0, 0.0), DVec3::new(1.0, 1.0, 25.0));
        assert!(
            dev.develop_mesh(&center_box, None, true).is_none(),
            "geometry at the center of curvature must be culled instead of exploding"
        );

        let medial_straddle = make_box(DVec3::new(-12.0, -2.0, 0.0), DVec3::new(-8.0, 2.0, 25.0));
        if let Some(m) = dev.develop_mesh(&medial_straddle, None, true) {
            for tri in &m.triangles {
                let a = m.positions[tri[0] as usize];
                let b = m.positions[tri[1] as usize];
                let c = m.positions[tri[2] as usize];
                let span = a.x.max(b.x).max(c.x) - a.x.min(b.x).min(c.x);
                assert!(span < 10.0, "medial-axis smear triangle spanned {span} m of PK");
            }
        }

        let mut drawing = draw(
            &[DrawingMesh::new(0, 1, "IfcColumn", unrolled_pier)],
            &DrawingOptions {
                cut: dev.section_cut(),
                depth: None,
                include_projection: true,
                include_hatching: false,
            },
        );
        dev.clip_drawing(&mut drawing);
        let (low, high) = drawing.bounds_2d().expect("pier projected");
        let mid_pk = arc_len * 0.5;
        assert!((low.x - mid_pk).abs() < 2.0 && (high.x - mid_pk).abs() < 2.0);
    }
}
