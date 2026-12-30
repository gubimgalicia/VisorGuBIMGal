//! `LoadedModel::set_placement`: everything the kernel draws or measures is placed, and what a
//! clash DXF writes back to the file is still in the file's own coordinates.

use glam::{DAffine3, DMat4, DVec3};
use std::fs;
use std::path::Path;
use wasm_api::clash_dxf::{ApplyScope, ClashBatchStore};
use wasm_api::loaded::LoadedModel;

fn fixture(name: &str) -> Vec<u8> {
    fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../test/fixtures").join(name)).unwrap()
}

/// 60 degrees about Z, to a place given in UTM metres.
fn turned(x: f64, y: f64, z: f64) -> DAffine3 {
    DAffine3::from_translation(DVec3::new(x, y, z)) * DAffine3::from_rotation_z(60f64.to_radians())
}

fn array(place: DAffine3) -> [f64; 16] {
    DMat4::from(place).to_cols_array()
}

fn corners(b: &[f64]) -> impl Iterator<Item = DVec3> + '_ {
    (0..8).map(|i| DVec3::new(b[(i & 1) * 3], b[1 + (i >> 1 & 1) * 3], b[2 + (i >> 2 & 1) * 3]))
}

fn number_after(json: &str, key: &str) -> f64 {
    let at = json.find(key).unwrap_or_else(|| panic!("{key} in {json}")) + key.len();
    json[at..].split([',', '}', ']']).next().unwrap().parse().unwrap()
}

#[test]
fn meshes_and_stream_are_placed_and_the_summary_is_not() {
    let place = turned(440_290.2, 4_474_250.9, 655.12);
    // Openings, repeated shapes, millimetres, and products placed along a curve.
    for name in ["wall-with-opening-and-window.ifc", "basin-tessellation.ifc", "authored/units-mm-georef.ifc", "authored/linear-placement.ifc"] {
        let mut own = LoadedModel::open(fixture(name)).unwrap();
        let mut placed = LoadedModel::open(fixture(name)).unwrap();
        assert!(placed.set_placement(&array(place)));
        assert_eq!(own.summary_json(), placed.summary_json());

        let ids: Vec<u32> = (1..=10_000).collect();
        let mut seen = 0;
        for id in own.element_bounds(&ids).chunks(7).map(|b| b[0] as u32).collect::<Vec<_>>() {
            let (a, b) = (own.raw_element_mesh(id).unwrap(), placed.raw_element_mesh(id).unwrap());
            assert_eq!(a.positions.len(), b.positions.len(), "{name} #{id}");
            for (p, q) in a.positions.chunks(3).zip(b.positions.chunks(3)) {
                let gap = place.transform_point3(DVec3::from_slice(p)).distance(DVec3::from_slice(q));
                assert!(gap < 1e-6, "{name} #{id}: {gap}");
                seen += 1;
            }
        }
        assert!(seen > 0, "{name}");

        own.start_stream();
        placed.start_stream();
        while own.next_batch(100_000).is_some() {}
        let (mut near, mut batches) = (true, 0);
        while let Some(batch) = placed.next_batch(100_000) {
            let origin = DVec3::from_array(batch.origin);
            near &= origin.distance(place.translation) < 5_000.0;
            batches += 1;
        }
        assert!(near && batches > 0, "{name}");
        let (a, b) = (own.finish_stream(), placed.finish_stream());
        // A turn about Z leaves heights alone.
        for key in ["\"min\":", "\"max\":"] {
            let z = |json: &str| number_after(&json[json.find(key).unwrap()..], "\"z\":");
            assert!((z(&a) + 655.12 - z(&b)).abs() < 2e-3, "{name} {key} {a} {b}");
        }
    }
}

#[test]
fn storey_levels_are_placed() {
    let level = |json: &str| number_after(json, "\"level\":");
    let mut model = LoadedModel::open(fixture("authored/building-booleans.ifc")).unwrap();
    let before = level(&model.spatial_tree_json().unwrap());
    assert!(model.set_placement(&array(turned(10.0, 20.0, 655.12))));
    let after = level(&model.spatial_tree_json().unwrap());
    assert!((after - before - 655.12).abs() < 1e-9, "{before} {after}");
}

#[test]
fn matrices_that_place_nothing_are_refused() {
    let mut model = LoadedModel::open(fixture("wall-with-opening-and-window.ifc")).unwrap();
    let mut projective = array(DAffine3::IDENTITY);
    projective[3] = 0.1;
    let mut nan = array(DAffine3::IDENTITY);
    nan[12] = f64::NAN;
    let mirror = array(DAffine3::from_scale(DVec3::new(-1.0, 1.0, 1.0)));
    let flat = array(DAffine3::from_scale(DVec3::new(1.0, 1.0, 0.0)));
    for bad in [projective, nan, mirror, flat] {
        assert!(!model.set_placement(&bad));
    }
    assert!(model.set_placement(&array(DAffine3::IDENTITY)));
}

