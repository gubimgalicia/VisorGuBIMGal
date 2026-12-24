//! WASM-side clash detection helpers and bounded-LRU narrow-phase session (`docs/11_clash.md`).

use clash_detector::{
    Aabb3, BroadItem, CapsuleSegment, ClashMesh, ClashOutcome, SweptPose, broad_phase_pairs,
    posed_bounds, test_capsules_against_mesh, test_pair, test_swept_pair,
};
use glam::{DMat4, DVec3};
use ifc_geometry::{ElementGeometry, Mesh, ModelEvaluator};
use std::collections::HashMap;

/// Default LRU mesh cache cap in the ClashWorker (16 MiB).
pub const DEFAULT_CLASH_CACHE_BYTES: usize = 16 * 1024 * 1024;

/// Raw `f64` triangle mesh of one element for narrow-phase clash detection (no feature edges).
#[derive(Debug, Clone, Default)]
pub struct RawElementMesh {
    pub positions: Vec<f64>,
    pub indices: Vec<u32>,
}

/// Evaluates compact `f64` AABBs `[express_id, minX, minY, minZ, maxX, maxY, maxZ]` for each
/// requested drawable element id. Elements with no geometry are skipped.
pub fn element_bounds_flat(
    evaluator: &mut ModelEvaluator<'_>,
    drawn: &[u32],
    express_ids: &[u32],
) -> Vec<f64> {
    let mut out = Vec::with_capacity(express_ids.len() * 7);
    for &id in express_ids {
        if drawn.binary_search(&id).is_err() {
            continue;
        }
        let Some(geom) = evaluator.evaluate(id) else {
            continue;
        };
        let Some(bounds) = geometry_bounds(&geom) else {
            continue;
        };
        out.push(id as f64);
        out.push(bounds.min.x);
        out.push(bounds.min.y);
        out.push(bounds.min.z);
        out.push(bounds.max.x);
        out.push(bounds.max.y);
        out.push(bounds.max.z);
    }
    out
}

fn geometry_bounds(geom: &ElementGeometry) -> Option<Aabb3> {
    let mut bounds = Aabb3::EMPTY;
    let mut any = false;
    for part in &geom.meshes {
        if part.mesh.triangles.is_empty() {
            continue;
        }
        for &p in &part.mesh.positions {
            if p.is_finite() {
                bounds.min = bounds.min.min(p);
                bounds.max = bounds.max.max(p);
                any = true;
            }
        }
    }
    (any && bounds.is_valid()).then_some(bounds)
}

/// Flattens an element's meshes into one raw `f64` position + `u32` index buffer without computing
/// measuring feature edges.
pub fn raw_element_mesh(geom: &ElementGeometry) -> Option<RawElementMesh> {
    let mut positions = Vec::new();
    let mut indices = Vec::new();
    for part in &geom.meshes {
        let mesh = &part.mesh;
        if mesh.triangles.is_empty() || mesh.positions.is_empty() {
            continue;
        }
        let base = (positions.len() / 3) as u32;
        for &p in &mesh.positions {
            positions.extend_from_slice(&p.to_array());
        }
        let vcount = mesh.positions.len() as u32;
        for &[a, b, c] in &mesh.triangles {
            if a < vcount && b < vcount && c < vcount {
                indices.push(base + a);
                indices.push(base + b);
                indices.push(base + c);
            }
        }
    }
    (!indices.is_empty()).then_some(RawElementMesh { positions, indices })
}

fn build_clash_mesh(positions: &[f64], indices: &[u32]) -> Option<ClashMesh> {
    if !positions.len().is_multiple_of(3) || !indices.len().is_multiple_of(3) || indices.is_empty() {
        return None;
    }
    let vert_count = positions.len() / 3;
    let mut pts = Vec::with_capacity(vert_count);
    for chunk in positions.as_chunks::<3>().0 {
        pts.push(DVec3::new(chunk[0], chunk[1], chunk[2]));
    }
    let mut tris = Vec::with_capacity(indices.len() / 3);
    for chunk in indices.as_chunks::<3>().0 {
        let a = chunk[0];
        let b = chunk[1];
        let c = chunk[2];
        if (a as usize) < vert_count && (b as usize) < vert_count && (c as usize) < vert_count {
            tris.push([a, b, c]);
        }
    }
    ClashMesh::new(Mesh {
        positions: pts,
        triangles: tris,
    })
}

