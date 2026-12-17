//! Drawings across per-model Workers: `docs/05` section 6.
//!
//! Each model turns its elements into frame-space chunks. One `Sheet`, in a Worker of its own,
//! gathers them and runs `cad_slicer::draw` once, so hidden lines work across models.

use crate::encode::severity;
use crate::json::{Object, ToJson, to_json};
use cad_slicer::{
    Axis, Cut, DevelopedAlignment, Drawing, DrawingMesh, DrawingOptions, DxfOptions, Frame,
    HatchStyle, Look, SpaceInput, SvgOptions, draw_with_spaces, to_dxf_with, to_svg_with,
};
use glam::{DMat4, DVec3};
use ifc_geometry::{ElementGeometry, Mesh, ModelEvaluator};
use spatial_tree::{Hatching, MAX_HATCH_ROWS, ModelData};
use std::collections::HashMap;

/// Words of an axial request before the optional transform.
const AXIAL_REQUEST_WORDS: usize = 7;
/// Words of an arbitrary plane request before the optional transform.
const PLANE_REQUEST_WORDS: usize = 11;
/// Minimum header words of a developed alignment elevation request (L3, `kind = 4.0`).
const DEVELOPED_HEADER_WORDS: usize = 10;
/// Cap on alignment polyline samples accepted from untrusted input.
const MAX_DEVELOPED_SAMPLES: usize = 100_000;

/// Cap on colour groups accepted from untrusted input.
const MAX_COLOUR_GROUPS: usize = 4096;
/// Longest colour group label kept, in bytes; DXF trims layer names much further anyway.
const MAX_COLOUR_LABEL: usize = 255;

/// Sentinel `part` tag distinguishing an `IfcSpace` label record from a normal element mesh record.
const SPACE_RECORD_PART: u32 = u32::MAX;

/// What a drawing asks for, as the flat numbers the Worker sends. See `drawingRequest.ts`.
#[derive(Debug, Clone, PartialEq)]
pub struct DrawingRequest {
    pub options: DrawingOptions,
    pub include_hidden: bool,
    pub include_space_labels: bool,
    pub include_dimensions: bool,
    /// Frame coordinates from model metres, for a `map` frame.
    pub transform: Option<DMat4>,
    /// Present for L3 developed longitudinal elevations (`kind = 4.0`).
    pub developed: Option<DevelopedAlignment>,
    /// Colour by property. Not part of the flat numbers: set with [`Self::with_colouring`].
    pub colouring: Option<Box<LayerColouring>>,
}

/// Colour by property: each listed element goes on the layer named after its group's label,
/// and the sheet gives that layer the group's colour. Elements left out keep their material
/// layer, in black.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct LayerColouring {
    labels: Vec<String>,
    colours: Vec<[u8; 3]>,
    /// `expressId` to group index. The sheet's copy has none: it only colours layers.
    elements: HashMap<u32, u32>,
}

impl LayerColouring {
    /// `colours` packs each group as `0xRRGGBB`, one per label. `element_groups` is flat
    /// `[expressId, group, ...]`. `None` when the lists disagree or a group is out of range, so
    /// a bad colouring never reaches the drawing half-applied.
    pub fn from_wire(labels: Vec<String>, colours: &[u32], element_groups: &[u32]) -> Option<Self> {
        if labels.is_empty()
            || labels.len() > MAX_COLOUR_GROUPS
            || labels.len() != colours.len()
            || !element_groups.len().is_multiple_of(2)
        {
            return None;
        }
        let labels = labels.into_iter().map(|label| clip_label(&label)).collect();
        let colours = colours
            .iter()
            .map(|rgb| [(rgb >> 16) as u8, (rgb >> 8) as u8, *rgb as u8])
            .collect::<Vec<_>>();
        let mut elements = HashMap::with_capacity(element_groups.len() / 2);
        for [express_id, group] in element_groups.as_chunks::<2>().0 {
            if *group as usize >= colours.len() {
                return None;
            }
            elements.insert(*express_id, *group);
        }
        Some(Self { labels, colours, elements })
    }

