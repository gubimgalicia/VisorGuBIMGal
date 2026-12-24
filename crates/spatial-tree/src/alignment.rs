//! IFC 4.3 `IfcAlignment` extraction (horizontal & vertical layouts, stationing referents,
//! and geometric `IfcCompositeCurve` / `IfcGradientCurve` fallback).

use crate::{
    AttributeValue, MAX_DEPTH, ModelData, PropertyValue, attribute, list, number, reference, refs,
    text,
};
use ifc_schema::EntityDef;
use std::collections::HashSet;
use step_parser::{Entity, Value};

#[derive(Debug, Clone, PartialEq)]
pub struct AlignmentHorizontalSegmentData {
    /// IFC 4.3 `PredefinedType`: `"LINE"`, `"CIRCULARARC"`, `"CLOTHOID"`, etc.
    pub kind: String,
    /// Model-local start point `[x, y]` in metres.
    pub start: [f64; 2],
    /// Model-local start tangent angle in radians CCW from +X.
    pub start_direction: f64,
    /// Signed start radius in metres (`0.0` = straight / infinite radius; `> 0` CCW, `< 0` CW).
    pub start_radius: f64,
    /// Signed end radius in metres (`0.0` = straight / infinite radius; `> 0` CCW, `< 0` CW).
    pub end_radius: f64,
    /// Arc length along the segment in metres (`> 0`).
    pub length: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AlignmentVerticalSegmentData {
    /// IFC 4.3 `PredefinedType`: `"CONSTANTGRADIENT"`, `"PARABOLICARC"`, `"CIRCULARARC"`, `"CLOTHOID"`.
    pub kind: String,
    /// Distance along the horizontal alignment from start of layout (metres).
    pub start_dist_along: f64,
    /// Horizontal length of the segment (metres, `> 0`).
    pub horizontal_length: f64,
    /// Model-local start elevation Z in metres.
    pub start_height: f64,
    /// Start longitudinal grade `dz/ds` (dimensionless).
    pub start_gradient: f64,
    /// End longitudinal grade `dz/ds` (dimensionless).
    pub end_gradient: f64,
    /// Optional signed vertical radius of curvature in metres.
    pub radius_of_curvature: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AlignmentVerticalData {
    pub express_id: u32,
    pub name: Option<String>,
    pub description: Option<String>,
    pub segments: Vec<AlignmentVerticalSegmentData>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AlignmentData {
    pub express_id: u32,
    pub name: String,
    pub description: Option<String>,
    /// Start station (PK) in metres resolved from nested `IfcReferent` (`Pset_Stationing.Station`
    /// minus `DistanceAlong`), defaulting to `0.0`.
    pub sta_start: f64,
    pub horizontal_segments: Vec<AlignmentHorizontalSegmentData>,
    pub vertical_profiles: Vec<AlignmentVerticalData>,
}

/// Column-major 3D rigid/affine transform `[x_axis, y_axis, z_axis, origin]`.
#[derive(Debug, Clone, Copy)]
struct Frame3D {
    x: [f64; 3],
    y: [f64; 3],
    z: [f64; 3],
    origin: [f64; 3],
}

impl Frame3D {
    const IDENTITY: Self = Self {
        x: [1.0, 0.0, 0.0],
        y: [0.0, 1.0, 0.0],
        z: [0.0, 0.0, 1.0],
        origin: [0.0, 0.0, 0.0],
    };

    fn transform_point(&self, p: [f64; 3]) -> [f64; 3] {
        [
            self.origin[0] + self.x[0] * p[0] + self.y[0] * p[1] + self.z[0] * p[2],
            self.origin[1] + self.x[1] * p[0] + self.y[1] * p[1] + self.z[1] * p[2],
            self.origin[2] + self.x[2] * p[0] + self.y[2] * p[1] + self.z[2] * p[2],
        ]
    }

    fn transform_vector(&self, v: [f64; 3]) -> [f64; 3] {
        [
            self.x[0] * v[0] + self.y[0] * v[1] + self.z[0] * v[2],
            self.x[1] * v[0] + self.y[1] * v[1] + self.z[1] * v[2],
            self.x[2] * v[0] + self.y[2] * v[1] + self.z[2] * v[2],
        ]
    }

    fn compose(parent: Self, local: Self) -> Self {
        Self {
            x: parent.transform_vector(local.x),
            y: parent.transform_vector(local.y),
            z: parent.transform_vector(local.z),
            origin: parent.transform_point(local.origin),
        }
    }
}

fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normalize3(v: [f64; 3]) -> Option<[f64; 3]> {
    let len = dot3(v, v).sqrt();
    (len.is_finite() && len > 1e-12).then_some([v[0] / len, v[1] / len, v[2] / len])
}

impl<'a> ModelData<'a> {
    /// Extracts all `IfcAlignment` entities in the model (IFC 4.3).
    pub fn alignments(&self) -> Vec<AlignmentData> {
        let mut ids: Vec<u32> = self.file.ids_by_type("IFCALIGNMENT").collect();
        if ids.is_empty() {
            return Vec::new();
        }
        ids.sort_unstable();
        ids.into_iter().filter_map(|id| self.extract_alignment(id)).collect()
    }

    fn extract_alignment(&self, alignment_id: u32) -> Option<AlignmentData> {
        let (entity, def) = self.lookup(alignment_id)?;
        let raw_name = text(attribute(&entity, &def, "Name")).filter(|s| !s.trim().is_empty());
        let description =
            text(attribute(&entity, &def, "Description")).filter(|s| !s.trim().is_empty());
        let name = raw_name
            .or_else(|| description.clone())
            .unwrap_or_else(|| format!("Alignment #{alignment_id}"));

        let alignment_frame = self.product_frame(alignment_id);
        let nested = self.relations.nests.get(&alignment_id).cloned().unwrap_or_default();

        let mut horizontal_id: Option<u32> = None;
        let mut vertical_ids: Vec<u32> = Vec::new();
        let mut referent_ids: Vec<u32> = Vec::new();

        for &child_id in &nested {
            let Some((_, child_def)) = self.lookup(child_id) else { continue };
            if child_def.is_a("IfcAlignmentHorizontal") {
                if horizontal_id.is_none() {
                    horizontal_id = Some(child_id);
                }
            } else if child_def.is_a("IfcAlignmentVertical") {
                vertical_ids.push(child_id);
            } else if child_def.is_a("IfcReferent") {
                referent_ids.push(child_id);
            }
        }

        // Some exporters nest IfcReferent under IfcAlignmentHorizontal instead of IfcAlignment.
        if let Some(h_id) = horizontal_id
            && let Some(h_nested) = self.relations.nests.get(&h_id)
        {
            for &child_id in h_nested {
                if self.lookup(child_id).is_some_and(|(_, d)| d.is_a("IfcReferent")) {
                    referent_ids.push(child_id);
                }
            }
        }

        let mut horizontal_segments = horizontal_id
            .map(|h_id| self.extract_horizontal_layout(h_id, alignment_frame))
            .unwrap_or_default();

        // Fallback to geometric `'Axis'` IfcCompositeCurve / IfcGradientCurve when semantic
        // horizontal segments are missing.
        if horizontal_segments.is_empty() {
            horizontal_segments =
                self.extract_horizontal_from_representation(&entity, &def, alignment_frame);
        }

        if horizontal_segments.is_empty() {
            return None;
        }

        let mut vertical_profiles: Vec<AlignmentVerticalData> = vertical_ids
            .into_iter()
            .filter_map(|v_id| self.extract_vertical_layout(v_id, alignment_frame))
            .collect();

        // Preserve deterministic order if multiple vertical profiles exist.
        vertical_profiles.sort_by_key(|v| v.express_id);

        let sta_start = self.resolve_station_start(&referent_ids).unwrap_or(0.0);

        Some(AlignmentData {
            express_id: alignment_id,
            name,
            description,
            sta_start,
            horizontal_segments,
            vertical_profiles,
        })
    }

    fn extract_horizontal_layout(
        &self,
        horizontal_id: u32,
        fallback_frame: Frame3D,
    ) -> Vec<AlignmentHorizontalSegmentData> {
        let frame = self.product_frame_or(horizontal_id, fallback_frame);
        let seg_ids = self.relations.nests.get(&horizontal_id).cloned().unwrap_or_default();
        let len_scale = self.units.length;
        let angle_scale = self.units.plane_angle;

        let mut out = Vec::new();
        for seg_id in seg_ids {
            let Some((seg_ent, seg_def)) = self.lookup(seg_id) else { continue };
            if !seg_def.is_a("IfcAlignmentSegment") {
                continue;
            }
            let Some(dp_id) = reference(attribute(&seg_ent, &seg_def, "DesignParameters")) else {
                continue;
            };
            let Some((dp_ent, dp_def)) = self.lookup(dp_id) else { continue };
            if !dp_def.is_a("IfcAlignmentHorizontalSegment") {
                continue;
            }
            let Some(raw_len) = number(attribute(&dp_ent, &dp_def, "SegmentLength")) else {
                continue;
            };
            let length = raw_len * len_scale;
            // IFC 4.3 requires a zero-length terminating segment at the end of a layout; skip it.
            if !length.is_finite() || length <= 1e-9 {
                continue;
            }
            let Some(start_pt_id) = reference(attribute(&dp_ent, &dp_def, "StartPoint")) else {
                continue;
            };
            let Some(local_start) = self.cartesian_point(start_pt_id) else { continue };
            let Some(raw_dir) = number(attribute(&dp_ent, &dp_def, "StartDirection")) else {
                continue;
            };
            let local_dir = raw_dir * angle_scale;
            if !local_dir.is_finite() {
                continue;
            }
            let start_radius =
                number(attribute(&dp_ent, &dp_def, "StartRadiusOfCurvature")).unwrap_or(0.0)
                    * len_scale;
            let end_radius =
                number(attribute(&dp_ent, &dp_def, "EndRadiusOfCurvature")).unwrap_or(0.0)
                    * len_scale;
            let kind = text(attribute(&dp_ent, &dp_def, "PredefinedType"))
                .unwrap_or_else(|| "LINE".to_string())
                .to_ascii_uppercase();

            let world_start = frame.transform_point(local_start);
            let dir_vec = frame.transform_vector([local_dir.cos(), local_dir.sin(), 0.0]);
            let world_dir = dir_vec[1].atan2(dir_vec[0]);

            if !world_start[0].is_finite()
                || !world_start[1].is_finite()
                || !world_dir.is_finite()
            {
                continue;
            }

            out.push(AlignmentHorizontalSegmentData {
                kind,
                start: [world_start[0], world_start[1]],
                start_direction: world_dir,
                start_radius: if start_radius.is_finite() { start_radius } else { 0.0 },
                end_radius: if end_radius.is_finite() { end_radius } else { 0.0 },
                length,
            });
        }
        out
    }

    fn extract_horizontal_from_representation(
        &self,
        alignment_ent: &Entity,
        alignment_def: &EntityDef,
        frame: Frame3D,
    ) -> Vec<AlignmentHorizontalSegmentData> {
        let Some(pds_id) = reference(attribute(alignment_ent, alignment_def, "Representation"))
        else {
            return Vec::new();
        };
        let Some((pds_ent, pds_def)) = self.lookup(pds_id) else { return Vec::new() };
        let mut curve_id: Option<u32> = None;
        for rep_id in refs(attribute(&pds_ent, &pds_def, "Representations")) {
            let Some((rep_ent, rep_def)) = self.lookup(rep_id) else { continue };
            for item_id in refs(attribute(&rep_ent, &rep_def, "Items")) {
                let Some((item_ent, item_def)) = self.lookup(item_id) else { continue };
                if item_def.is_a("IfcSegmentedReferenceCurve") {
                    if let Some(grad_id) = reference(attribute(&item_ent, &item_def, "BaseCurve"))
                        && let Some((grad_ent, grad_def)) = self.lookup(grad_id)
                        && let Some(base_id) =
                            reference(attribute(&grad_ent, &grad_def, "BaseCurve"))
                    {
                        curve_id = Some(base_id);
                        break;
                    }
                } else if item_def.is_a("IfcGradientCurve") {
                    if let Some(base_id) = reference(attribute(&item_ent, &item_def, "BaseCurve")) {
                        curve_id = Some(base_id);
                        break;
                    }
                } else if item_def.is_a("IfcCompositeCurve") && curve_id.is_none() {
                    curve_id = Some(item_id);
                }
            }
            if curve_id.is_some() {
                break;
            }
        }
        let Some(curve_id) = curve_id else { return Vec::new() };
        let Some((curve_ent, curve_def)) = self.lookup(curve_id) else { return Vec::new() };
        if !curve_def.is_a("IfcCompositeCurve") {
            return Vec::new();
        }

        let len_scale = self.units.length;
        let angle_scale = self.units.plane_angle;
        let mut out = Vec::new();

        for seg_id in refs(attribute(&curve_ent, &curve_def, "Segments")) {
            let Some((seg_ent, seg_def)) = self.lookup(seg_id) else { continue };
            if !seg_def.is_a("IfcCurveSegment") {
                continue;
            }
            let Some(parent_id) = reference(attribute(&seg_ent, &seg_def, "ParentCurve")) else {
                continue;
            };
            let Some((parent_ent, parent_def)) = self.lookup(parent_id) else { continue };
            let per_param = self.curve_parameter_length(&parent_ent, &parent_def, len_scale, angle_scale);

            let read_measure = |field: &str| -> Option<f64> {
                let val = attribute(&seg_ent, &seg_def, field)?;
                let by_param =
                    matches!(val, Value::Typed { name, .. } if name.eq_ignore_ascii_case("IFCPARAMETERVALUE"));
                let n = number(Some(val))?;
                Some(n * if by_param { per_param } else { len_scale })
            };
            let Some(seg_start) = read_measure("SegmentStart") else { continue };
            let Some(seg_len) = read_measure("SegmentLength") else { continue };
            let length = seg_len.abs();
            if !length.is_finite() || length <= 1e-9 {
                continue;
            }

            let Some(place_id) = reference(attribute(&seg_ent, &seg_def, "Placement")) else {
                continue;
            };
            let seg_frame = self.axis_placement_frame(place_id).unwrap_or(Frame3D::IDENTITY);
            let combined = Frame3D::compose(frame, seg_frame);
            let world_start = [combined.origin[0], combined.origin[1]];
            let mut world_dir = combined.x[1].atan2(combined.x[0]);

            let (kind, start_radius, end_radius) = if parent_def.is_a("IfcLine") {
                if seg_len < 0.0 {
                    world_dir += std::f64::consts::PI;
                }
                ("LINE".to_string(), 0.0, 0.0)
            } else if parent_def.is_a("IfcCircle") {
                let Some(r) = number(attribute(&parent_ent, &parent_def, "Radius")) else {
                    continue;
                };
                let radius = (r * len_scale).abs();
                if !radius.is_finite() || radius <= 1e-9 {
                    continue;
                }
                // Positive length follows the circle CCW (+R); negative length follows CW (-R).
                let signed_r = if seg_len >= 0.0 { radius } else { -radius };
                ("CIRCULARARC".to_string(), signed_r, signed_r)
            } else if parent_def.is_a("IfcClothoid") {
                let Some(a_raw) = number(attribute(&parent_ent, &parent_def, "ClothoidConstant"))
                else {
                    continue;
                };
                let a = a_raw * len_scale;
                if !a.is_finite() || a.abs() <= 1e-9 {
                    continue;
                }
                let denom = a * a.abs();
                let s0 = seg_start;
                let s1 = seg_start + seg_len;
                let sign = if seg_len >= 0.0 { 1.0 } else { -1.0 };
                let r0 = if s0.abs() <= 1e-12 { 0.0 } else { sign * denom / s0 };
                let r1 = if s1.abs() <= 1e-12 { 0.0 } else { sign * denom / s1 };
                ("CLOTHOID".to_string(), r0, r1)
            } else {
                continue;
            };

            if !world_start[0].is_finite()
                || !world_start[1].is_finite()
                || !world_dir.is_finite()
            {
                continue;
            }

            out.push(AlignmentHorizontalSegmentData {
                kind,
                start: world_start,
                start_direction: world_dir,
                start_radius,
                end_radius,
                length,
            });
        }
        out
    }

    fn curve_parameter_length(
        &self,
        entity: &Entity,
        def: &EntityDef,
        len_scale: f64,
        angle_scale: f64,
    ) -> f64 {
        if def.is_a("IfcLine") {
            let mag = reference(attribute(entity, def, "Dir"))
                .and_then(|id| self.lookup(id))
                .and_then(|(v, vd)| number(attribute(&v, &vd, "Magnitude")));
            mag.map_or(len_scale, |m| m * len_scale)
        } else if def.is_a("IfcCircle") {
            let r = number(attribute(entity, def, "Radius"));
            r.map_or(len_scale, |radius| radius * len_scale * angle_scale)
        } else {
            len_scale
        }
    }

    fn extract_vertical_layout(
        &self,
        vertical_id: u32,
        fallback_frame: Frame3D,
    ) -> Option<AlignmentVerticalData> {
        let (v_ent, v_def) = self.lookup(vertical_id)?;
        let name = text(attribute(&v_ent, &v_def, "Name")).filter(|s| !s.trim().is_empty());
        let description =
            text(attribute(&v_ent, &v_def, "Description")).filter(|s| !s.trim().is_empty());

        let frame = self.product_frame_or(vertical_id, fallback_frame);
        let z_offset = frame.origin[2];
        let seg_ids = self.relations.nests.get(&vertical_id).cloned().unwrap_or_default();
        let len_scale = self.units.length;

        let mut segments = Vec::new();
        for seg_id in seg_ids {
            let Some((seg_ent, seg_def)) = self.lookup(seg_id) else { continue };
            if !seg_def.is_a("IfcAlignmentSegment") {
                continue;
            }
            let Some(dp_id) = reference(attribute(&seg_ent, &seg_def, "DesignParameters")) else {
                continue;
            };
            let Some((dp_ent, dp_def)) = self.lookup(dp_id) else { continue };
            if !dp_def.is_a("IfcAlignmentVerticalSegment") {
                continue;
            }
            let Some(raw_len) = number(attribute(&dp_ent, &dp_def, "HorizontalLength")) else {
                continue;
            };
            let horizontal_length = raw_len * len_scale;
            if !horizontal_length.is_finite() || horizontal_length <= 1e-9 {
                continue;
            }
            let Some(raw_dist) = number(attribute(&dp_ent, &dp_def, "StartDistAlong")) else {
                continue;
            };
            let Some(raw_height) = number(attribute(&dp_ent, &dp_def, "StartHeight")) else {
                continue;
            };
            let Some(start_gradient) = number(attribute(&dp_ent, &dp_def, "StartGradient")) else {
                continue;
            };
            let end_gradient =
                number(attribute(&dp_ent, &dp_def, "EndGradient")).unwrap_or(start_gradient);
            let radius_of_curvature = number(attribute(&dp_ent, &dp_def, "RadiusOfCurvature"))
                .map(|r| r * len_scale)
                .filter(|r| r.is_finite() && r.abs() > 1e-9);
            let kind = text(attribute(&dp_ent, &dp_def, "PredefinedType"))
                .unwrap_or_else(|| "CONSTANTGRADIENT".to_string())
                .to_ascii_uppercase();

            let start_dist_along = raw_dist * len_scale;
            let start_height = raw_height * len_scale + z_offset;
            if !start_dist_along.is_finite()
                || !start_height.is_finite()
                || !start_gradient.is_finite()
                || !end_gradient.is_finite()
            {
                continue;
            }

            segments.push(AlignmentVerticalSegmentData {
                kind,
                start_dist_along,
                horizontal_length,
                start_height,
                start_gradient,
                end_gradient,
                radius_of_curvature,
            });
        }

        if segments.is_empty() {
            return None;
        }
        segments.sort_by(|a, b| a.start_dist_along.total_cmp(&b.start_dist_along));

        Some(AlignmentVerticalData {
            express_id: vertical_id,
            name,
            description,
            segments,
        })
    }

    fn resolve_station_start(&self, referent_ids: &[u32]) -> Option<f64> {
        let mut best: Option<(f64, f64)> = None; // (|dist_along|, sta_start)
        for &ref_id in referent_ids {
            let Some(station) = self.referent_station_value(ref_id) else { continue };
            let dist_along = self.referent_distance_along(ref_id).unwrap_or(0.0);
            let sta_start = station - dist_along;
            if !sta_start.is_finite() {
                continue;
            }
            let key = dist_along.abs();
            if best.is_none_or(|(best_key, _)| key < best_key) {
                best = Some((key, sta_start));
            }
        }
        best.map(|(_, sta)| sta)
    }

    fn referent_station_value(&self, referent_id: u32) -> Option<f64> {
        let (own, from_type) = self.property_set_ids(referent_id);
        let len_scale = self.units.length;
        for pset_id in own.into_iter().chain(from_type) {
            let Some(pset) = self.property_set(pset_id) else { continue };
            if !pset.name.eq_ignore_ascii_case("Pset_Stationing") {
                continue;
            }
            for prop in &pset.properties {
                if prop.name.eq_ignore_ascii_case("Station")
                    && let Some(raw) = property_number(&prop.value)
                {
                    return Some(raw * len_scale);
                }
            }
        }
        None
    }

    fn referent_distance_along(&self, referent_id: u32) -> Option<f64> {
        let (ent, def) = self.lookup(referent_id)?;
        let place_id = reference(attribute(&ent, &def, "ObjectPlacement"))?;
        let (place_ent, place_def) = self.lookup(place_id)?;
        if !place_def.is_a("IfcLinearPlacement") {
            return None;
        }
        let rel_id = reference(attribute(&place_ent, &place_def, "RelativePlacement"))?;
        let (rel_ent, rel_def) = self.lookup(rel_id)?;
        let loc_id = reference(attribute(&rel_ent, &rel_def, "Location"))?;
        let (loc_ent, loc_def) = self.lookup(loc_id)?;
        if !loc_def.is_a("IfcPointByDistanceExpression") {
            return None;
        }
        let dist = number(attribute(&loc_ent, &loc_def, "DistanceAlong"))?;
        Some(dist * self.units.length)
    }

    fn product_frame(&self, product_id: u32) -> Frame3D {
        self.product_frame_or(product_id, Frame3D::IDENTITY)
    }

    fn product_frame_or(&self, product_id: u32, fallback: Frame3D) -> Frame3D {
        let Some((ent, def)) = self.lookup(product_id) else { return fallback };
        let Some(place_id) = reference(attribute(&ent, &def, "ObjectPlacement")) else {
            return fallback;
        };
        self.local_placement_frame(place_id, 0, &mut HashSet::new()).unwrap_or(fallback)
    }

    fn local_placement_frame(
        &self,
        placement_id: u32,
        depth: usize,
        seen: &mut HashSet<u32>,
    ) -> Option<Frame3D> {
        if depth >= MAX_DEPTH || !seen.insert(placement_id) {
            return None;
        }
        let (ent, def) = self.lookup(placement_id)?;
        if !def.is_a("IfcLocalPlacement") {
            return None;
        }
        let local = reference(attribute(&ent, &def, "RelativePlacement"))
            .and_then(|id| self.axis_placement_frame(id))
            .unwrap_or(Frame3D::IDENTITY);
        let parent = reference(attribute(&ent, &def, "PlacementRelTo"))
            .and_then(|id| self.local_placement_frame(id, depth + 1, seen))
            .unwrap_or(Frame3D::IDENTITY);
        Some(Frame3D::compose(parent, local))
    }

    fn axis_placement_frame(&self, placement_id: u32) -> Option<Frame3D> {
        let (ent, def) = self.lookup(placement_id)?;
        let origin = reference(attribute(&ent, &def, "Location"))
            .and_then(|id| self.cartesian_point(id))
            .unwrap_or([0.0, 0.0, 0.0]);
        if def.is_a("IfcAxis2Placement2D") {
            let x_raw = reference(attribute(&ent, &def, "RefDirection"))
                .and_then(|id| self.direction(id))
                .unwrap_or([1.0, 0.0, 0.0]);
            let x = normalize3([x_raw[0], x_raw[1], 0.0]).unwrap_or([1.0, 0.0, 0.0]);
            let y = [-x[1], x[0], 0.0];
            return Some(Frame3D { x, y, z: [0.0, 0.0, 1.0], origin });
        }
        if def.is_a("IfcAxis2Placement3D") {
            let z = reference(attribute(&ent, &def, "Axis"))
                .and_then(|id| self.direction(id))
                .and_then(normalize3)
                .unwrap_or([0.0, 0.0, 1.0]);
            let ref_dir = reference(attribute(&ent, &def, "RefDirection"))
                .and_then(|id| self.direction(id))
                .unwrap_or([1.0, 0.0, 0.0]);
            // Project ref_dir onto plane perpendicular to z.
            let proj = dot3(ref_dir, z);
            let x_proj = [
                ref_dir[0] - proj * z[0],
                ref_dir[1] - proj * z[1],
                ref_dir[2] - proj * z[2],
            ];
            let x = normalize3(x_proj).unwrap_or_else(|| {
                let fallback = if z[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
                normalize3(cross3(fallback, z)).unwrap_or([1.0, 0.0, 0.0])
            });
            let y = cross3(z, x);
            return Some(Frame3D { x, y, z, origin });
        }
        None
    }

    fn cartesian_point(&self, id: u32) -> Option<[f64; 3]> {
        let (ent, def) = self.lookup(id)?;
        let coords = list(attribute(&ent, &def, "Coordinates"));
        let scale = self.units.length;
        let x = number(coords.first())? * scale;
        let y = number(coords.get(1)).unwrap_or(0.0) * scale;
        let z = number(coords.get(2)).unwrap_or(0.0) * scale;
        (x.is_finite() && y.is_finite() && z.is_finite()).then_some([x, y, z])
    }

    fn direction(&self, id: u32) -> Option<[f64; 3]> {
        let (ent, def) = self.lookup(id)?;
        let ratios = list(attribute(&ent, &def, "DirectionRatios"));
        let x = number(ratios.first())?;
        let y = number(ratios.get(1)).unwrap_or(0.0);
        let z = number(ratios.get(2)).unwrap_or(0.0);
        (x.is_finite() && y.is_finite() && z.is_finite()).then_some([x, y, z])
    }
}

fn property_number(value: &PropertyValue) -> Option<f64> {
    match value {
        PropertyValue::Single(attr) => attr_number(attr),
        _ => None,
    }
}

fn attr_number(value: &AttributeValue) -> Option<f64> {
    match value {
        AttributeValue::Number(n) if n.is_finite() => Some(*n),
        AttributeValue::Typed { value, .. } => attr_number(value),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use step_parser::index;

    fn open_ifc4x3(body: &str) -> Vec<AlignmentData> {
        let text = format!(
            "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;\n\
             #1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
             #2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
             #3=IFCUNITASSIGNMENT((#1,#2));\n\
             #4=IFCPROJECT('p',$,'P',$,$,$,$,$,#3);\n\
             {body}ENDSEC;END-ISO-10303-21;"
        );
        let file = index(text.as_bytes()).expect("valid STEP");
        let data = ModelData::open(&file).expect("supported schema");
        data.alignments()
    }

    #[test]
    fn extracts_semantic_horizontal_vertical_and_referent_stationing() {
        let body = "\
            #10=IFCCARTESIANPOINT((100.,200.,5.));\n\
            #11=IFCAXIS2PLACEMENT3D(#10,$,$);\n\
            #12=IFCLOCALPLACEMENT($,#11);\n\
            #20=IFCALIGNMENT('a1',$,'Axis 1','Main Road',$,#12,$,.NOTDEFINED.);\n\
            #21=IFCALIGNMENTHORIZONTAL('h1',$,$,$,$,#12,$);\n\
            #22=IFCALIGNMENTVERTICAL('v1',$,'Grade 1',$,$,#12,$);\n\
            #30=IFCCARTESIANPOINT((0.,0.));\n\
            #31=IFCALIGNMENTHORIZONTALSEGMENT($,$,#30,0.,0.,0.,100.,$,.LINE.);\n\
            #32=IFCALIGNMENTSEGMENT('s1',$,'L1',$,$,$,$,#31);\n\
            #33=IFCCARTESIANPOINT((100.,0.));\n\
            #34=IFCALIGNMENTHORIZONTALSEGMENT($,$,#33,0.,0.,-200.,50.,$,.CLOTHOID.);\n\
            #35=IFCALIGNMENTSEGMENT('s2',$,'C1',$,$,$,$,#34);\n\
            #36=IFCCARTESIANPOINT((150.,0.));\n\
            #37=IFCALIGNMENTHORIZONTALSEGMENT($,$,#36,0.,0.,0.,0.,$,.LINE.);\n\
            #38=IFCALIGNMENTSEGMENT('s3',$,'End',$,$,$,$,#37);\n\
            #39=IFCRELNESTS('n1',$,$,$,#21,(#32,#35,#38));\n\
            #40=IFCALIGNMENTVERTICALSEGMENT($,$,0.,100.,50.,0.02,0.02,$,.CONSTANTGRADIENT.);\n\
            #41=IFCALIGNMENTSEGMENT('vs1',$,'V1',$,$,$,$,#40);\n\
            #42=IFCALIGNMENTVERTICALSEGMENT($,$,100.,50.,52.,0.02,-0.01,-1666.6667,.PARABOLICARC.);\n\
            #43=IFCALIGNMENTSEGMENT('vs2',$,'V2',$,$,$,$,#42);\n\
            #44=IFCALIGNMENTVERTICALSEGMENT($,$,150.,0.,52.25,-0.01,-0.01,$,.CONSTANTGRADIENT.);\n\
            #45=IFCALIGNMENTSEGMENT('vs3',$,'VEnd',$,$,$,$,#44);\n\
            #46=IFCRELNESTS('n2',$,$,$,#22,(#41,#43,#45));\n\
            #50=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(25.),0.,0.,0.,$);\n\
            #51=IFCAXIS2PLACEMENTLINEAR(#50,$,$);\n\
            #52=IFCLINEARPLACEMENT($,#51,$);\n\
            #53=IFCREFERENT('r1',$,'1+025',$,$,#52,$,.STATION.);\n\
            #54=IFCPROPERTYSINGLEVALUE('Station',$,IFCLENGTHMEASURE(1025.),$);\n\
            #55=IFCPROPERTYSET('ps1',$,'Pset_Stationing',$,(#54));\n\
            #56=IFCRELDEFINESBYPROPERTIES('rd1',$,$,$,(#53),#55);\n\
            #57=IFCRELNESTS('n3',$,$,$,#20,(#21,#22,#53));\n";

        let alignments = open_ifc4x3(body);
        assert_eq!(alignments.len(), 1);
        let a = &alignments[0];
        assert_eq!(a.name, "Axis 1");
        assert_eq!(a.description.as_deref(), Some("Main Road"));
        assert!((a.sta_start - 1000.0).abs() < 1e-9);
        assert_eq!(a.horizontal_segments.len(), 2);
        assert_eq!(a.horizontal_segments[0].kind, "LINE");
        assert_eq!(a.horizontal_segments[0].start, [100.0, 200.0]);
        assert_eq!(a.horizontal_segments[1].kind, "CLOTHOID");
        assert_eq!(a.horizontal_segments[1].end_radius, -200.0);
        assert_eq!(a.vertical_profiles.len(), 1);
        let vp = &a.vertical_profiles[0];
        assert_eq!(vp.segments.len(), 2);
        assert!((vp.segments[0].start_height - 55.0).abs() < 1e-9);
        assert_eq!(vp.segments[1].kind, "PARABOLICARC");
    }

    #[test]
    fn falls_back_to_geometric_composite_curve() {
        let body = "\
            #10=IFCCARTESIANPOINT((0.,0.));\n\
            #11=IFCDIRECTION((1.,0.));\n\
            #12=IFCVECTOR(#11,1.);\n\
            #13=IFCLINE(#10,#12);\n\
            #14=IFCAXIS2PLACEMENT2D(#10,#11);\n\
            #15=IFCCURVESEGMENT(.CONTINUOUS.,#14,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(80.),#13);\n\
            #16=IFCCOMPOSITECURVE((#15),.F.);\n\
            #17=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#16));\n\
            #18=IFCPRODUCTDEFINITIONSHAPE($,$,(#17));\n\
            #20=IFCALIGNMENT('a2',$,'Geom Axis',$,$,$,#18,.NOTDEFINED.);\n";

        let alignments = open_ifc4x3(body);
        assert_eq!(alignments.len(), 1);
        assert_eq!(alignments[0].name, "Geom Axis");
        assert_eq!(alignments[0].horizontal_segments.len(), 1);
        assert_eq!(alignments[0].horizontal_segments[0].kind, "LINE");
        assert!((alignments[0].horizontal_segments[0].length - 80.0).abs() < 1e-9);
    }
}