fn parse_broad_items(flat: &[f64]) -> Vec<BroadItem> {
    let mut items = Vec::with_capacity(flat.len() / 8);
    for chunk in flat.as_chunks::<8>().0 {
        let model_index = chunk[0] as u32;
        let express_id = chunk[1] as u32;
        let min = DVec3::new(chunk[2], chunk[3], chunk[4]);
        let max = DVec3::new(chunk[5], chunk[6], chunk[7]);
        items.push(BroadItem {
            model_index,
            express_id,
            bounds: Aabb3::from_min_max(min, max),
        });
    }
    items
}

fn parse_poses(flat: &[f64]) -> Vec<SweptPose> {
    flat.as_chunks::<17>()
        .0
        .iter()
        .map(|[t, m @ ..]| SweptPose { t: *t, matrix: DMat4::from_cols_array(m) })
        .collect()
}

fn parse_capsules(flat: &[f64]) -> Vec<CapsuleSegment> {
    flat.as_chunks::<7>()
        .0
        .iter()
        .map(|&[ax, ay, az, bx, by, bz, radius]| CapsuleSegment {
            p0: DVec3::new(ax, ay, az),
            p1: DVec3::new(bx, by, bz),
            radius,
        })
        .collect()
}

/// Conservative box `[min, max]` of everything `bounds` sweeps along `poses_flat`, to cull
/// obstacles before fetching their meshes. Mirrored by `sweptBounds` in `sweptBounds.ts`.
pub fn swept_bounds(bounds: [f64; 6], poses_flat: &[f64]) -> Option<[f64; 6]> {
    let [ax, ay, az, bx, by, bz] = bounds;
    let start = Aabb3::from_min_max(DVec3::new(ax, ay, az), DVec3::new(bx, by, bz));
    let poses: Vec<SweptPose> = parse_poses(poses_flat)
        .into_iter()
        .filter(|p| p.t.is_finite() && p.matrix.is_finite())
        .collect();
    let mut out = Aabb3::EMPTY;
    for pose in &poses {
        out = out.union(&posed_bounds(&start, &pose.matrix));
    }
    // Between two poses the centre moves straight and the mesh turns about it, so it stays
    // within its own diagonal of the boxes at both ends.
    let turns = poses.windows(2).any(|w| {
        (0..3).any(|c| !w[0].matrix.col(c).abs_diff_eq(w[1].matrix.col(c), 1e-9))
    });
    if turns {
        out = out.expand(start.extent().length());
    }
    out.is_valid()
        .then_some([out.min.x, out.min.y, out.min.z, out.max.x, out.max.y, out.max.z])
}

/// Box `[min, max]` around all the capsules of `capsules_flat`.
pub fn capsule_bounds(capsules_flat: &[f64]) -> Option<[f64; 6]> {
    let mut out = Aabb3::EMPTY;
    for c in parse_capsules(capsules_flat) {
        if c.p0.is_finite() && c.p1.is_finite() && c.radius.is_finite() {
            let axis = Aabb3::from_min_max(c.p0.min(c.p1), c.p0.max(c.p1));
            out = out.union(&axis.expand(c.radius.max(0.0)));
        }
    }
    out.is_valid()
        .then_some([out.min.x, out.min.y, out.min.z, out.max.x, out.max.y, out.max.z])
}

struct CacheEntry {
    mesh: ClashMesh,
    bytes: usize,
    last_used: u64,
}