    /// The layer an element goes on, when it has a group.
    pub fn label_of(&self, express_id: u32) -> Option<&str> {
        let group = *self.elements.get(&express_id)?;
        self.labels.get(group as usize).map(String::as_str)
    }

    /// Gives every layer named after a group that group's colour.
    pub fn colour_layers(&self, drawing: &mut Drawing) {
        let by_label: HashMap<&str, [u8; 3]> = self
            .labels
            .iter()
            .map(String::as_str)
            .zip(self.colours.iter().copied())
            .collect();
        for layer in &mut drawing.layers {
            layer.colour = by_label.get(layer.name.as_str()).copied();
        }
    }
}

/// A label cut to [`MAX_COLOUR_LABEL`] bytes on a character boundary; an empty one is `-`.
fn clip_label(label: &str) -> String {
    let label = label.trim();
    if label.is_empty() {
        return "-".to_string();
    }
    let mut end = label.len().min(MAX_COLOUR_LABEL);
    while !label.is_char_boundary(end) {
        end -= 1;
    }
    label[..end].to_string()
}

impl DrawingRequest {
    /// Axial cuts: `[kind, position, look, depth, projection, flags, hidden, ...transform]`,
    /// where `kind` is 0 for a plan and 1 or 2 for sections on X and Y, and `flags` packs
    /// hatching (bit 0 = 1) and space labels (bit 1 = 2).
    /// Plane cuts: `[3, ox, oy, oz, nx, ny, nz, depth, projection, flags, hidden, ...transform]`.
    /// Developed elevation (L3):
    /// `[4, start_pk, end_pk, lateral_offset, look_right, depth, projection, flags, hidden,
    ///   has_transform, ...optional 16 mat4, sample_count, s0, x0, y0, ...]`.
    /// A NaN depth means no limit.
    pub fn decode(words: &[f64]) -> Option<Self> {
        let kind = *words.first()?;
        if kind == 4.0 {
            return Self::decode_developed(words);
        }
        let (cut, rest) = match kind {
            0.0 => {
                if words.len() != AXIAL_REQUEST_WORDS && words.len() != AXIAL_REQUEST_WORDS + 16 {
                    return None;
                }
                (Cut::Plan { z: words[1] }, &words[3..])
            }
            1.0 | 2.0 => {
                if words.len() != AXIAL_REQUEST_WORDS && words.len() != AXIAL_REQUEST_WORDS + 16 {
                    return None;
                }
                let axis = if kind == 1.0 { Axis::X } else { Axis::Y };
                let look = if words[2] > 0.0 { Look::Positive } else { Look::Negative };
                (Cut::Section { axis, position: words[1], look }, &words[3..])
            }
            3.0 => {
                if words.len() != PLANE_REQUEST_WORDS && words.len() != PLANE_REQUEST_WORDS + 16 {
                    return None;
                }
                let origin = DVec3::new(words[1], words[2], words[3]);
                let normal = DVec3::new(words[4], words[5], words[6]);
                (Cut::Plane { origin, normal }, &words[7..])
            }
            _ => return None,
        };
        let flags = if rest[2].is_finite() && rest[2] >= 0.0 { rest[2] as u32 } else { 0 };
        let options = DrawingOptions {
            cut,
            depth: (!rest[0].is_nan()).then_some(rest[0]),
            include_projection: rest[1] != 0.0,
            include_hatching: (flags & 1) != 0,
        };
        let transform = (rest.len() > 4)
            .then(|| <[f64; 16]>::try_from(&rest[4..]).ok())
            .flatten()
            .map(|matrix| DMat4::from_cols_array(&matrix));
        Some(Self {
            options,
            include_hidden: rest[3] != 0.0,
            include_space_labels: (flags & 2) != 0,
            include_dimensions: (flags & 4) != 0,
            transform,
            developed: None,
            colouring: None,
        })
    }

    /// The same request, coloured by property.
    pub fn with_colouring(mut self, colouring: Option<LayerColouring>) -> Self {
        self.colouring = colouring.map(Box::new);
        self
    }

