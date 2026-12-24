//! Plan and section cuts, hidden lines, hatching, DXF and SVG export. Owner: DeepSeek (T-050).
//!
//! The crate takes a list of indexed meshes in metres, each tagged with an element, a model
//! and a layer, and never parses IFC. Every failure stays local to its element: it becomes a
//! [`Diagnostic`] and the rest of the drawing carries on.

mod aci;
mod clash_dxf;
mod cut;
mod developed;
mod dimension;
mod dxf;
mod fixed;
mod geom;
mod hatch;
mod project;
mod roundtrip;
mod section_grid;
mod space;
mod svg;
mod text;

pub use aci::nearest_aci;
pub use clash_dxf::{
    ClashBlockA, ClashDxfMeta, ClashMarker2D, ClashSectionSheet, GridLayoutCell, GridMergeOptions,
    GridMergeResult, MasterGridWriter, build_clash_section_sheet, merge_drawings_grid, to_clash_dxf,
};
pub use cut::{Axis, Cut, Frame, Look};
pub use developed::DevelopedAlignment;
pub use dimension::OverallDimensions;
pub use dxf::{DxfOptions, to_dxf, to_dxf_with};
pub use geom::{Loop, Segment};
pub use hatch::HatchStyle;
pub use roundtrip::{
    DxfRoundTripDiff, DxfRoundTripEdit, ParsedClashMeta, RejectedDxfEdit, parse_clash_dxf_edits,
};
pub use section_grid::{decode_grid_cell, encode_grid_cell, section_grid_sheet};
pub use space::{AreaSource, SpaceInput, SpaceLabel};
pub use svg::{SvgOptions, to_svg, to_svg_with};

use ifc_geometry::Mesh;

/// Something skipped or degraded on one element of one model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub model_id: u32,
    pub element_id: u32,
    pub code: &'static str,
    pub message: String,
}

/// One mesh to draw.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DrawingMesh {
    pub model_id: u32,
    pub element_id: u32,
    /// Layer or material name, straight from the file: untrusted text.
    pub layer: String,
    pub mesh: Mesh,
    /// The caller's `IfcFillAreaStyleHatching`, one style per row of lines. Empty: the layer
    /// name's rule.
    pub hatch: Vec<HatchStyle>,
}

impl DrawingMesh {
    pub fn new(model_id: u32, element_id: u32, layer: impl Into<String>, mesh: Mesh) -> Self {
        Self {
            model_id,
            element_id,
            layer: layer.into(),
            mesh,
            hatch: Vec::new(),
        }
    }
}

/// What to compute. Exporters only serialise what this asked for.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DrawingOptions {
    pub cut: Cut,
    /// How far behind the cut plane the projection reaches, in metres. `None` reaches the
    /// end of the geometry.
    pub depth: Option<f64>,
    /// Visible and hidden lines. Off by default: hidden lines are the expensive part.
    pub include_projection: bool,
    pub include_hatching: bool,
}

impl DrawingOptions {
    pub fn cut_only(cut: Cut) -> Self {
        Self {
            cut,
            depth: None,
            include_projection: false,
            include_hatching: false,
        }
    }
}

/// Everything one layer contributes to the sheet, in drawing coordinates.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Layer {
    pub name: String,
    /// Cut loops: counter-clockwise around material, clockwise around a hole.
    pub loops: Vec<Loop>,
    pub visible: Vec<Segment>,
    pub hidden: Vec<Segment>,
    pub hatch: Vec<Segment>,
    /// Colour by property: cut, visible and hatch lines take this `[r, g, b]`; hidden lines
    /// stay grey. `None` is the plain black drawing.
    pub colour: Option<[u8; 3]>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Drawing {
    pub frame: Frame,
    /// The projection depth the drawing was generated with, after validation.
    pub depth: Option<f64>,
    pub layers: Vec<Layer>,
    /// Labels for `IfcSpace` elements cut by a plan. Empty for non-plans or when none were passed.
    pub spaces: Vec<SpaceLabel>,
    /// Optional overall bounding-box dimensions on two sides of the plan.
    pub dimensions: Option<OverallDimensions>,
    pub diagnostics: Vec<Diagnostic>,
}

