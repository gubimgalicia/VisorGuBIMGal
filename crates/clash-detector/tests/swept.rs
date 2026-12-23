use clash_detector::{
    CapsuleSegment, ClashMesh, SweptPose, test_capsules_against_mesh, test_swept_pair,
};
use glam::{DMat4, DVec3};
use ifc_geometry::Mesh;
use std::f64::consts::FRAC_PI_2;

fn box_at(origin: DVec3, min: [f64; 3], max: [f64; 3]) -> ClashMesh {
    ClashMesh::new(Mesh::cuboid(
        origin + DVec3::from_array(min),
        origin + DVec3::from_array(max),
    ))
    .expect("cuboid")
}

fn box_mesh(min: [f64; 3], max: [f64; 3]) -> ClashMesh {
    box_at(DVec3::ZERO, min, max)
}

fn shift(t: f64, x: f64, y: f64, z: f64) -> SweptPose {
    SweptPose { t, matrix: DMat4::from_translation(DVec3::new(x, y, z)) }
}

/// Lowers from `height` above the final pose (t = 0) down to `t_end`.
fn drop_poses(height: f64, t_end: f64, steps: usize) -> Vec<SweptPose> {
    (0..=steps)
        .map(|i| {
            let t = t_end * i as f64 / steps as f64;
            shift(t, 0.0, 0.0, height * (1.0 - t))
        })
        .collect()
}

/// Tilt-up about the Y axis through `pivot`: lying along -X at t = 0, upright at t = 1.
fn tilt_poses(pivot: DVec3, steps: usize) -> Vec<SweptPose> {
    (0..=steps)
        .map(|i| {
            let t = i as f64 / steps as f64;
            SweptPose {
                t,
                matrix: DMat4::from_translation(pivot)
                    * DMat4::from_rotation_y(-FRAC_PI_2 * (1.0 - t))
                    * DMat4::from_translation(-pivot),
            }
        })
        .collect()
}

#[test]
fn vertical_drop_through_an_overhead_slab_is_hard() {
    let column = box_mesh([0.0, 0.0, 0.0], [0.4, 0.4, 3.0]);
    let slab = box_mesh([-2.0, -2.0, 4.0], [2.0, 2.0, 4.2]);
    let hit = test_swept_pair(&column, &slab, &drop_poses(8.0, 0.96, 80), 0.0).expect("hit");
    assert_eq!(hit.kind, 1);
    assert!(hit.penetration_m > 0.0 && hit.penetration_m <= 0.2 + 1e-9);
    assert_eq!(hit.gap_m, 0.0);
    // The underside reaches the slab top (z = 4.2) at t = 0.475.
    assert!((0.475..0.5).contains(&hit.t), "t = {}", hit.t);
    assert!((3.9..=4.3).contains(&hit.point.z), "{:?}", hit.point);

    let aside = box_mesh([3.0, 3.0, 4.0], [5.0, 5.0, 4.2]);
    assert_eq!(test_swept_pair(&column, &aside, &drop_poses(8.0, 0.96, 80), 0.0), None);
}

#[test]
fn a_column_right_through_a_slab_reports_the_slab_thickness() {
    let column = box_mesh([0.0, 0.0, 0.0], [0.4, 0.4, 3.0]);
    let slab = box_mesh([-2.0, -1.9, 0.3], [2.1, 2.0, 0.5]);
    let hit = test_swept_pair(&column, &slab, &[shift(0.0, 0.0, 0.0, 0.0)], 0.0).expect("hit");
    assert_eq!(hit.kind, 1);
    assert!((hit.penetration_m - 0.2).abs() < 1e-6, "{}", hit.penetration_m);
}