    fn decode_developed(words: &[f64]) -> Option<Self> {
        if words.len() < DEVELOPED_HEADER_WORDS + 1 {
            return None;
        }
        let start_pk = words[1];
        let end_pk = words[2];
        let lateral_offset = words[3];
        let look_right = words[4] >= 0.0;
        let depth = (!words[5].is_nan()).then_some(words[5]);
        let include_projection = words[6] != 0.0;
        let flags = if words[7].is_finite() && words[7] >= 0.0 { words[7] as u32 } else { 0 };
        let include_hidden = words[8] != 0.0;
        let has_transform = words[9] != 0.0;

        let mut cursor = DEVELOPED_HEADER_WORDS;
        let transform = if has_transform {
            if words.len() < cursor + 17 {
                return None;
            }
            let matrix = <[f64; 16]>::try_from(&words[cursor..cursor + 16]).ok()?;
            cursor += 16;
            Some(DMat4::from_cols_array(&matrix))
        } else {
            None
        };

        let raw_count = *words.get(cursor)?;
        cursor += 1;
        if !raw_count.is_finite() || raw_count < 2.0 {
            return None;
        }
        let count = raw_count as usize;
        if count > MAX_DEVELOPED_SAMPLES || words.len() != cursor + count.checked_mul(3)? {
            return None;
        }

        let mut samples = Vec::with_capacity(count);
        for i in 0..count {
            let base = cursor + i * 3;
            samples.push([words[base], words[base + 1], words[base + 2]]);
        }
        let developed =
            DevelopedAlignment::from_samples(&samples, start_pk, end_pk, lateral_offset, look_right)?;
        let options = DrawingOptions {
            cut: developed.section_cut(),
            depth,
            include_projection,
            include_hatching: (flags & 1) != 0,
        };
        Some(Self {
            options,
            include_hidden,
            include_space_labels: (flags & 2) != 0,
            include_dimensions: (flags & 4) != 0,
            transform,
            developed: Some(developed),
            colouring: None,
        })
    }
}

fn put_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

/// `[id, part, layer length, layer, hatch rows, (angle, spacing, offset) f64 per row, vertex
/// count, triangle count, positions, triangles]`, little-endian.
pub(crate) fn write_element(
    out: &mut Vec<u8>,
    express_id: u32,
    part: u32,
    layer: &str,
    hatching: &[Hatching],
    mesh: &Mesh,
) {
    put_u32(out, express_id);
    put_u32(out, part);
    put_u32(out, layer.len() as u32);
    out.extend_from_slice(layer.as_bytes());
    put_u32(out, hatching.len() as u32);
    for row in hatching {
        out.extend_from_slice(&row.angle_degrees.to_le_bytes());
        out.extend_from_slice(&row.spacing.to_le_bytes());
        out.extend_from_slice(&row.offset.to_le_bytes());
    }
    put_u32(out, mesh.positions.len() as u32);
    put_u32(out, mesh.triangles.len() as u32);
    for position in &mesh.positions {
        for value in position.to_array() {
            out.extend_from_slice(&value.to_le_bytes());
        }
    }
    for triangle in &mesh.triangles {
        for index in triangle {
            put_u32(out, *index);
        }
    }
}

/// `[id, SPACE_RECORD_PART, name_len, name, quantity_area_m2 (NaN if absent), vertices, triangles, ...]`.
fn write_space(
    out: &mut Vec<u8>,
    express_id: u32,
    name: &str,
    quantity_area_m2: Option<f64>,
    mesh: &Mesh,
) {
    put_u32(out, express_id);
    put_u32(out, SPACE_RECORD_PART);
    put_u32(out, name.len() as u32);
    out.extend_from_slice(name.as_bytes());
    out.extend_from_slice(&quantity_area_m2.unwrap_or(f64::NAN).to_le_bytes());
    put_u32(out, mesh.positions.len() as u32);
    put_u32(out, mesh.triangles.len() as u32);
    for position in &mesh.positions {
        for value in position.to_array() {
            out.extend_from_slice(&value.to_le_bytes());
        }
    }
    for triangle in &mesh.triangles {
        for index in triangle {
            put_u32(out, *index);
        }
    }
}

