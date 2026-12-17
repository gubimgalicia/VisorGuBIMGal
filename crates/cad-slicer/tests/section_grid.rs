//! Plain section drawings in the master grid DXF: the grid cell wire format and the grid's
//! optional hidden and hatch lines.

mod common;

use cad_slicer::{
    Cut, Drawing, DrawingMesh, DrawingOptions, GridMergeOptions, decode_grid_cell, draw,
    encode_grid_cell, merge_drawings_grid, section_grid_sheet,
};
use common::{cuboid, v};

/// A deck cut across at `x`, with a pier 2-3 m behind the cut that the deck partly hides.
fn section(x: f64, depth: Option<f64>) -> Drawing {
    let meshes = vec![
        DrawingMesh::new(0, 1, "IfcSlab", cuboid(v(0.0, 0.0, 0.0), v(20.0, 4.0, 1.0))),
        DrawingMesh::new(
            0,
            2,
            "IfcColumn",
            cuboid(v(x + 2.0, 1.0, -3.0), v(x + 3.0, 3.0, 0.5)),
        ),
    ];
    let drawing = draw(
        &meshes,
        &DrawingOptions {
            cut: Cut::Plane {
                origin: v(x, 2.0, 0.5),
                normal: v(1.0, 0.0, 0.0),
            },
            depth,
            include_projection: true,
            include_hatching: true,
        },
    );
    assert!(drawing.diagnostics.is_empty(), "{:?}", drawing.diagnostics);
    drawing
}

fn count(text: &str, needle: &str) -> usize {
    text.matches(needle).count()
}

#[test]
fn a_grid_cell_round_trips_frame_depth_and_every_geometry_layer() {
    for depth in [None, Some(0.0), Some(2.5)] {
        let drawing = section(5.0, depth);
        let decoded = decode_grid_cell(&encode_grid_cell(&drawing)).expect("decodes");
        assert_eq!(decoded.frame, drawing.frame);
        assert_eq!(decoded.depth, drawing.depth);
        assert_eq!(decoded.layers, drawing.layers);
    }
    // A layer coloured by property keeps its colour through the cell.
    let mut coloured = section(5.0, None);
    coloured.layers[0].colour = Some([20, 184, 166]);
    let decoded = decode_grid_cell(&encode_grid_cell(&coloured)).expect("decodes");
    assert_eq!(decoded.layers, coloured.layers);
    // The fixture has what the grid must carry: hatch on the cut deck, the pier hidden behind it.
    let drawing = section(5.0, None);
    assert!(drawing.layers.iter().any(|l| !l.hatch.is_empty()));
    assert!(drawing.layers.iter().any(|l| !l.hidden.is_empty()));
}

#[test]
fn a_malformed_grid_cell_is_refused_without_panicking() {
    let bytes = encode_grid_cell(&section(5.0, None));
    assert!(decode_grid_cell(&[]).is_none());
    assert!(decode_grid_cell(b"XXXX").is_none());
    for cut in [4, 20, 100, bytes.len() - 1] {
        assert!(
            decode_grid_cell(&bytes[..cut]).is_none(),
            "truncated at {cut}"
        );
    }
    let mut trailing = bytes.clone();
    trailing.push(0);
    assert!(decode_grid_cell(&trailing).is_none());
    // A layer count far past what the bytes hold must not reserve memory for it.
    let mut huge = bytes[..4 + 13 * 8].to_vec();
    huge.extend_from_slice(&u32::MAX.to_le_bytes());
    assert!(decode_grid_cell(&huge).is_none());
}

#[test]
fn section_sheets_sit_at_the_origin_with_their_title_and_axis() {
    let drawing = section(5.0, Some(0.0));
    let sheet = section_grid_sheet(&drawing, 105.0, "0+105.000", "PK 0+105.000 (prof. 0.000 m)");
    let (low, high) = sheet.drawing.bounds_2d().expect("geometry");
    assert!(low.x >= -1e-9 && low.y >= -1e-9, "{low:?}");
    assert!(high.x <= sheet.width_m + 1e-9 && high.y <= sheet.height_m + 1e-9);
    let axis = sheet.alignment_axis_x.expect("axis");
    assert!((0.0..=sheet.width_m).contains(&axis));
    // The deck is 4 m wide and the cut stands on its centreline.
    assert!((axis - 2.0).abs() < 1e-9, "axis at {axis}");
    assert_eq!(
        sheet.grid_title.as_deref(),
        Some("PK 0+105.000 (prof. 0.000 m)")
    );
}

