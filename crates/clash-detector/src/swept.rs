//! Swept rigid-body and capsule collision tests for 4D constructability checks.
//!
//! The moving mesh is never rebuilt: its triangles are transformed per pose and queried against
//! the obstacle's BVH, and points are taken back into the moving frame for inside tests.

use crate::bvh::Aabb3;
use crate::narrow::{
    ClashMesh, EPS, MAX_CSG_TRIANGLES, TriCross, closest_point_on_mesh, closest_point_on_triangle,
    point_strictly_inside, seg_seg_closest_points, tri_tri_closest_points, tri_tri_cross,
};
use glam::{DMat3, DMat4, DQuat, DVec3};

/// Consecutive poses farther apart than this (largest corner displacement) are bisected.
const MAX_STEP_M: f64 = 0.25;
/// Bisection limit per pair of poses: 2^8 sub-steps, 64 m at `MAX_STEP_M`.
const MAX_BISECTIONS: u32 = 8;
/// Crossings collected per pose to estimate the penetration.
const MAX_CROSSINGS: usize = 4096;
/// Interior samples taken from each mesh per pose.
const MAX_INSIDE_SAMPLES: usize = 32;
/// Penetration samples taken from each mesh of a confirmed hit.
const MAX_DEPTH_SAMPLES: usize = 128;
/// Offset off a face for the "inside both solids" probe (metres), above the surface tolerance.
const INSET_M: f64 = 1e-4;

const HARD: u8 = 1;
const SOFT: u8 = 2;

/// Rigid pose of the moving mesh at trajectory fraction `t`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SweptPose {
    pub t: f64,
    pub matrix: DMat4,
}

/// Earliest collision of a sweep. `kind` is 1 (hard) or 2 (soft).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SweptClashOutcome {
    pub kind: u8,
    pub t: f64,
    pub penetration_m: f64,
    pub gap_m: f64,
    pub point: DVec3,
}

/// Segment `p0`-`p1` thickened by `radius`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CapsuleSegment {
    pub p0: DVec3,
    pub p1: DVec3,
    pub radius: f64,
}

/// Worst collision of a set of capsules. `kind` is 1 (hard) or 2 (soft).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CapsuleHit {
    pub segment_index: u32,
    pub kind: u8,
    pub penetration_m: f64,
    pub gap_m: f64,
    pub point: DVec3,
}

struct PoseHit {
    kind: u8,
    penetration_m: f64,
    gap_m: f64,
    point: DVec3,
}

/// A moving triangle in world space at the current pose.
struct WorldTri {
    corners: [DVec3; 3],
    bounds: Aabb3,
}

fn sanitize_clearance(clearance_m: f64) -> f64 {
    if clearance_m.is_finite() && clearance_m > 0.0 {
        clearance_m
    } else {
        0.0
    }
}

fn corners(b: &Aabb3) -> [DVec3; 8] {
    std::array::from_fn(|i| {
        DVec3::new(
            if i & 1 == 0 { b.min.x } else { b.max.x },
            if i & 2 == 0 { b.min.y } else { b.max.y },
            if i & 4 == 0 { b.min.z } else { b.max.z },
        )
    })
}

/// AABB of the 8 corners of `bounds` moved by `matrix`.
pub fn posed_bounds(bounds: &Aabb3, matrix: &DMat4) -> Aabb3 {
    let mut out = Aabb3::EMPTY;
    for c in corners(bounds) {
        let p = matrix.transform_point3(c);
        out.min = out.min.min(p);
        out.max = out.max.max(p);
    }
    out
}

fn max_corner_displacement(bounds: &Aabb3, a: &DMat4, b: &DMat4) -> f64 {
    corners(bounds)
        .into_iter()
        .map(|c| a.transform_point3(c).distance(b.transform_point3(c)))
        .fold(0.0, f64::max)
}

/// Rigid pose halfway between `a` and `b`. Interpolates about `center`, not the world origin:
/// far from the origin, separate rotation and translation blending would leave the path.
fn midpoint_pose(a: &SweptPose, b: &SweptPose, center: DVec3) -> SweptPose {
    let qa = DQuat::from_mat3(&DMat3::from_mat4(a.matrix));
    let qb = DQuat::from_mat3(&DMat3::from_mat4(b.matrix));
    let q = qa.slerp(qb, 0.5).normalize();
    let p = (a.matrix.transform_point3(center) + b.matrix.transform_point3(center)) * 0.5;
    SweptPose {
        t: (a.t + b.t) * 0.5,
        matrix: DMat4::from_rotation_translation(q, p - q * center),
    }
}