enum ChunkRecord {
    Element(Item),
    Space(SpaceInput),
}

struct Reader<'a> {
    bytes: &'a [u8],
}

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        if count > self.bytes.len() {
            return None;
        }
        let (head, rest) = self.bytes.split_at(count);
        self.bytes = rest;
        Some(head)
    }

    fn u32(&mut self) -> Option<u32> {
        self.take(4)?.try_into().ok().map(u32::from_le_bytes)
    }

    fn f64(&mut self) -> Option<f64> {
        self.take(8)?.try_into().ok().map(f64::from_le_bytes)
    }

    fn mesh(&mut self) -> Option<Mesh> {
        let vertices = self.u32()? as usize;
        let triangles = self.u32()? as usize;
        if vertices.checked_mul(24)?.checked_add(triangles.checked_mul(12)?)? > self.bytes.len() {
            return None;
        }
        let mut mesh = Mesh {
            positions: Vec::with_capacity(vertices),
            triangles: Vec::with_capacity(triangles),
        };
        for _ in 0..vertices {
            let (x, y, z) = (self.f64()?, self.f64()?, self.f64()?);
            mesh.positions.push(DVec3::new(x, y, z));
        }
        for _ in 0..triangles {
            let triangle = [self.u32()?, self.u32()?, self.u32()?];
            if triangle.iter().any(|index| *index as usize >= vertices) {
                return None;
            }
            mesh.triangles.push(triangle);
        }
        Some(mesh)
    }

    /// Checks the size first: a bad count must not reserve gigabytes.
    fn record(&mut self, model_index: u32) -> Option<ChunkRecord> {
        let express_id = self.u32()?;
        let part = self.u32()?;
        if part == SPACE_RECORD_PART {
            let name_len = self.u32()? as usize;
            let name = String::from_utf8_lossy(self.take(name_len)?).into_owned();
            let raw_area = self.f64()?;
            let quantity_area_m2 = (!raw_area.is_nan()).then_some(raw_area);
            let mesh = self.mesh()?;
            return Some(ChunkRecord::Space(SpaceInput {
                model_id: model_index,
                element_id: express_id,
                name,
                quantity_area_m2,
                mesh,
            }));
        }
        let layer_length = self.u32()? as usize;
        let layer = String::from_utf8_lossy(self.take(layer_length)?).into_owned();
        let rows = self.u32()? as usize;
        if rows > MAX_HATCH_ROWS {
            return None;
        }
        let mut hatch = Vec::with_capacity(rows);
        for _ in 0..rows {
            let (angle, spacing, offset) = (self.f64()?, self.f64()?, self.f64()?);
            hatch.push(HatchStyle::new(angle, spacing).shifted(offset));
        }
        let mesh = self.mesh()?;
        let mut mesh = DrawingMesh::new(model_index, express_id, layer, mesh);
        mesh.hatch = hatch;
        Some(ChunkRecord::Element(Item { part, mesh }))
    }
}

/// Whether anything of an element can reach the sheet: behind the plane, within `depth`, and on
/// the plane itself when nothing is projected. Each corner is in frame coordinates.
fn reaches_sheet(mesh: &Mesh, frame: &Frame, options: &DrawingOptions) -> bool {
    let (mut near, mut far) = (f64::INFINITY, f64::NEG_INFINITY);
    for position in &mesh.positions {
        let depth = frame.depth(*position);
        near = near.min(depth);
        far = far.max(depth);
    }
    if far < 0.0 {
        return false;
    }
    // A depth that is not a length is ignored, and `draw` reports it.
    let limit = options.depth.filter(|limit| *limit >= 0.0);
    if limit.is_some_and(|limit| near > limit) {
        return false;
    }
    options.include_projection || near <= 0.0
}