#[test]
fn ninety_degree_tilt_up_hits_the_adjacent_wall() {
    // Also at georeferenced coordinates, where blending about the world origin would go astray.
    for origin in [DVec3::ZERO, DVec3::new(512_345.0, 4_712_345.0, 250.0)] {
        for steps in [90, 6] {
            let column = box_at(origin, [0.0, 0.0, 0.0], [0.4, 0.4, 5.0]);
            let wall = box_at(origin, [-2.2, -1.0, 0.0], [-2.0, 1.4, 3.0]);
            let poses = tilt_poses(origin, steps);
            let hit = test_swept_pair(&column, &wall, &poses, 0.0).expect("hit");
            assert_eq!(hit.kind, 1);
            assert!(hit.penetration_m > 0.0);
            assert!((hit.point - origin).length() < 6.0, "{:?}", hit.point);

            let far = box_at(origin, [1.0, -1.0, 0.0], [1.2, 1.4, 3.0]);
            assert_eq!(test_swept_pair(&column, &far, &poses, 0.0), None);
        }
    }
}

#[test]
fn a_collision_met_only_midway_through_a_tilt_is_found() {
    // The bar is clear of the column both lying down and upright.
    let column = box_mesh([0.0, 0.0, 0.0], [0.4, 0.4, 5.0]);
    let bar = box_mesh([-3.2, -1.0, 3.0], [-3.0, 1.4, 3.2]);
    let hit = test_swept_pair(&column, &bar, &tilt_poses(DVec3::ZERO, 4), 0.0).expect("hit");
    assert_eq!(hit.kind, 1);
    assert!(hit.t > 0.2 && hit.t < 0.8, "t = {}", hit.t);
}

#[test]
fn resting_contact_is_excluded() {
    let column = box_mesh([0.0, 0.0, 0.0], [0.4, 0.4, 3.0]);
    let slab = box_mesh([-2.0, -2.0, -0.2], [2.0, 2.0, 0.0]);
    let poses = drop_poses(3.0, 0.96, 30);
    assert_eq!(test_swept_pair(&column, &slab, &poses, 0.0), None);
    // 3 m * 0.04 = 120 mm above the slab.
    assert_eq!(test_swept_pair(&column, &slab, &poses, 0.1), None);
    let soft = test_swept_pair(&column, &slab, &poses, 0.15).expect("soft");
    assert_eq!((soft.kind, soft.penetration_m), (2, 0.0));
    assert!((soft.gap_m - 0.12).abs() < 1e-9, "{}", soft.gap_m);

    // Even at rest, touching faces do not penetrate.
    assert_eq!(test_swept_pair(&column, &slab, &drop_poses(3.0, 1.0, 30), 0.0), None);
}

#[test]
fn sparse_poses_do_not_tunnel_through_a_thin_wall() {
    let panel = box_mesh([0.0, 0.0, 0.0], [0.3, 1.0, 1.0]);
    let wall = box_mesh([-5.0, -1.0, -1.0], [-4.95, 2.0, 2.0]);
    let poses = [shift(1.0, 0.0, 0.0, 0.0), shift(0.0, -13.0, 0.0, 0.0)];
    let hit = test_swept_pair(&panel, &wall, &poses, 0.0).expect("hit");
    assert_eq!(hit.kind, 1);
    // Contact starts with the panel at x = -5.3 (t = 7.7 / 13).
    assert!((hit.t - 7.7 / 13.0).abs() < 0.25 / 13.0, "t = {}", hit.t);
}

#[test]
fn containment_and_flush_overlap_are_hard() {
    let at_rest = [shift(0.0, 0.0, 0.0, 0.0)];
    let big = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let small = box_mesh([1.0, 1.0, 1.0], [2.0, 2.0, 2.0]);
    for (a, b) in [(&big, &small), (&small, &big), (&big, &big)] {
        let hit = test_swept_pair(a, b, &at_rest, 0.0).expect("hit");
        assert_eq!(hit.kind, 1);
        assert!(hit.penetration_m > 0.5, "{}", hit.penetration_m);
    }
}