/// Stateful narrow-phase clash session running inside a dedicated short-lived ClashWorker.
pub struct ClashSessionStore {
    cache: HashMap<(u32, u32), CacheEntry>,
    cache_bytes: usize,
    max_cache_bytes: usize,
    tick: u64,
    active: Option<((u32, u32), ClashMesh)>,
}

impl ClashSessionStore {
    pub fn new(max_cache_bytes: usize) -> Self {
        Self {
            cache: HashMap::new(),
            cache_bytes: 0,
            max_cache_bytes: if max_cache_bytes == 0 {
                DEFAULT_CLASH_CACHE_BYTES
            } else {
                max_cache_bytes
            },
            tick: 0,
            active: None,
        }
    }

    pub fn broad_phase(a_flat: &[f64], b_flat: &[f64], clearance_m: f64) -> Vec<u32> {
        let set_a = parse_broad_items(a_flat);
        let set_b = parse_broad_items(b_flat);
        let pairs = broad_phase_pairs(&set_a, &set_b, clearance_m);
        let mut out = Vec::with_capacity(pairs.len() * 2);
        for (ia, ib) in pairs {
            out.push(ia);
            out.push(ib);
        }
        out
    }

    pub fn has_cached(&self, model_index: u32, express_id: u32) -> bool {
        self.cache.contains_key(&(model_index, express_id))
    }

    pub fn cache_bytes(&self) -> usize {
        self.cache_bytes
    }