/// Decodes all element meshes packed by `write_element` inside one chunk.
pub(crate) fn decode_element_chunk(model_index: u32, chunk: &[u8]) -> Option<Vec<DrawingMesh>> {
    let mut reader = Reader { bytes: chunk };
    let mut out = Vec::new();
    while !reader.bytes.is_empty() {
        match reader.record(model_index)? {
            ChunkRecord::Element(item) => out.push(item.mesh),
            ChunkRecord::Space(_) => {}
        }
    }
    Some(out)
}

/// One model's way through a drawing, on an evaluator of its own.
pub struct DrawingStream {
    evaluator: ModelEvaluator<'static>,
    ids: Vec<u32>,
    cursor: usize,
    frame: Option<Frame>,
    request: DrawingRequest,
}

impl DrawingStream {
    pub fn new(evaluator: ModelEvaluator<'static>, request: DrawingRequest) -> Self {
        let ids = evaluator.element_ids();
        let frame = Frame::of(request.options.cut);
        Self { evaluator, ids, cursor: 0, frame, request }
    }

    fn write(&self, geometry: ElementGeometry, data: &ModelData<'_>, out: &mut Vec<u8>) -> usize {
        let Some(frame) = &self.frame else { return 0 };
        let grouped = self.request.colouring.as_ref().and_then(|c| c.label_of(geometry.express_id));
        let layer = match grouped {
            Some(label) => label.to_string(),
            None => data.layer_name(geometry.express_id, &geometry.type_name),
        };
        let hatching = data.layer_hatching(geometry.express_id);
        let mut written = 0;
        for (part, element_mesh) in geometry.meshes.into_iter().enumerate() {
            let mut mesh = element_mesh.mesh;
            if let Some(transform) = &self.request.transform {
                for position in &mut mesh.positions {
                    *position = transform.transform_point3(*position);
                }
            }
            if let Some(dev) = &self.request.developed {
                let Some(unrolled) = dev.develop_mesh(
                    &mesh,
                    self.request.options.depth,
                    self.request.options.include_projection,
                ) else {
                    continue;
                };
                mesh = unrolled;
            }
            if reaches_sheet(&mesh, frame, &self.request.options) {
                written += mesh.triangles.len();
                write_element(out, geometry.express_id, part as u32, &layer, &hatching, &mesh);
            }
        }
        written
    }

    fn write_space(&self, geometry: ElementGeometry, data: &ModelData<'_>, out: &mut Vec<u8>) -> usize {
        let Some(frame) = &self.frame else { return 0 };
        let mut combined = Mesh::default();
        for element_mesh in geometry.meshes {
            let mut mesh = element_mesh.mesh;
            if let Some(transform) = &self.request.transform {
                for position in &mut mesh.positions {
                    *position = transform.transform_point3(*position);
                }
            }
            let base = combined.positions.len() as u32;
            combined.positions.extend(mesh.positions);
            combined.triangles.extend(
                mesh.triangles
                    .into_iter()
                    .map(|[a, b, c]| [a + base, b + base, c + base]),
            );
        }
        if combined.triangles.is_empty() {
            return 0;
        }
        // Only send spaces whose Z span crosses the plan cut plane.
        let cut_only = DrawingOptions::cut_only(self.request.options.cut);
        if !reaches_sheet(&combined, frame, &cut_only) {
            return 0;
        }
        let info = data.space_info(geometry.express_id);
        let written = combined.triangles.len();
        write_space(out, geometry.express_id, &info.name, info.quantity_area_m2, &combined);
        written
    }

    /// `None` when every element has been through. `max_triangles` is soft, as for batches: an
    /// element is never split.
    pub fn next_chunk(&mut self, data: &ModelData<'_>, max_triangles: usize) -> Option<Vec<u8>> {
        let mut out = Vec::new();
        let mut triangles = 0;
        let want_spaces = self.request.include_space_labels
            && matches!(self.request.options.cut, Cut::Plan { .. });
        while self.cursor < self.ids.len() && (triangles < max_triangles || out.is_empty()) {
            let id = self.ids[self.cursor];
            self.cursor += 1;
            let Some(geometry) = self.evaluator.evaluate(id) else { continue };
            if !geometry.hidden_by_default {
                triangles += self.write(geometry, data, &mut out);
            } else if want_spaces && geometry.type_name.eq_ignore_ascii_case("IfcSpace") {
                triangles += self.write_space(geometry, data, &mut out);
            }
        }
        (!out.is_empty()).then_some(out)
    }