/// Tests `moving` along `poses` against `obstacle`, and returns the first pose, in ascending `t`,
/// that collides.
///
/// Consecutive poses more than 0.25 m apart are bisected while the swept box reaches the
/// obstacle, so the returned `t` may lie between two given poses. With `clearance_m > 0` an
/// approach within the clearance is itself the earliest collision, even if a later pose
/// penetrates: call with `clearance_m = 0` to find the first penetration.
pub fn test_swept_pair(
    moving: &ClashMesh,
    obstacle: &ClashMesh,
    poses: &[SweptPose],
    clearance_m: f64,
) -> Option<SweptClashOutcome> {
    enum Step {
        Pose(SweptPose),
        Between(SweptPose, SweptPose, u32),
    }

    let clearance = sanitize_clearance(clearance_m);
    let center = moving.bounds.center();
    let mut ordered: Vec<SweptPose> = poses
        .iter()
        .copied()
        .filter(|p| p.t.is_finite() && p.matrix.is_finite())
        .collect();
    ordered.sort_by(|a, b| a.t.total_cmp(&b.t));

    let mut stack = Vec::with_capacity(2 * MAX_BISECTIONS as usize + 4);
    for (i, &pose) in ordered.iter().enumerate() {
        stack.push(Step::Pose(pose));
        if i > 0 {
            stack.push(Step::Between(ordered[i - 1], pose, 0));
        }
        while let Some(step) = stack.pop() {
            match step {
                Step::Pose(p) => {
                    if let Some(hit) = test_pose(moving, obstacle, &p.matrix, clearance) {
                        return Some(SweptClashOutcome {
                            kind: hit.kind,
                            t: p.t,
                            penetration_m: hit.penetration_m,
                            gap_m: hit.gap_m,
                            point: hit.point,
                        });
                    }
                }
                Step::Between(a, b, depth) => {
                    if depth >= MAX_BISECTIONS
                        || max_corner_displacement(&moving.bounds, &a.matrix, &b.matrix)
                            <= MAX_STEP_M
                    {
                        continue;
                    }
                    let mid = midpoint_pose(&a, &b, center);
                    // The middle box covers most of the arc that a rotation adds to the ends.
                    let swept = posed_bounds(&moving.bounds, &a.matrix)
                        .union(&posed_bounds(&moving.bounds, &mid.matrix))
                        .union(&posed_bounds(&moving.bounds, &b.matrix));
                    if !swept.overlaps(&obstacle.bounds, clearance) {
                        continue;
                    }
                    stack.push(Step::Between(mid, b, depth + 1));
                    stack.push(Step::Pose(mid));
                    stack.push(Step::Between(a, mid, depth + 1));
                }
            }
        }
    }
    None
}

fn test_pose(
    moving: &ClashMesh,
    obstacle: &ClashMesh,
    matrix: &DMat4,
    clearance: f64,
) -> Option<PoseHit> {
    let bounds = posed_bounds(&moving.bounds, matrix);
    if !bounds.overlaps(&obstacle.bounds, clearance) {
        return None;
    }
    let inverse = matrix.inverse();
    if !inverse.is_finite() {
        return None;
    }

    // Moving triangles near the obstacle, found in the moving frame with its own BVH.
    let reach = posed_bounds(&obstacle.bounds.expand(clearance + EPS), &inverse);
    let mut near = Vec::new();
    moving.bvh.query_aabb(&reach, EPS, &mut near);
    let tris: Vec<WorldTri> = near
        .into_iter()
        .filter_map(|idx| {
            let corners = moving.tri_corners(idx)?.map(|p| matrix.transform_point3(p));
            let bounds = Aabb3::from_triangle(corners);
            bounds
                .overlaps(&obstacle.bounds, clearance + EPS)
                .then_some(WorldTri { corners, bounds })
        })
        .collect();

    if bounds.strict_overlaps(&obstacle.bounds, EPS)
        && let Some(hit) = hard_hit(moving, obstacle, matrix, &inverse, &bounds, &tris)
    {
        return Some(hit);
    }
    if clearance > 0.0 {
        return soft_hit(obstacle, &tris, clearance);
    }
    None
}

fn soft_hit(obstacle: &ClashMesh, tris: &[WorldTri], clearance: f64) -> Option<PoseHit> {
    let mut best_sq = clearance * clearance;
    let mut point = None;
    for tri in tris {
        best_sq = obstacle.bvh.visit_closest_by(
            best_sq,
            |b| b.min_dist_sq(&tri.bounds),
            |idx, best| {
                if obstacle.tri_boxes[idx as usize].min_dist_sq(&tri.bounds) >= *best {
                    return;
                }
                let Some(other) = obstacle.tri_corners(idx) else {
                    return;
                };
                let (d2, pa, pb) = tri_tri_closest_points(tri.corners, other);
                if d2 < *best {
                    *best = d2;
                    point = Some((pa + pb) * 0.5);
                }
            },
        );
        if best_sq == 0.0 {
            break;
        }
    }
    let gap_m = best_sq.sqrt();
    point.filter(|_| gap_m < clearance - 1e-9).map(|point| PoseHit {
        kind: SOFT,
        penetration_m: 0.0,
        gap_m,
        point,
    })
}