impl Drawing {
    /// Computes overall bounding-box dimensions from the drawing's geometry layers.
    pub fn compute_overall_dimensions(&mut self) {
        self.dimensions = dimension::compute_overall(&self.layers);
    }

    /// The same drawing in other units, for an export in millimetres.
    pub fn scaled(&self, factor: f64) -> Self {
        let segments = |list: &[Segment]| -> Vec<Segment> {
            list.iter().map(|item| Segment::new(item.a * factor, item.b * factor)).collect()
        };
        let mut scaled = self.clone();
        for layer in &mut scaled.layers {
            for ring in &mut layer.loops {
                ring.points.iter_mut().for_each(|point| *point *= factor);
            }
            layer.visible = segments(&layer.visible);
            layer.hidden = segments(&layer.hidden);
            layer.hatch = segments(&layer.hatch);
        }
        for label in &mut scaled.spaces {
            label.position *= factor;
        }
        if let Some(dims) = &mut scaled.dimensions {
            dims.min *= factor;
            dims.max *= factor;
        }
        scaled
    }

    /// Exact 2D bounding box `(min, max)` across all geometry layers, space labels, and dimensions.
    pub fn bounds_2d(&self) -> Option<(glam::DVec2, glam::DVec2)> {
        let mut low = glam::DVec2::splat(f64::INFINITY);
        let mut high = glam::DVec2::splat(f64::NEG_INFINITY);
        let mut take = |p: glam::DVec2| {
            if p.is_finite() {
                low = low.min(p);
                high = high.max(p);
            }
        };
        for layer in &self.layers {
            for ring in &layer.loops {
                for &p in &ring.points {
                    take(p);
                }
            }
            for seg in layer
                .visible
                .iter()
                .chain(&layer.hidden)
                .chain(&layer.hatch)
            {
                take(seg.a);
                take(seg.b);
            }
        }
        for space in &self.spaces {
            take(space.position);
        }
        if let Some(dims) = self.dimensions {
            take(dims.min);
            take(dims.max);
        }
        (low.x <= high.x && low.y <= high.y).then_some((low, high))
    }

    /// Translates every 2D coordinate in the drawing by `delta`.
    pub fn translated(&self, delta: glam::DVec2) -> Self {
        let mut moved = self.clone();
        for layer in &mut moved.layers {
            for ring in &mut layer.loops {
                for p in &mut ring.points {
                    *p += delta;
                }
            }
            for seg in layer
                .visible
                .iter_mut()
                .chain(&mut layer.hidden)
                .chain(&mut layer.hatch)
            {
                seg.a += delta;
                seg.b += delta;
            }
        }
        for space in &mut moved.spaces {
            space.position += delta;
        }
        if let Some(dims) = &mut moved.dimensions {
            dims.min += delta;
            dims.max += delta;
        }
        moved
    }

    /// Normalizes the drawing so its 2D bounding box starts at `(0, 0)` in metres.
    /// Returns `(normalized_drawing, original_min_corner)`.
    pub fn normalized_to_origin(&self) -> (Self, glam::DVec2) {
        match self.bounds_2d() {
            Some((low, _)) => (self.translated(-low), low),
            None => (self.clone(), glam::DVec2::ZERO),
        }
    }
}