#[test]
fn the_master_grid_writes_hidden_and_hatch_lines_only_when_asked() {
    let sheets: Vec<_> = (0..6)
        .map(|i| {
            let x = 2.0 + i as f64 * 2.0;
            section_grid_sheet(
                &section(x, None),
                x,
                format!("0+{x:07.3}"),
                format!("PK 0+{x:07.3} (prof. sin límite)"),
            )
        })
        .collect();

    let plain = String::from_utf8_lossy(
        &merge_drawings_grid(&sheets, &GridMergeOptions::default()).dxf_bytes,
    )
    .into_owned();
    assert!(!plain.contains("DASHED"));
    assert!(!plain.contains("-HIDDEN"));

    let full = merge_drawings_grid(
        &sheets,
        &GridMergeOptions {
            include_hidden: true,
            include_hatch: true,
            clash_layers: false,
            ..GridMergeOptions::default()
        },
    );
    let text = String::from_utf8_lossy(&full.dxf_bytes).into_owned();
    assert!(text.contains("GUBIM_MASTER_GRID sections=6 units=m"));
    assert!(text.ends_with("0\r\nEOF\r\n"));
    // The dashed linetype is defined, and each hidden layer uses it.
    assert!(text.contains("LTYPE\r\n2\r\nDASHED"));
    let hidden_layers: Vec<&str> = sheets
        .iter()
        .flat_map(|s| &s.drawing.layers)
        .filter(|l| !l.hidden.is_empty())
        .map(|l| l.name.as_str())
        .collect();
    assert!(!hidden_layers.is_empty());
    for name in hidden_layers {
        let entry = format!("2\r\n{name}-HIDDEN\r\n70\r\n0\r\n62\r\n8\r\n6\r\nDASHED");
        assert!(text.contains(&entry), "{name}-HIDDEN is not a dashed layer");
    }
    // A section grid defines none of the clash-only layers; a clash grid keeps them.
    for clash_only in ["CLASH_A", "CLASH_B", "CLASH_MARKER"] {
        assert!(
            !text.contains(&format!("2\r\n{clash_only}\r\n")),
            "{clash_only}"
        );
        assert!(
            plain.contains(&format!("2\r\n{clash_only}\r\n")),
            "{clash_only}"
        );
    }
    assert!(text.contains("2\r\nALIGNMENT_AXIS\r\n"));
    // Every section's title, in PK order, CP1252-encoded.
    assert_eq!(count(&text, "(prof. sin l"), 6);
    assert!(text.find("PK 0+002.000").unwrap() < text.find("PK 0+012.000").unwrap());

    // Each sheet's hatch and hidden lines are all there: one LINE entity per segment.
    let expected_extra: usize = sheets
        .iter()
        .flat_map(|s| &s.drawing.layers)
        .map(|l| l.hatch.len() + l.hidden.len())
        .sum();
    assert!(expected_extra > 0);
    assert_eq!(
        count(&text, "\r\nLINE\r\n") - count(&plain, "\r\nLINE\r\n"),
        expected_extra
    );

    // Cells never overlap.
    for (i, a) in full.cells.iter().enumerate() {
        for b in &full.cells[i + 1..] {
            let apart = a.frame_max.x <= b.frame_min.x
                || b.frame_max.x <= a.frame_min.x
                || a.frame_max.y <= b.frame_min.y
                || b.frame_max.y <= a.frame_min.y;
            assert!(apart, "{a:?} overlaps {b:?}");
        }
    }
}

#[test]
fn the_master_grid_gives_a_coloured_layer_its_index_colour() {
    let mut drawing = section(4.0, None);
    for layer in &mut drawing.layers {
        if layer.name == "IfcSlab" {
            layer.colour = Some([255, 0, 0]);
        }
    }
    let sheets = vec![section_grid_sheet(&drawing, 4.0, "0+004", "PK 0+004")];
    let text = String::from_utf8_lossy(
        &merge_drawings_grid(&sheets, &GridMergeOptions::default()).dxf_bytes,
    )
    .into_owned();
    // Index 1 is the clash layers' red, so the red layer takes 10, the same red of its own.
    assert!(text.contains("2\r\nIfcSlab\r\n70\r\n0\r\n62\r\n10\r\n"), "{text}");
    assert!(text.contains("2\r\nIfcColumn\r\n70\r\n0\r\n62\r\n7\r\n"), "{text}");
}