fn hard_hit(
    moving: &ClashMesh,
    obstacle: &ClashMesh,
    matrix: &DMat4,
    inverse: &DMat4,
    bounds: &Aabb3,
    tris: &[WorldTri],
) -> Option<PoseHit> {
    let in_obstacle = |p: DVec3| point_strictly_inside(obstacle, p);
    let in_moving = |p: DVec3| point_strictly_inside(moving, inverse.transform_point3(p));

    let mut confirmed = false;
    let mut crossings = 0usize;
    let mut cross_box = Aabb3::EMPTY;
    let mut cross_sum = DVec3::ZERO;
    // Points on a triangle that only touches or crosses along an edge: they need an inside test.
    let mut probes: Vec<(DVec3, bool)> = Vec::new();
    let mut hits = Vec::new();

    'tris: for tri in tris {
        hits.clear();
        obstacle.bvh.query_aabb(&tri.bounds, EPS, &mut hits);
        for &idx in &hits {
            if !obstacle.tri_boxes[idx as usize].overlaps(&tri.bounds, EPS) {
                continue;
            }
            let Some(other) = obstacle.tri_corners(idx) else {
                continue;
            };
            let (p0, p1) = match tri_tri_cross(tri.corners, other) {
                None => continue,
                Some(TriCross::Proper { p0, p1 }) => {
                    confirmed = true;
                    (p0, p1)
                }
                Some(TriCross::OneSided { p0, p1, a_straddles }) => {
                    if !confirmed && probes.len() < MAX_DEPTH_SAMPLES {
                        let mid = (p0 + p1) * 0.5;
                        let straddling = if a_straddles { tri.corners } else { other };
                        probes.extend(straddling.map(|v| ((mid + v) * 0.5, a_straddles)));
                    }
                    (p0, p1)
                }
            };
            crossings += 1;
            cross_box = cross_box.union(&Aabb3::from_min_max(p0.min(p1), p0.max(p1)));
            cross_sum += (p0 + p1) * 0.5;
            if crossings >= MAX_CROSSINGS {
                break 'tris;
            }
        }
    }

    confirmed = confirmed
        || probes
            .iter()
            .any(|&(p, on_moving)| if on_moving { in_obstacle(p) } else { in_moving(p) });

    let mut inner_point = None;
    if !confirmed {
        let mut faces = Vec::new();
        obstacle.bvh.query_aabb(bounds, 0.0, &mut faces);
        let obstacle_faces: Vec<[DVec3; 3]> =
            faces.into_iter().filter_map(|i| obstacle.tri_corners(i)).collect();
        let moving_faces: Vec<[DVec3; 3]> = tris.iter().map(|t| t.corners).collect();
        inner_point = shared_interior_point(&moving_faces, &obstacle.bounds, in_obstacle, in_moving)
            .or_else(|| shared_interior_point(&obstacle_faces, bounds, in_moving, in_obstacle));
        inner_point?;
    }

    let side = if crossings > 0 { cross_box.extent().min_element() } else { 0.0 };
    let (penetration_m, point) = if let Some(deepest) =
        deepest_point(moving, obstacle, matrix, inverse, bounds, Samples::Vertices)
    {
        deepest
    } else {
        // No vertex of one mesh lies inside the other, as when a column goes right through a
        // slab: the smallest side of the crossing region is the thickness gone through.
        let on_faces = deepest_point(moving, obstacle, matrix, inverse, bounds, Samples::Faces);
        if side > on_faces.map_or(EPS, |(depth, _)| depth) {
            (side, cross_sum / crossings as f64)
        } else if let Some(deepest) = on_faces {
            deepest
        } else {
            let tight = Aabb3::from_points(
                moving.mesh.positions.iter().map(|&p| matrix.transform_point3(p)),
            )
            .unwrap_or(*bounds);
            let overlap = Aabb3::from_min_max(
                tight.min.max(obstacle.bounds.min),
                tight.max.min(obstacle.bounds.max),
            );
            let point = if crossings > 0 {
                cross_sum / crossings as f64
            } else {
                inner_point.unwrap_or_else(|| overlap.center())
            };
            (overlap.extent().min_element(), point)
        }
    };
    Some(PoseHit {
        kind: HARD,
        penetration_m: penetration_m.max(EPS),
        gap_m: 0.0,
        point,
    })
}