/// Fast slab slice without hidden-line occlusion (F3, `docs/12_clash_alignment_dxf.md` §3.4):
/// - When `depth <= 0.0`: cut loops only (`cut::cut_mesh`), zero projection.
/// - When `depth > 0.0`: cut loops at the front plane + unoccluded feature edges clipped to
///   `[0, depth]`, skipping occluder BVH construction and queries (~80–90% faster, nothing hidden).
pub fn draw_slab_unoccluded(meshes: &[DrawingMesh], cut: Cut, depth: f64) -> Drawing {
    let mut diagnostics = Diagnostics::new();
    let Some(frame) = Frame::of(cut) else {
        diagnostics.add(0, 0, "bad-cut", "the cut position is not finite".into());
        return Drawing {
            frame: Frame::of(Cut::Plan { z: 0.0 }).expect("an identity frame is finite"),
            depth: Some(0.0),
            layers: Vec::new(),
            spaces: Vec::new(),
            dimensions: None,
            diagnostics: diagnostics.entries,
        };
    };

    let clean_depth = if depth.is_finite() && depth > 0.0 {
        depth
    } else {
        0.0
    };
    let project_slab = clean_depth > 0.0;
    let mut scratch = project::FeatureScratch::default();
    let mut layers: std::collections::BTreeMap<String, Layer> = std::collections::BTreeMap::new();

    for item in meshes {
        let mut near = f64::INFINITY;
        let mut far = f64::NEG_INFINITY;
        for &pos in &item.mesh.positions {
            let d = frame.depth(pos);
            if d.is_finite() {
                near = near.min(d);
                far = far.max(d);
            }
        }
        // Skip sub-meshes lying strictly outside the section slab [0, clean_depth].
        if near > clean_depth + 1e-6 || far < -1e-6 {
            continue;
        }

        let layer = layers
            .entry(item.layer.clone())
            .or_insert_with(|| Layer {
                name: item.layer.clone(),
                ..Layer::default()
            });

        // Only cut against the front plane (depth == 0) when the mesh straddles or touches it.
        if near <= 1e-6 && far >= -1e-6 {
            let mut loops = Vec::new();
            let report = cut::cut_mesh(&item.mesh, &frame, &mut loops);
            if report.non_finite > 0 {
                diagnostics.add(
                    item.model_id,
                    item.element_id,
                    "non-finite-coordinate",
                    "the cut skipped triangles with a coordinate that is not finite".into(),
                );
            }
            if report.truncated {
                diagnostics.add(
                    item.model_id,
                    item.element_id,
                    "cut-truncated",
                    "the cut reached its segment limit and stopped".into(),
                );
            }
            if report.open_loops > 0 {
                diagnostics.add(
                    item.model_id,
                    item.element_id,
                    "open-cut-loop",
                    "the cut could not close a loop, which a watertight mesh would".into(),
                );
            }
            layer.loops.extend(loops);
        }

        if project_slab {
            let report = project::project_mesh_unoccluded(
                &item.mesh,
                &frame,
                Some(clean_depth),
                &mut scratch,
                &mut layer.visible,
            );
            note_projection(&mut diagnostics, item, &report);
        }
    }

    if project_slab {
        let mut empty_hidden = Vec::new();
        for layer in layers.values_mut() {
            project::merge_lines(&mut layer.visible, &mut empty_hidden);
        }
    }

    Drawing {
        frame,
        depth: Some(clean_depth),
        layers: layers.into_values().collect(),
        spaces: Vec::new(),
        dimensions: None,
        diagnostics: diagnostics.entries,
    }
}

/// Collects one diagnostic per element and code: a mesh with a million bad triangles must not
/// fill memory with a million identical lines.
pub(crate) struct Diagnostics {
    entries: Vec<Diagnostic>,
    seen: std::collections::BTreeSet<(u32, u32, &'static str)>,
}

/// Diagnostics one drawing may hold before the rest are dropped.
const MAX_DIAGNOSTICS: usize = 512;

impl Diagnostics {
    fn new() -> Self {
        Self {
            entries: Vec::new(),
            seen: std::collections::BTreeSet::new(),
        }
    }