#[test]
fn unusable_poses_are_ignored() {
    let a = box_mesh([0.0, 0.0, 0.0], [1.0, 1.0, 1.0]);
    let bad = [
        SweptPose { t: 0.0, matrix: DMat4::from_cols_array(&[f64::NAN; 16]) },
        SweptPose { t: 0.5, matrix: DMat4::ZERO },
    ];
    assert_eq!(test_swept_pair(&a, &a, &bad, 0.0), None);
    assert_eq!(test_swept_pair(&a, &a, &[], 0.1), None);
}

fn capsule(p0: [f64; 3], p1: [f64; 3], radius: f64) -> CapsuleSegment {
    CapsuleSegment { p0: DVec3::from_array(p0), p1: DVec3::from_array(p1), radius }
}

#[test]
fn crane_boom_capsules_report_hard_and_soft_hits() {
    let building = box_mesh([10.0, -5.0, 0.0], [20.0, 5.0, 12.0]);
    let mast = capsule([0.0, 0.0, 0.0], [0.0, 0.0, 13.0], 0.8);
    // Horizontal jib 13 m up, 0.6 m radius: 0.4 m above the roof.
    let jib = capsule([0.0, 0.0, 13.0], [30.0, 0.0, 13.0], 0.6);
    assert_eq!(test_capsules_against_mesh(&[mast, jib], &building, 0.0), None);
    assert_eq!(test_capsules_against_mesh(&[mast, jib], &building, 0.3), None);
    let soft = test_capsules_against_mesh(&[mast, jib], &building, 0.5).expect("soft");
    assert_eq!((soft.segment_index, soft.kind, soft.penetration_m), (1, 2, 0.0));
    assert!((soft.gap_m - 0.4).abs() < 1e-9);
    assert!((soft.point.z - 12.0).abs() < 1e-9);

    let low = capsule([0.0, 0.0, 12.5], [30.0, 0.0, 12.5], 0.6);
    let hard = test_capsules_against_mesh(&[mast, jib, low], &building, 0.5).expect("hard");
    assert_eq!((hard.segment_index, hard.kind, hard.gap_m), (2, 1, 0.0));
    assert!((hard.penetration_m - 0.1).abs() < 1e-9);
    // Tangent contact is not a hard hit.
    let tangent = capsule([0.0, 0.0, 12.6], [30.0, 0.0, 12.6], 0.6);
    assert_eq!(test_capsules_against_mesh(&[tangent], &building, 0.0), None);
}

#[test]
fn concrete_pump_boom_capsules_cover_piercing_and_buried_hoses() {
    let slab = box_mesh([-5.0, -5.0, 3.0], [5.0, 5.0, 4.0]);
    let boom = capsule([-8.0, 0.0, 0.0], [0.3, 0.2, 9.0], 0.12);
    let hit = test_capsules_against_mesh(&[boom], &slab, 0.0).expect("pierces");
    assert_eq!(hit.kind, 1);
    assert!((hit.penetration_m - 0.12).abs() < 1e-9);

    // End hose wholly inside the slab: 0.4 m from the nearest face, plus its radius.
    let hose = capsule([0.0, 0.0, 3.4], [1.0, 0.0, 3.5], 0.1);
    let hit = test_capsules_against_mesh(&[hose], &slab, 0.0).expect("buried");
    assert_eq!(hit.kind, 1);
    assert!((hit.penetration_m - 0.5).abs() < 1e-9, "{}", hit.penetration_m);
}

#[test]
fn degenerate_and_non_finite_capsules() {
    let cube = box_mesh([0.0, 0.0, 0.0], [1.0, 1.0, 1.0]);
    let sphere = capsule([1.5, 0.5, 0.5], [1.5, 0.5, 0.5], 0.6);
    let hit = test_capsules_against_mesh(&[sphere], &cube, 0.0).expect("sphere");
    assert!((hit.penetration_m - 0.1).abs() < 1e-9);
    let bad = capsule([f64::NAN, 0.5, 0.5], [0.5, 0.5, 0.5], 0.6);
    assert_eq!(test_capsules_against_mesh(&[bad], &cube, 1.0), None);
}