/// Finds a face of one mesh that lies inside the other, or whose near side is inside both. The
/// second case covers overlapping solids whose faces are flush, which cross nowhere.
fn shared_interior_point(
    faces: &[[DVec3; 3]],
    target_bounds: &Aabb3,
    in_target: impl Fn(DVec3) -> bool,
    in_own: impl Fn(DVec3) -> bool,
) -> Option<DVec3> {
    let candidates: Vec<(DVec3, DVec3)> = faces
        .iter()
        .filter_map(|c| {
            let centroid = (c[0] + c[1] + c[2]) / 3.0;
            let normal = (c[1] - c[0]).cross(c[2] - c[0]).normalize_or_zero();
            target_bounds
                .overlaps(&Aabb3::from_min_max(centroid, centroid), EPS)
                .then_some((centroid, normal * INSET_M))
        })
        .collect();
    let step = candidates.len().div_ceil(MAX_INSIDE_SAMPLES).max(1);
    candidates.iter().step_by(step).find_map(|&(p, inset)| {
        if in_target(p) {
            return Some(p);
        }
        [p - inset, p + inset]
            .into_iter()
            .find(|&q| in_target(q) && in_own(q))
    })
}

#[derive(Clone, Copy)]
enum Samples {
    Vertices,
    /// Triangle centroids and edge midpoints.
    Faces,
}

/// Deepest sample of either mesh inside the other: its distance to that surface, and the middle
/// of that chord.
fn deepest_point(
    moving: &ClashMesh,
    obstacle: &ClashMesh,
    matrix: &DMat4,
    inverse: &DMat4,
    bounds: &Aabb3,
    samples: Samples,
) -> Option<(f64, DVec3)> {
    let mut best: Option<(f64, DVec3)> = None;
    // `region` is the target's box in the frame of `src`; `to_target` and `to_world` map from it.
    let mut scan = |src: &ClashMesh,
                    target: &ClashMesh,
                    region: &Aabb3,
                    to_target: &DMat4,
                    target_to_world: &DMat4| {
        let mut near = Vec::new();
        src.bvh.query_aabb(region, EPS, &mut near);
        let points: Vec<DVec3> = near
            .into_iter()
            .filter_map(|i| src.tri_corners(i))
            .flat_map(|[a, b, c]| match samples {
                // Four each, to keep one array type; the repeat is harmless.
                Samples::Vertices => [a, b, c, a],
                Samples::Faces => {
                    [(a + b + c) / 3.0, (a + b) * 0.5, (b + c) * 0.5, (c + a) * 0.5]
                }
            })
            .map(|p| to_target.transform_point3(p))
            .filter(|&p| target.bounds.overlaps(&Aabb3::from_min_max(p, p), 0.0))
            .collect();
        let step = points.len().div_ceil(MAX_DEPTH_SAMPLES).max(1);
        for &p in points.iter().step_by(step) {
            if point_strictly_inside(target, p)
                && let Some((depth, surface)) = closest_point_on_mesh(target, p)
                && depth > best.map_or(EPS, |(d, _)| d)
            {
                let mid = target_to_world.transform_point3((p + surface) * 0.5);
                best = Some((depth, mid));
            }
        }
    };
    let reach = posed_bounds(&obstacle.bounds, inverse);
    scan(moving, obstacle, &reach, matrix, &DMat4::IDENTITY);
    scan(obstacle, moving, bounds, inverse, matrix);
    best
}

