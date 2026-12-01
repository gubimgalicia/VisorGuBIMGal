//! Combined master grid DXF of plain section drawings (a LandXML batch of PK cross-sections).
//!
//! Each section is cut in a Worker of its own; its 2D result arrives here as a grid cell
//! (`Sheet::grid_cell`). Only the 2D sheets are kept, and the master grid is streamed out in
//! bounded chunks exactly like the clash master grid, freeing each cell once written.

use cad_slicer::{
    ClashSectionSheet, GridMergeOptions, MasterGridWriter, decode_grid_cell, section_grid_sheet,
};

#[derive(Default)]
pub struct SectionGridStore {
    sheets: Vec<ClashSectionSheet>,
    master: Option<MasterGridWriter>,
}

impl SectionGridStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds one section from its grid cell bytes. `false` when the bytes are not a grid cell.
    pub fn add_cell(&mut self, cell: &[u8], pk_m: f64, pk_label: String, title: String) -> bool {
        let Some(drawing) = decode_grid_cell(cell) else {
            return false;
        };
        self.sheets
            .push(section_grid_sheet(&drawing, pk_m, pk_label, title));
        true
    }

    /// Lays out the grid over every added section; the bytes then come from [`Self::next_chunk`].
    pub fn begin(
        &mut self,
        columns: Option<usize>,
        margin_m: f64,
        include_hidden: bool,
        include_hatch: bool,
    ) {
        let options = GridMergeOptions {
            columns,
            margin_m: if margin_m.is_finite() && margin_m > 0.0 {
                margin_m
            } else {
                1.0
            },
            include_hidden,
            include_hatch,
            clash_layers: false,
            ..GridMergeOptions::default()
        };
        self.master = Some(MasterGridWriter::new(&self.sheets, &options));
    }

    /// The next piece of the master grid DXF (whole cells, about `target_bytes`), or `None` once
    /// the file is complete; the sections are dropped after the last piece.
    pub fn next_chunk(&mut self, target_bytes: usize) -> Option<Vec<u8>> {
        let writer = self.master.as_mut()?;
        let before = writer.cells_written();
        let Some(chunk) = writer.next_chunk(&self.sheets, target_bytes.max(1)) else {
            self.clear();
            return None;
        };
        let after = writer.cells_written();
        for cell in &writer.cells()[before..after] {
            if let Some(sheet) = self.sheets.get_mut(cell.index) {
                sheet.drawing.layers = Vec::new();
            }
        }
        Some(chunk)
    }

    pub fn section_count(&self) -> usize {
        self.sheets.len()
    }

    pub fn clear(&mut self) {
        self.master = None;
        self.sheets = Vec::new();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cad_slicer::{Cut, DrawingMesh, DrawingOptions, draw, encode_grid_cell};
    use glam::DVec3;
    use ifc_geometry::Mesh;

    fn cell(x: f64) -> Vec<u8> {
        let mesh = Mesh::cuboid(DVec3::ZERO, DVec3::new(20.0, 4.0, 1.0));
        let drawing = draw(
            &[DrawingMesh::new(0, 1, "IfcSlab", mesh)],
            &DrawingOptions {
                cut: Cut::Plane {
                    origin: DVec3::new(x, 2.0, 0.5),
                    normal: DVec3::X,
                },
                depth: Some(0.0),
                include_projection: true,
                include_hatching: true,
            },
        );
        encode_grid_cell(&drawing)
    }

    #[test]
    fn streams_one_master_grid_and_then_forgets_the_sections() {
        let mut store = SectionGridStore::new();
        assert!(!store.add_cell(b"not a cell", 0.0, String::new(), String::new()));
        for (i, x) in [3.0, 1.0, 2.0].into_iter().enumerate() {
            assert!(store.add_cell(&cell(x), x, format!("0+00{x}"), format!("PK {i}")));
        }
        assert_eq!(store.section_count(), 3);
        store.begin(None, 1.0, true, true);
        let mut bytes = Vec::new();
        let mut chunks = 0;
        while let Some(chunk) = store.next_chunk(1) {
            bytes.extend_from_slice(&chunk);
            chunks += 1;
        }
        // The header alone, then one cell per chunk, the last one closing the file.
        assert_eq!(chunks, 4);
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("GUBIM_MASTER_GRID sections=3 units=m"));
        assert!(text.ends_with("0\r\nEOF\r\n"));
        assert!(!text.contains("CLASH_A"));
        assert_eq!(store.section_count(), 0);
        assert!(store.next_chunk(1).is_none());
    }
}