// ---- Clash DXF there and back ---------------------------------------------------------------

const GUID: &str = "2O2Fr$t4X7Zf8NOew3FLOH";

/// A 2 m bar along X and the project it needs, at `x, y`.
fn bar_ifc(x: f64, y: f64) -> Vec<u8> {
    format!(
        "ISO-10303-21;\r\nHEADER;\r\nFILE_DESCRIPTION((''),'2;1');\r\nFILE_NAME('','',(''),(''),'','','');\r\nFILE_SCHEMA(('IFC4'));\r\nENDSEC;\r\nDATA;\r\n\
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#2);\r\n#2=IFCUNITASSIGNMENT((#3));\r\n#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\r\n\
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);\r\n#11=IFCAXIS2PLACEMENT3D(#12,$,$);\r\n#12=IFCCARTESIANPOINT((0.,0.,0.));\r\n\
#21=IFCLOCALPLACEMENT($,#11);\r\n#30=IFCDIRECTION((0.,0.,1.));\r\n#31=IFCDIRECTION((1.,0.,0.));\r\n#32=IFCCARTESIANPOINT((0.02,0.02));\r\n\
#33=IFCAXIS2PLACEMENT2D(#32,$);\r\n#34=IFCRECTANGLEPROFILEDEF(.AREA.,$,#33,0.04,0.04);\r\n#35=IFCAXIS2PLACEMENT3D(#12,#31,#30);\r\n\
#36=IFCEXTRUDEDAREASOLID(#34,#35,#30,2.0);\r\n#37=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#36));\r\n#38=IFCPRODUCTDEFINITIONSHAPE($,$,(#37));\r\n\
#101=IFCCARTESIANPOINT(({x:.3},{y:.3},0.));\r\n#102=IFCAXIS2PLACEMENT3D(#101,$,$);\r\n#103=IFCLOCALPLACEMENT(#21,#102);\r\n\
#100=IFCREINFORCINGBAR('{GUID}',$,'Bar',$,$,#103,#38,$,$,$,$,$,$,$);\r\nENDSEC;\r\nEND-ISO-10303-21;\r\n"
    )
    .into_bytes()
}

/// The bar's section halfway along it, drawn with the model at `place` and named `owner`.
fn section(ifc: &[u8], place: DAffine3, at: DVec3, owner: &str) -> String {
    let mut model = LoadedModel::open(ifc.to_vec()).unwrap();
    assert!(model.set_placement(&array(place)));
    let normal = place.transform_vector3(DVec3::X);
    let origin = place.transform_point3(at);
    let s = origin.dot(normal);
    let ids = model.cull_elements_by_slab(normal.x, normal.y, s, s + 0.02, 0.05);
    assert_eq!(ids, [100]);
    let chunk = model.slab_chunk_for_elements(&ids, None);
    let mut store = ClashBatchStore::new();
    store.set_placement(owner.to_string(), &array(place));
    assert!(store.add_section_chunk(0, &chunk));
    let out = store.finish_section(
        origin.to_array(), normal.to_array(), 0.02,
        vec![(0, 100, GUID.to_string())], vec![owner.to_string()], vec![],
        vec![origin.to_array()], Some(origin.to_array()),
        "other".to_string(), 1.0, "0+001.00".to_string(), s, s + 0.02, vec![],
    );
    String::from_utf8(out.dxf_bytes).unwrap()
}

fn move_bar(dxf: &str, dx: f64, dy: f64) -> String {
    let at = dxf.find("0\r\nINSERT\r\n").unwrap();
    let mut lines: Vec<String> = dxf[at..].split("\r\n").map(str::to_string).collect();
    for (code, d) in [("10", dx), ("20", dy)] {
        let i = lines.iter().position(|l| l == code).unwrap() + 1;
        lines[i] = format!("{:.6}", lines[i].parse::<f64>().unwrap() + d);
    }
    format!("{}{}", &dxf[..at], lines.join("\r\n"))
}

fn bend_bar(dxf: &str) -> String {
    let pts = [(0.2, 0.2), (0.3, 0.25), (0.4, 0.2)];
    let body: String = pts.iter().map(|(x, y)| format!("10\r\n{x:.6}\r\n20\r\n{y:.6}\r\n")).collect();
    let end = "0\r\nENDSEC\r\n0\r\nEOF";
    dxf.replacen(end, &format!("0\r\nLWPOLYLINE\r\n8\r\nEDIT_A_100\r\n{body}{end}"), 1)
}

fn apply(ifc: &[u8], place: DAffine3, dxf: &str) -> (Vec<u8>, String) {
    let mut model = LoadedModel::open(ifc.to_vec()).unwrap();
    assert!(model.set_placement(&array(place)));
    model.apply_clash_dxf(dxf.as_bytes(), &ApplyScope::default()).unwrap()
}