/// Tests equipment capsules against `obstacle` and returns the worst one: the deepest hard hit,
/// or else the soft hit with the smallest gap.
///
/// A capsule axis inside a closed solid counts its depth as negative distance, so the
/// penetration keeps growing past the radius.
pub fn test_capsules_against_mesh(
    capsules: &[CapsuleSegment],
    obstacle: &ClashMesh,
    clearance_m: f64,
) -> Option<CapsuleHit> {
    let clearance = sanitize_clearance(clearance_m);
    // `closed` is only evaluated up to the CSG budget; denser meshes rely on the parity vote.
    let solid = obstacle.closed || obstacle.mesh.triangles.len() > MAX_CSG_TRIANGLES;
    let mut worst: Option<(f64, CapsuleHit)> = None;

    for (index, cap) in capsules.iter().enumerate() {
        if !cap.p0.is_finite() || !cap.p1.is_finite() || !cap.radius.is_finite() {
            continue;
        }
        let radius = cap.radius.max(0.0);
        let reach = radius + clearance;
        let axis_box = Aabb3::from_min_max(cap.p0.min(cap.p1), cap.p0.max(cap.p1));
        if !axis_box.overlaps(&obstacle.bounds, reach) {
            continue;
        }

        let near = closest_to_segment(obstacle, cap.p0, cap.p1, reach);
        let touches = near.is_some_and(|(d, _)| d <= EPS);
        let inside = solid && !touches && point_strictly_inside(obstacle, cap.p0);
        let (signed, point) = if inside {
            // The axis does not cross the surface, so all of it is inside.
            let Some((d, p)) = closest_to_segment(obstacle, cap.p0, cap.p1, f64::INFINITY) else {
                continue;
            };
            (-d, p)
        } else if let Some(found) = near {
            found
        } else {
            continue;
        };

        let hit = if signed < radius - EPS {
            CapsuleHit {
                segment_index: index as u32,
                kind: HARD,
                penetration_m: radius - signed,
                gap_m: 0.0,
                point,
            }
        } else if clearance > 0.0 && signed < reach - 1e-9 {
            CapsuleHit {
                segment_index: index as u32,
                kind: SOFT,
                penetration_m: 0.0,
                gap_m: (signed - radius).max(0.0),
                point,
            }
        } else {
            continue;
        };
        let separation = signed - radius;
        if worst.as_ref().is_none_or(|(s, _)| separation < *s) {
            worst = Some((separation, hit));
        }
    }
    worst.map(|(_, hit)| hit)
}

/// Distance from segment `p0`-`p1` to the surface of `mesh`, if at most `max_dist`, and the
/// closest point on that surface.
fn closest_to_segment(
    mesh: &ClashMesh,
    p0: DVec3,
    p1: DVec3,
    max_dist: f64,
) -> Option<(f64, DVec3)> {
    let axis_box = Aabb3::from_min_max(p0.min(p1), p0.max(p1));
    // A long diagonal segment has a huge box, so also bound by the sphere around the node.
    let lower_bound_sq = |b: &Aabb3| {
        let center = b.center();
        let (on_axis, _) = seg_seg_closest_points(p0, p1, center, center);
        let sphere = (on_axis.distance(center) - b.extent().length() * 0.5 - EPS).max(0.0);
        b.min_dist_sq(&axis_box).max(sphere * sphere)
    };
    // Slightly widened: a distance equal to `max_dist` must still be found.
    let limit = max_dist + EPS;
    let mut point = None;
    let best_sq = mesh
        .bvh
        .visit_closest_by(limit * limit, lower_bound_sq, |idx, best| {
            if lower_bound_sq(&mesh.tri_boxes[idx as usize]) >= *best {
                return;
            }
            let Some(tri) = mesh.tri_corners(idx) else {
                return;
            };
            let (d2, p) = segment_triangle_closest(p0, p1, tri);
            if d2 < *best {
                *best = d2;
                point = Some(p);
            }
        });
    point.map(|p| (best_sq.sqrt(), p))
}

/// Squared distance between a segment and a triangle, and the closest point on the triangle.
fn segment_triangle_closest(p0: DVec3, p1: DVec3, tri: [DVec3; 3]) -> (f64, DVec3) {
    // Relative coordinates keep precision for georeferenced models.
    let origin = tri[0];
    let [a, b, c] = tri.map(|v| v - origin);
    let (s0, s1) = (p0 - origin, p1 - origin);

    // The segment pierces the face when its ends lie on opposite sides and the plane point is in
    // the triangle.
    let n = (b - a).cross(c - a);
    let (d0, d1) = (n.dot(s0), n.dot(s1));
    if d0 * d1 <= 0.0 && d0 != d1 {
        let p = s0 + (s1 - s0) * (d0 / (d0 - d1));
        let inside = [(a, b), (b, c), (c, a)]
            .iter()
            .all(|&(u, v)| (v - u).cross(p - u).dot(n) >= 0.0);
        if inside {
            return (0.0, p + origin);
        }
    }

    let mut best = (f64::INFINITY, a);
    let mut consider = |on_segment: DVec3, on_triangle: DVec3| {
        let d2 = on_segment.distance_squared(on_triangle);
        if d2 < best.0 {
            best = (d2, on_triangle);
        }
    };
    for s in [s0, s1] {
        consider(s, closest_point_on_triangle(s, [a, b, c]));
    }
    for (u, v) in [(a, b), (b, c), (c, a)] {
        let (on_segment, on_edge) = seg_seg_closest_points(s0, s1, u, v);
        consider(on_segment, on_edge);
    }
    (best.0, best.1 + origin)
}