    pub fn cache_mesh(
        &mut self,
        model_index: u32,
        express_id: u32,
        positions: &[f64],
        indices: &[u32],
    ) -> bool {
        let key = (model_index, express_id);
        if let Some(entry) = self.cache.get_mut(&key) {
            self.tick += 1;
            entry.last_used = self.tick;
            return true;
        }
        let Some(mesh) = build_clash_mesh(positions, indices) else {
            return false;
        };
        let bytes = mesh.memory_bytes();
        while !self.cache.is_empty() && self.cache_bytes + bytes > self.max_cache_bytes {
            let Some(&victim) = self
                .cache
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(k, _)| k)
            else {
                break;
            };
            if let Some(removed) = self.cache.remove(&victim) {
                self.cache_bytes = self.cache_bytes.saturating_sub(removed.bytes);
            }
        }
        self.tick += 1;
        self.cache_bytes += bytes;
        self.cache.insert(
            key,
            CacheEntry {
                mesh,
                bytes,
                last_used: self.tick,
            },
        );
        true
    }

    pub fn set_active_mesh(
        &mut self,
        model_index: u32,
        express_id: u32,
        positions: &[f64],
        indices: &[u32],
    ) -> bool {
        let Some(mesh) = build_clash_mesh(positions, indices) else {
            self.active = None;
            return false;
        };
        self.active = Some(((model_index, express_id), mesh));
        true
    }

    /// Tests the current active mesh against a cached mesh `(cached_model, cached_id)`.
    ///
    /// Returns `[kind (1=hard, 2=soft), penetration_m, gap_m, volume_m3_or_nan, px, py, pz,
    /// minX, minY, minZ, maxX, maxY, maxZ]` when a clash is found.
    pub fn test_active_against_cached(
        &mut self,
        cached_model: u32,
        cached_id: u32,
        clearance_m: f64,
    ) -> Option<Vec<f64>> {
        let (_, active_mesh) = self.active.as_ref()?;
        self.tick += 1;
        let tick = self.tick;
        let cached = self.cache.get_mut(&(cached_model, cached_id))?;
        cached.last_used = tick;

        let outcome = test_pair(active_mesh, &cached.mesh, clearance_m)?;
        let union = active_mesh.bounds.union(&cached.mesh.bounds);
        let (kind, penetration_m, gap_m, volume, point) = match outcome {
            ClashOutcome::Hard {
                penetration_m,
                volume_m3,
                point,
            } => (1.0, penetration_m, 0.0, volume_m3.unwrap_or(f64::NAN), point),
            ClashOutcome::Soft { gap_m, point } => (2.0, 0.0, gap_m, f64::NAN, point),
        };
        Some(vec![
            kind,
            penetration_m,
            gap_m,
            volume,
            point.x,
            point.y,
            point.z,
            union.min.x,
            union.min.y,
            union.min.z,
            union.max.x,
            union.max.y,
            union.max.z,
        ])
    }

    /// Sweeps the active mesh along `poses_flat` against a cached mesh.
    ///
    /// `poses_flat` packs `[t, m0..m15]` per pose (column-major). Returns
    /// `[kind (1=hard, 2=soft), t, penetration_m, gap_m, px, py, pz]` of the earliest collision.
    pub fn test_active_swept_against_cached(
        &mut self,
        cached_model: u32,
        cached_id: u32,
        poses_flat: &[f64],
        clearance_m: f64,
    ) -> Option<Vec<f64>> {
        let (_, active_mesh) = self.active.as_ref()?;
        self.tick += 1;
        let cached = self.cache.get_mut(&(cached_model, cached_id))?;
        cached.last_used = self.tick;

        let poses = parse_poses(poses_flat);
        let hit = test_swept_pair(active_mesh, &cached.mesh, &poses, clearance_m)?;
        Some(vec![
            f64::from(hit.kind),
            hit.t,
            hit.penetration_m,
            hit.gap_m,
            hit.point.x,
            hit.point.y,
            hit.point.z,
        ])
    }

    /// Tests equipment capsules against a cached mesh. No active mesh is needed.
    ///
    /// `capsules_flat` packs `[p0x, p0y, p0z, p1x, p1y, p1z, radius]` per capsule. Returns
    /// `[segment_index, kind (1=hard, 2=soft), penetration_m, gap_m, px, py, pz]` of the worst one.
    pub fn test_capsules_against_cached(
        &mut self,
        cached_model: u32,
        cached_id: u32,
        capsules_flat: &[f64],
        clearance_m: f64,
    ) -> Option<Vec<f64>> {
        self.tick += 1;
        let cached = self.cache.get_mut(&(cached_model, cached_id))?;
        cached.last_used = self.tick;

        let capsules = parse_capsules(capsules_flat);
        let hit = test_capsules_against_mesh(&capsules, &cached.mesh, clearance_m)?;
        Some(vec![
            f64::from(hit.segment_index),
            f64::from(hit.kind),
            hit.penetration_m,
            hit.gap_m,
            hit.point.x,
            hit.point.y,
            hit.point.z,
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pose(t: f64, matrix: DMat4) -> Vec<f64> {
        let mut out = vec![t];
        out.extend(matrix.to_cols_array());
        out
    }

    #[test]
    fn swept_bounds_cover_the_path() {
        let unit = [0.0, 0.0, 0.0, 1.0, 1.0, 1.0];
        let mut poses = pose(0.0, DMat4::from_translation(DVec3::new(0.0, 0.0, 5.0)));
        poses.extend(pose(1.0, DMat4::IDENTITY));
        assert_eq!(swept_bounds(unit, &poses), Some([0.0, 0.0, 0.0, 1.0, 1.0, 6.0]));
        assert_eq!(swept_bounds(unit, &[]), None);

        // A half turn has the same box at both ends, and bulges in between.
        let mut turn = pose(0.0, DMat4::from_rotation_z(std::f64::consts::PI));
        turn.extend(pose(1.0, DMat4::IDENTITY));
        let b = swept_bounds([-5.0, -0.1, 0.0, 5.0, 0.1, 1.0], &turn).unwrap();
        assert!(b[1] <= -5.0 && b[4] >= 5.0, "{b:?}");
    }

    #[test]
    fn capsule_bounds_include_the_radius() {
        let flat = [0.0, 0.0, 0.0, 4.0, 0.0, 0.0, 0.5];
        assert_eq!(capsule_bounds(&flat), Some([-0.5, -0.5, -0.5, 4.5, 0.5, 0.5]));
        assert_eq!(capsule_bounds(&[]), None);
    }
}