fn bar_box(ifc: Vec<u8>) -> Vec<f64> {
    LoadedModel::open(ifc).unwrap().element_bounds(&[100])[1..].to_vec()
}

#[test]
fn dxf_edits_of_a_placed_model_land_in_its_own_coordinates() {
    let at = DVec3::new(1.0, 0.0, 0.0);
    let ifc = bar_ifc(0.0, 0.0);
    // The same drawing with the model where its file puts it is the expected result.
    let still = section(&ifc, DAffine3::IDENTITY, at, "me");
    assert!(!still.contains("GUBIM_PLACE") && !still.contains("GUBIM_META3"));
    for place in [turned(2.12, 32.08, 1.3), turned(440_290.202_474, 4_474_250.905_314, 655.12)] {
        let dxf = section(&ifc, place, at, "me");
        assert!(dxf.contains("GUBIM_META3 ") && !dxf.contains("GUBIM_META v=2"));
        for edit in [|dxf: &str| move_bar(dxf, 0.2, 0.03), |dxf: &str| bend_bar(dxf)] {
            let (wanted, _) = apply(&ifc, DAffine3::IDENTITY, &edit(&still));
            // Another session may have placed the model elsewhere: the file's record counts.
            for session in [place, DAffine3::IDENTITY] {
                let (got, json) = apply(&ifc, session, &edit(&dxf));
                assert!(json.contains("\"status\":\"applied\""), "{json}");
                for (a, b) in bar_box(wanted.clone()).iter().zip(bar_box(got)) {
                    assert!((a - b).abs() < 1e-5, "{a} {b} {json}");
                }
            }
        }
        // Applying it again changes nothing.
        let (once, _) = apply(&ifc, place, &move_bar(&dxf, 0.2, 0.03));
        let (twice, json) = apply(&once, place, &move_bar(&dxf, 0.2, 0.03));
        assert!(json.contains("already-applied"), "{json}");
        assert!(once == twice);
    }
}

#[test]
fn an_oblique_section_far_from_the_origin_bends_a_bar_where_it_was_drawn() {
    // A file with UTM coordinates in its geometry, cut 30 degrees off its axes.
    let (x, y) = (440_290.0, 4_474_250.0);
    let ifc = bar_ifc(x, y);
    let mut model = LoadedModel::open(ifc.clone()).unwrap();
    let normal = DVec3::new(30f64.to_radians().cos(), 30f64.to_radians().sin(), 0.0);
    let origin = DVec3::new(x + 1.0, y, 0.0);
    let s = origin.dot(normal);
    let ids = model.cull_elements_by_slab(normal.x, normal.y, s, s + 0.02, 0.05);
    let chunk = model.slab_chunk_for_elements(&ids, None);
    let mut store = ClashBatchStore::new();
    assert!(store.add_section_chunk(0, &chunk));
    let out = store.finish_section(
        origin.to_array(), normal.to_array(), 0.02,
        vec![(0, 100, GUID.to_string())], vec!["me".to_string()], vec![],
        vec![origin.to_array()], None, "me".to_string(), 1.0, "0".to_string(), s, s + 0.02, vec![],
    );
    let dxf = bend_bar(&String::from_utf8(out.dxf_bytes).unwrap());
    let (got, json) = apply(&ifc, DAffine3::IDENTITY, &dxf);
    assert!(json.contains("\"status\":\"applied\""), "{json}");
    let b = bar_box(got);
    let far = corners(&b).map(|c| (c - origin).length()).fold(0.0, f64::max);
    assert!(far < 1.0, "the bar went {far} m away");
}

#[test]
fn a_lost_record_or_an_older_drawing_of_a_moved_model_is_refused() {
    let at = DVec3::new(1.0, 0.0, 0.0);
    let ifc = bar_ifc(0.0, 0.0);
    let place = turned(2.12, 32.08, 1.3);
    let dxf = move_bar(&section(&ifc, place, at, "me"), 0.2, 0.0);
    for broken in [dxf.replace("col=2", "col=9"), dxf.replace("GUBIM_PLACE model=me", "GUBIM_PLACE model=you")] {
        let (same, json) = apply(&ifc, place, &broken);
        assert!(json.contains("invalid-placement") && same == ifc, "{json}");
    }
    // Drawn before placements existed, in the axes of the section's model ("other").
    let old = move_bar(&section(&ifc, DAffine3::IDENTITY, at, "me"), 0.2, 0.0);
    let (same, json) = apply(&ifc, place, &old);
    assert!(json.contains("invalid-placement") && same == ifc, "{json}");
    let (changed, _) = apply(&ifc, DAffine3::IDENTITY, &old);
    assert!(changed != ifc);
}