    fn add(&mut self, model_id: u32, element_id: u32, code: &'static str, message: String) {
        if self.entries.len() >= MAX_DIAGNOSTICS {
            return;
        }
        if self.seen.insert((model_id, element_id, code)) {
            self.entries.push(Diagnostic {
                model_id,
                element_id,
                code,
                message,
            });
        }
    }
}

/// Records what the projection had to skip.
fn note_projection(
    diagnostics: &mut Diagnostics,
    item: &DrawingMesh,
    report: &project::ProjectReport,
) {
    if report.non_finite > 0 {
        diagnostics.add(
            item.model_id,
            item.element_id,
            "non-finite-coordinate",
            "the projection skipped triangles with a coordinate that is not finite".into(),
        );
    }
    if report.too_large {
        diagnostics.add(
            item.model_id,
            item.element_id,
            "projection-skipped",
            "the element has too many triangles and is not projected".into(),
        );
    }
    if report.truncated {
        diagnostics.add(
            item.model_id,
            item.element_id,
            "projection-truncated",
            "the projection reached its work limit and stopped".into(),
        );
    }
}

pub fn draw(meshes: &[DrawingMesh], options: &DrawingOptions) -> Drawing {
    draw_with_spaces(meshes, &[], options)
}

/// Like [`draw`], plus optional `IfcSpace` inputs whose name and area are labelled on plan cuts.
pub fn draw_with_spaces(
    meshes: &[DrawingMesh],
    space_inputs: &[SpaceInput],
    options: &DrawingOptions,
) -> Drawing {
    let mut diagnostics = Diagnostics::new();
    let Some(frame) = Frame::of(options.cut) else {
        diagnostics.add(0, 0, "bad-cut", "the cut position is not finite".into());
        return Drawing {
            frame: Frame::of(Cut::Plan { z: 0.0 }).expect("an identity frame is finite"),
            depth: None,
            layers: Vec::new(),
            spaces: Vec::new(),
            dimensions: None,
            diagnostics: diagnostics.entries,
        };
    };
    let depth = match options.depth {
        Some(depth) if !depth.is_finite() || depth < 0.0 => {
            diagnostics.add(0, 0, "bad-depth", format!("depth {depth} is not a length"));
            None
        }
        depth => depth,
    };

    // Sorted by name through a tree, so the sheet never depends on hash order.
    let mut layers: std::collections::BTreeMap<String, Layer> = std::collections::BTreeMap::new();

    let mut grid = options.include_projection.then(|| {
        project::Occluders::new(meshes.iter().map(|item| item.mesh.triangles.len()).sum())
    });
    if let Some(grid) = grid.as_mut() {
        for item in meshes {
            let report = project::add_occluders(&item.mesh, &frame, depth, grid);
            note_projection(&mut diagnostics, item, &report);
        }
        grid.finish();
    }

    for item in meshes {
        let layer = layers
            .entry(item.layer.clone())
            .or_insert_with(|| Layer {
                name: item.layer.clone(),
                ..Layer::default()
            });
        let mut loops = Vec::new();
        let report = cut::cut_mesh(&item.mesh, &frame, &mut loops);
        if report.non_finite > 0 {
            diagnostics.add(
                item.model_id,
                item.element_id,
                "non-finite-coordinate",
                "the cut skipped triangles with a coordinate that is not finite".into(),
            );
        }
        if report.truncated {
            diagnostics.add(
                item.model_id,
                item.element_id,
                "cut-truncated",
                "the cut reached its segment limit and stopped".into(),
            );
        }
        if report.open_loops > 0 {
            diagnostics.add(
                item.model_id,
                item.element_id,
                "open-cut-loop",
                "the cut could not close a loop, which a watertight mesh would".into(),
            );
        }
        if options.include_hatching {
            let report = hatch::hatch_loops(&loops, &item.hatch, &item.layer, &mut layer.hatch);
            if report.bad_style {
                diagnostics.add(
                    item.model_id,
                    item.element_id,
                    "bad-hatch-style",
                    "the given hatch has no usable angle or spacing".into(),
                );
            }
            if report.truncated {
                diagnostics.add(
                    item.model_id,
                    item.element_id,
                    "hatch-truncated",
                    "the hatch reached its line limit and stopped".into(),
                );
            }
        }
        layer.loops.extend(loops);

        if let Some(grid) = grid.as_mut() {
            let report = project::project_mesh(
                &item.mesh,
                &frame,
                depth,
                grid,
                &mut layer.visible,
                &mut layer.hidden,
            );
            note_projection(&mut diagnostics, item, &report);
        }
    }

    if options.include_projection {
        for layer in layers.values_mut() {
            project::merge_lines(&mut layer.visible, &mut layer.hidden);
        }
    }

    let spaces = if matches!(options.cut, Cut::Plan { .. }) && !space_inputs.is_empty() {
        space::extract_space_labels(space_inputs, &frame)
    } else {
        Vec::new()
    };

    // A layer nothing reached is still a layer: the caller asked for it.
    Drawing {
        frame,
        depth,
        layers: layers.into_values().collect(),
        spaces,
        dimensions: None,
        diagnostics: diagnostics.entries,
    }
}

/// Shared by the exporters: nothing is written for a mesh whose layer has no geometry.
pub(crate) fn used_layers(drawing: &Drawing) -> impl Iterator<Item = &Layer> {
    drawing.layers.iter().filter(|layer| {
        !layer.loops.is_empty()
            || !layer.visible.is_empty()
            || !layer.hidden.is_empty()
            || !layer.hatch.is_empty()
    })
}