    pub fn evaluator(&self) -> &ModelEvaluator<'static> {
        &self.evaluator
    }
}

struct Item {
    part: u32,
    mesh: DrawingMesh,
}

/// A problem with the sheet as a whole or one of its elements.
struct SheetDiagnostic {
    model_index: Option<u32>,
    express_id: Option<u32>,
    code: &'static str,
    message: String,
}

impl ToJson for SheetDiagnostic {
    fn write_json(&self, out: &mut String) {
        Object::new(out)
            .field("severity", severity(self.code))
            .field("code", self.code)
            .field("message", &self.message)
            .some("modelIndex", &self.model_index)
            .some("expressId", &self.express_id)
            .end();
    }
}

/// How `Sheet::export` should serialise.
#[derive(Debug, Clone, PartialEq)]
pub struct ExportOptions {
    pub svg: bool,
    pub scale: f64,
    pub show_hidden: bool,
    pub show_hatching: bool,
    pub comment: Option<String>,
}

/// One drawing: its meshes until `generate`, its 2D data afterwards.
pub struct SheetStore {
    request: DrawingRequest,
    items: Vec<Item>,
    spaces: Vec<SpaceInput>,
    bad_chunks: Vec<u32>,
    drawing: Option<Drawing>,
}

impl SheetStore {
    pub fn new(request: DrawingRequest) -> Self {
        Self {
            request,
            items: Vec::new(),
            spaces: Vec::new(),
            bad_chunks: Vec::new(),
            drawing: None,
        }
    }

    /// A malformed chunk loses that model whole, what it sent before and after, so half a model
    /// is never drawn. It is reported once, and it never panics.
    pub fn add_chunk(&mut self, model_index: u32, chunk: &[u8]) {
        if self.bad_chunks.contains(&model_index) {
            return;
        }
        let mut reader = Reader { bytes: chunk };
        while !reader.bytes.is_empty() {
            match reader.record(model_index) {
                Some(ChunkRecord::Element(item)) => self.items.push(item),
                Some(ChunkRecord::Space(space)) => self.spaces.push(space),
                None => {
                    self.items.retain(|item| item.mesh.model_id != model_index);
                    self.spaces.retain(|space| space.model_id != model_index);
                    self.bad_chunks.push(model_index);
                    return;
                }
            }
        }
    }

    pub fn drop_model(&mut self, model_index: u32) {
        self.items.retain(|item| item.mesh.model_id != model_index);
        self.spaces.retain(|space| space.model_id != model_index);
        self.bad_chunks.retain(|index| *index != model_index);
    }

    /// Cuts everything once and frees the meshes. Returns the diagnostics as JSON.
    pub fn generate(&mut self) -> String {
        let mut items = std::mem::take(&mut self.items);
        items.sort_by_key(|item| (item.mesh.model_id, item.mesh.element_id, item.part));
        let meshes: Vec<DrawingMesh> = items.into_iter().map(|item| item.mesh).collect();
        let mut spaces = std::mem::take(&mut self.spaces);
        spaces.sort_by_key(|space| (space.model_id, space.element_id));
        let mut drawing = draw_with_spaces(&meshes, &spaces, &self.request.options);
        if let Some(dev) = &self.request.developed {
            dev.clip_drawing(&mut drawing);
        }
        if let Some(colouring) = &self.request.colouring {
            colouring.colour_layers(&mut drawing);
        }
        if self.request.include_dimensions {
            drawing.compute_overall_dimensions();
        }
        drop(meshes);
        drop(spaces);
        if !self.request.include_hidden {
            for layer in &mut drawing.layers {
                layer.hidden = Vec::new();
            }
        }
        let mut diagnostics: Vec<SheetDiagnostic> = self
            .bad_chunks
            .iter()
            .map(|index| SheetDiagnostic {
                model_index: Some(*index),
                express_id: None,
                code: "bad-drawing-chunk",
                message: "part of this model's geometry could not be read".to_string(),
            })
            .collect();
        diagnostics.extend(drawing.diagnostics.iter().map(|item| SheetDiagnostic {
            model_index: (item.element_id != 0).then_some(item.model_id),
            express_id: (item.element_id != 0).then_some(item.element_id),
            code: item.code,
            message: item.message.clone(),
        }));
        self.drawing = Some(drawing);
        to_json(&diagnostics)
    }

    /// The generated drawing as a compact 2D grid cell (`cad_slicer::encode_grid_cell`), for a
    /// combined master grid assembled in another Worker. `None` before `generate`.
    pub fn grid_cell(&self) -> Option<Vec<u8>> {
        self.drawing.as_ref().map(cad_slicer::encode_grid_cell)
    }

    /// `None` before `generate`.
    pub fn export(&self, options: &ExportOptions) -> Option<Vec<u8>> {
        let drawing = self.drawing.as_ref()?;
        let scaled;
        let drawing = if options.scale == 1.0 {
            drawing
        } else {
            scaled = drawing.scaled(options.scale);
            &scaled
        };
        Some(if options.svg {
            let svg = SvgOptions {
                include_hidden: options.show_hidden,
                include_hatch: options.show_hatching,
                millimetres_per_unit: 10.0 / options.scale,
                ..SvgOptions::default()
            };
            to_svg_with(drawing, &svg).into_bytes()
        } else {
            let dxf = DxfOptions {
                include_hidden: options.show_hidden,
                include_hatch: options.show_hatching,
                comment: options.comment.clone(),
            };
            to_dxf_with(drawing, &dxf)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cad_slicer::Layer;

    #[test]
    fn colouring_from_wire_checks_its_lists() {
        let labels = || vec!["IfcBeam".to_string(), "IfcColumn".to_string()];
        let ok = LayerColouring::from_wire(labels(), &[0xf97316, 0x38bdf8], &[10, 0, 11, 1])
            .expect("valid colouring");
        assert_eq!(ok.label_of(10), Some("IfcBeam"));
        assert_eq!(ok.label_of(11), Some("IfcColumn"));
        assert_eq!(ok.label_of(12), None);

        assert!(LayerColouring::from_wire(labels(), &[0xf97316], &[]).is_none());
        assert!(LayerColouring::from_wire(labels(), &[1, 2], &[10]).is_none());
        assert!(LayerColouring::from_wire(labels(), &[1, 2], &[10, 2]).is_none());
        assert!(LayerColouring::from_wire(Vec::new(), &[], &[]).is_none());
    }

    #[test]
    fn colouring_colours_the_layers_named_after_its_groups() {
        let colouring = LayerColouring::from_wire(
            vec!["  Hormigón HA-30  ".to_string(), String::new()],
            &[0x14b8a6, 0x64748b],
            &[],
        )
        .unwrap();
        let mut drawing = Drawing {
            frame: Frame::of(Cut::Plan { z: 0.0 }).unwrap(),
            depth: None,
            layers: ["Hormigón HA-30", "-", "Acero"]
                .map(|name| Layer { name: name.to_string(), ..Layer::default() })
                .to_vec(),
            spaces: Vec::new(),
            dimensions: None,
            diagnostics: Vec::new(),
        };
        colouring.colour_layers(&mut drawing);
        assert_eq!(drawing.layers[0].colour, Some([0x14, 0xb8, 0xa6]));
        assert_eq!(drawing.layers[1].colour, Some([0x64, 0x74, 0x8b]));
        assert_eq!(drawing.layers[2].colour, None);
    }

    #[test]
    fn a_long_label_is_cut_on_a_character_boundary() {
        let long = "é".repeat(200);
        let clipped = clip_label(&long);
        assert!(clipped.len() <= MAX_COLOUR_LABEL);
        assert!(clipped.chars().all(|c| c == 'é'));
    }
}
