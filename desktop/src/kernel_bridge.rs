//! Dispatches `kernel:*` WebView2 bridge commands to `KernelRuntime` on background threads
//! and returns JSON or binary (`WebView2 SharedBuffer`) replies on the UI thread (E8).

use crate::i18n::{tr, trf, Msg};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::kernel_runtime::{
    ClashSliceSectionArgs, ClashSpecInput, DrawingColouringInput, DrawingModelInput, KernelErr,
    KernelRuntime, StreamStepOut, SweptCollisionArgs, MAX_TRIANGLES_PER_BATCH,
};
use crate::logic;

pub type UploadStore = Arc<Mutex<HashMap<String, Vec<u8>>>>;

pub type TokenResolver = Box<dyn Fn(&str) -> Option<PathBuf>>;
pub type BufferReleaser = Box<dyn Fn(u64)>;
pub type JsonPoster = Arc<dyn Fn(String) + Send + Sync>;
pub type BinaryPoster = Arc<dyn Fn(u64, Value, Vec<u8>) + Send + Sync>;

pub struct BridgeHooks {
    pub resolve_token: TokenResolver,
    pub release_shared_buffer: BufferReleaser,
    pub post_json: JsonPoster,
    pub post_binary: BinaryPoster,
}

fn post_err(post_json: &Arc<dyn Fn(String) + Send + Sync>, id: u64, err: &KernelErr) {
    post_json(logic::reply_kernel_err(id, err.code, &err.message, err.offset, err.fatal));
}

fn parse_raw_json_value(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or(Value::Null)
}

fn req_str(args: &Value, key: &str) -> Result<String, KernelErr> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| KernelErr::internal(trf(Msg::MissingParam, &[&key])))
}

fn req_u32(args: &Value, key: &str) -> Result<u32, KernelErr> {
    args.get(key)
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .ok_or_else(|| KernelErr::internal(trf(Msg::MissingNumParam, &[&key])))
}

fn req_f64(args: &Value, key: &str) -> Result<f64, KernelErr> {
    args.get(key)
        .and_then(Value::as_f64)
        .ok_or_else(|| KernelErr::internal(trf(Msg::MissingParam, &[&key])))
}

fn req_f64_vec(args: &Value, key: &str) -> Result<Vec<f64>, KernelErr> {
    let arr = args
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| KernelErr::internal(trf(Msg::MissingList, &[&key])))?;
    // JSON encodes NaN/Infinity as `null`, which DrawingRequest decodes as NaN (unlimited depth).
    Ok(arr
        .iter()
        .map(|v| v.as_f64().unwrap_or(f64::NAN))
        .collect())
}

/// Handles a `kernel:*` command. Returns `true` if the command belonged to the native kernel.
pub fn handle_kernel_command(
    req: &logic::HostRequest,
    runtime: &Arc<KernelRuntime>,
    uploads: &UploadStore,
    hooks: BridgeHooks,
) -> bool {
    if !req.cmd.starts_with("kernel:") {
        return false;
    }
    let id = req.id;
    let args = req.args.clone();
    let rt = Arc::clone(runtime);
    let post_json = Arc::clone(&hooks.post_json);
    let post_binary = Arc::clone(&hooks.post_binary);

    match req.cmd.as_str() {
        "kernel:info" => {
            post_json(logic::reply_ok(
                id,
                json!({
                    "native": true,
                    "version": kernel_core::kernel_version(),
                    "arch": std::env::consts::ARCH,
                }),
            ));
        }
        "kernel:releaseSharedBuffer" => {
            if let Some(buf_id) = args.get("bufId").and_then(Value::as_u64) {
                (hooks.release_shared_buffer)(buf_id);
            }
            if id != 0 {
                post_json(logic::reply_ok(id, json!(true)));
            }
        }
        "kernel:openFromToken" => {
            let model_id = match req_str(&args, "modelId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            let token = match req_str(&args, "token") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            let Some(path) = (hooks.resolve_token)(&token) else {
                post_err(
                    &post_json,
                    id,
                    &KernelErr::internal(tr(Msg::LocalFileNotRegistered)),
                );
                return true;
            };
            std::thread::spawn(move || match rt.open_from_path(&model_id, path) {
                Ok(summary_json) => {
                    post_json(logic::reply_ok(id, parse_raw_json_value(&summary_json)));
                }
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:openFromUpload" => {
            let uploaded = args
                .get("uploadId")
                .and_then(Value::as_str)
                .and_then(|uid| uploads.lock().unwrap().remove(uid));
            let model_id = match req_str(&args, "modelId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            if let Err(e) = req_str(&args, "uploadId") {
                post_err(&post_json, id, &e);
                return true;
            }
            let Some(bytes) = uploaded else {
                post_err(
                    &post_json,
                    id,
                    &KernelErr::internal(tr(Msg::UploadMissing)),
                );
                return true;
            };
            std::thread::spawn(move || match rt.open_from_bytes(&model_id, bytes) {
                Ok(summary_json) => {
                    post_json(logic::reply_ok(id, parse_raw_json_value(&summary_json)));
                }
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:discardUpload" => {
            if let Ok(upload_id) = req_str(&args, "uploadId") {
                uploads.lock().unwrap().remove(&upload_id);
            }
            post_json(logic::reply_ok(id, json!(true)));
        }
        "kernel:closeModel" => {
            if let Ok(model_id) = req_str(&args, "modelId") {
                rt.close_model(&model_id);
            }
            post_json(logic::reply_ok(id, json!(true)));
        }
        "kernel:placeModel" => {
            let placement = args
                .get("placement")
                .cloned()
                .and_then(|value| serde_json::from_value::<[f64; 16]>(value).ok());
            let (Ok(model_id), Some(placement)) = (req_str(&args, "modelId"), placement) else {
                post_err(&post_json, id, &KernelErr::internal(trf(Msg::InvalidParamsIn, &[&"placeModel"])));
                return true;
            };
            std::thread::spawn(move || match rt.place_model(&model_id, placement) {
                Ok(()) => post_json(logic::reply_ok(id, json!(true))),
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:startStream" => {
            let model_id = match req_str(&args, "modelId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            std::thread::spawn(move || match rt.start_stream(&model_id) {
                Ok(()) => post_json(logic::reply_ok(id, json!(true))),
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:nextBatch" => {
            let model_id = match req_str(&args, "modelId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            let max_tri = args
                .get("maxTriangles")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .filter(|&v| v > 0)
                .unwrap_or(MAX_TRIANGLES_PER_BATCH);
            std::thread::spawn(move || match rt.next_batch(&model_id, max_tri) {
                Ok(StreamStepOut::Batch {
                    wire_bytes,
                    processed_elements,
                    total_elements,
                }) => {
                    post_binary(
                        id,
                        json!({
                            "kind": "batch",
                            "processedElements": processed_elements,
                            "totalElements": total_elements,
                        }),
                        wire_bytes,
                    );
                }
                Ok(StreamStepOut::Complete { json }) => {
                    post_json(logic::reply_ok(
                        id,
                        json!({
                            "kind": "complete",
                            "complete": parse_raw_json_value(&json),
                        }),
                    ));
                }
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:spatialTree" => {
            let model_id = match req_str(&args, "modelId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            std::thread::spawn(move || match rt.spatial_tree(&model_id) {
                Ok(Some(json)) => post_json(logic::reply_ok(id, parse_raw_json_value(&json))),
                Ok(None) => post_json(logic::reply_ok(id, Value::Null)),
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:elementDetails" => {
            let (Ok(model_id), Ok(express_id)) =
                (req_str(&args, "modelId"), req_u32(&args, "expressId"))
            else {
                post_err(&post_json, id, &KernelErr::internal(trf(Msg::InvalidParamsIn, &[&"elementDetails"])));
                return true;
            };
            std::thread::spawn(move || match rt.element_details(&model_id, express_id) {
                Ok(Some(json)) => post_json(logic::reply_ok(id, parse_raw_json_value(&json))),
                Ok(None) => post_json(logic::reply_ok(id, Value::Null)),
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:elementSnapshots" => {
            let model_id = match req_str(&args, "modelId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            std::thread::spawn(move || match rt.element_snapshots(&model_id) {
                Ok(json) => post_json(logic::reply_ok(id, parse_raw_json_value(&json))),
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:findElements" => {
            let (Ok(model_id), Ok(field), Ok(text)) = (
                req_str(&args, "modelId"),
                req_str(&args, "field"),
                req_str(&args, "text"),
            ) else {
                post_err(&post_json, id, &KernelErr::internal(trf(Msg::InvalidParamsIn, &[&"findElements"])));
                return true;
            };
            let property_name = args
                .get("propertyName")
                .and_then(Value::as_str)
                .map(str::to_string);
            std::thread::spawn(move || {
                match rt.find_elements(&model_id, field, text, property_name) {
                    Ok(ids) => post_json(logic::reply_ok(id, json!(ids))),
                    Err(err) => post_err(&post_json, id, &err),
                }
            });
        }
        "kernel:elementMesh" => {
            let (Ok(model_id), Ok(express_id)) =
                (req_str(&args, "modelId"), req_u32(&args, "expressId"))
            else {
                post_err(&post_json, id, &KernelErr::internal(trf(Msg::InvalidParamsIn, &[&"elementMesh"])));
                return true;
            };
            std::thread::spawn(move || match rt.element_mesh(&model_id, express_id) {
                Ok(Some(bytes)) => post_binary(id, json!({ "kind": "mesh" }), bytes),
                Ok(None) => post_json(logic::reply_ok(id, Value::Null)),
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:elementSlabSpan" => {
            let (
                Ok(model_id),
                Ok(express_id),
                Ok(tx),
                Ok(ty),
                Ok(px),
                Ok(py),
                Ok(pz),
                Ok(long_min),
                Ok(long_ratio),
                Ok(max_trans),
            ) = (
                req_str(&args, "modelId"),
                req_u32(&args, "expressId"),
                req_f64(&args, "tx"),
                req_f64(&args, "ty"),
                req_f64(&args, "px"),
                req_f64(&args, "py"),
                req_f64(&args, "pz"),
                req_f64(&args, "longMinExtentM"),
                req_f64(&args, "longAspectRatio"),
                req_f64(&args, "maxTransverseSlabM"),
            )
            else {
                post_err(
                    &post_json,
                    id,
                    &KernelErr::internal(trf(Msg::InvalidParamsIn, &[&"elementSlabSpan"])),
                );
                return true;
            };
            std::thread::spawn(move || {
                match rt.element_slab_span(
                    &model_id, express_id, tx, ty, px, py, pz, long_min, long_ratio, max_trans,
                ) {
                    Ok(Some(arr)) => post_json(logic::reply_ok(id, json!(arr))),
                    Ok(None) => post_json(logic::reply_ok(id, Value::Null)),
                    Err(err) => post_err(&post_json, id, &err),
                }
            });
        }
        "kernel:generateDrawing" => {
            let sheet_req = match req_f64_vec(&args, "sheetRequest") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            let models: Vec<DrawingModelInput> = match args
                .get("models")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
            {
                Some(m) => m,
                None => {
                    post_err(&post_json, id, &KernelErr::internal(tr(Msg::InvalidModelList)));
                    return true;
                }
            };
            // Absent or null is a plain drawing; anything else must parse.
            let colouring: Option<DrawingColouringInput> = match args.get("colouring") {
                None | Some(Value::Null) => None,
                Some(v) => match serde_json::from_value(v.clone()) {
                    Ok(c) => Some(c),
                    Err(_) => {
                        post_err(
                            &post_json,
                            id,
                            &KernelErr::internal(trf(Msg::InvalidParamsIn, &[&"generateDrawing"])),
                        );
                        return true;
                    }
                },
            };
            std::thread::spawn(move || {
                let prog_sender = Arc::clone(&post_json);
                match rt.generate_drawing(&sheet_req, models, colouring, move |phase, pct| {
                    prog_sender(logic::kernel_progress_event(id, phase, pct));
                }) {
                    Ok(out) => post_json(logic::reply_ok(id, json!(out))),
                    Err(err) => post_err(&post_json, id, &err),
                }
            });
        }
        "kernel:exportDrawing" => {
            let drawing_id = match req_str(&args, "drawingId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            let svg = args.get("svg").and_then(Value::as_bool).unwrap_or(false);
            let scale = args.get("scale").and_then(Value::as_f64).unwrap_or(1.0);
            let show_hidden = args.get("showHidden").and_then(Value::as_bool).unwrap_or(true);
            let show_hatching = args.get("showHatching").and_then(Value::as_bool).unwrap_or(true);
            let comment = args.get("comment").and_then(Value::as_str).map(str::to_string);
            std::thread::spawn(move || {
                match rt.export_drawing(&drawing_id, svg, scale, show_hidden, show_hatching, comment)
                {
                    Ok(bytes) => post_binary(id, json!({ "kind": "bytes" }), bytes),
                    Err(err) => post_err(&post_json, id, &err),
                }
            });
        }
        "kernel:discardDrawing" => {
            if let Ok(drawing_id) = req_str(&args, "drawingId") {
                rt.discard_drawing(&drawing_id);
            }
            post_json(logic::reply_ok(id, json!(true)));
        }
        "kernel:createDrawingGrid" => {
            let grid_id = rt.create_drawing_grid();
            post_json(logic::reply_ok(id, json!(grid_id)));
        }
        "kernel:addDrawingToGrid" => {
            let (Ok(grid_id), Ok(drawing_id), Ok(pk_m), Ok(pk_label), Ok(title)) = (
                req_str(&args, "gridId"),
                req_str(&args, "drawingId"),
                req_f64(&args, "pkM"),
                req_str(&args, "pkLabel"),
                req_str(&args, "title"),
            ) else {
                post_err(
                    &post_json,
                    id,
                    &KernelErr::internal(trf(Msg::InvalidParamsIn, &[&"addDrawingToGrid"])),
                );
                return true;
            };
            std::thread::spawn(move || {
                match rt.add_drawing_to_grid(&grid_id, &drawing_id, pk_m, pk_label, title) {
                    Ok(()) => post_json(logic::reply_ok(id, json!(true))),
                    Err(err) => post_err(&post_json, id, &err),
                }
            });
        }
        "kernel:beginDrawingGrid" => {
            let grid_id = match req_str(&args, "gridId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            let columns = args.get("columns").and_then(Value::as_u64).unwrap_or(0) as u32;
            let margin_m = args.get("marginM").and_then(Value::as_f64).unwrap_or(1.0);
            let include_hidden = args.get("includeHidden").and_then(Value::as_bool).unwrap_or(false);
            let include_hatch = args.get("includeHatch").and_then(Value::as_bool).unwrap_or(false);
            std::thread::spawn(move || {
                match rt.begin_drawing_grid(&grid_id, columns, margin_m, include_hidden, include_hatch) {
                    Ok(()) => post_json(logic::reply_ok(id, json!(true))),
                    Err(err) => post_err(&post_json, id, &err),
                }
            });
        }
        "kernel:nextDrawingGridChunk" => {
            let grid_id = match req_str(&args, "gridId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            let target = args
                .get("targetBytes")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .unwrap_or(16 * 1024 * 1024);
            std::thread::spawn(move || match rt.next_drawing_grid_chunk(&grid_id, target) {
                Ok(Some(bytes)) => post_binary(id, json!({ "kind": "bytes" }), bytes),
                Ok(None) => post_json(logic::reply_ok(id, Value::Null)),
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:discardDrawingGrid" => {
            if let Ok(grid_id) = req_str(&args, "gridId") {
                rt.discard_drawing_grid(&grid_id);
            }
            post_json(logic::reply_ok(id, json!(true)));
        }
        "kernel:detectClashes" => {
            let set_a: Vec<ClashSpecInput> = match args
                .get("setA")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
            {
                Some(v) => v,
                None => {
                    post_err(&post_json, id, &KernelErr::internal(trf(Msg::InvalidSet, &[&"setA"])));
                    return true;
                }
            };
            let set_b: Vec<ClashSpecInput> = match args
                .get("setB")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
            {
                Some(v) => v,
                None => {
                    post_err(&post_json, id, &KernelErr::internal(trf(Msg::InvalidSet, &[&"setB"])));
                    return true;
                }
            };
            let clearance_m = args.get("clearanceM").and_then(Value::as_f64).unwrap_or(0.0);
            let max_results = args
                .get("maxResults")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .unwrap_or(5000);
            std::thread::spawn(move || {
                let prog_sender = Arc::clone(&post_json);
                match rt.detect_clashes(set_a, set_b, clearance_m, max_results, move |phase, pct| {
                    prog_sender(logic::kernel_progress_event(id, phase, pct));
                }) {
                    Ok(report) => post_json(logic::reply_ok(id, report)),
                    Err(err) => post_err(&post_json, id, &err),
                }
            });
        }
        "kernel:detectSweptCollisions" => {
            let parsed: SweptCollisionArgs = match serde_json::from_value(args) {
                Ok(v) => v,
                Err(e) => {
                    post_err(
                        &post_json,
                        id,
                        &KernelErr::internal(trf(Msg::InvalidArgsIn, &[&"detectSweptCollisions", &e])),
                    );
                    return true;
                }
            };
            std::thread::spawn(move || {
                let prog_sender = Arc::clone(&post_json);
                match rt.detect_swept_collisions(parsed, move |phase, pct| {
                    prog_sender(logic::kernel_progress_event(id, phase, pct));
                }) {
                    Ok(report) => post_json(logic::reply_ok(id, report)),
                    Err(err) => post_err(&post_json, id, &err),
                }
            });
        }
        "kernel:clashBatchNew" => {
            let export_time_ms = args.get("exportTimeMs").and_then(Value::as_f64).unwrap_or(0.0);
            let include_svg = args.get("includeSvg").and_then(Value::as_bool).unwrap_or(true);
            let placements = match args.get("placements").cloned().map(serde_json::from_value) {
                None => HashMap::new(),
                Some(Ok(placements)) => placements,
                Some(Err(e)) => {
                    post_err(
                        &post_json,
                        id,
                        &KernelErr::internal(trf(Msg::InvalidArgsIn, &[&"clashBatchNew", &e])),
                    );
                    return true;
                }
            };
            let batch_id = rt.clash_batch_new(export_time_ms, include_svg, &placements);
            post_json(logic::reply_ok(id, json!(batch_id)));
        }
        "kernel:clashBatchSliceSection" => {
            let parsed: ClashSliceSectionArgs = match serde_json::from_value(args) {
                Ok(v) => v,
                Err(e) => {
                    post_err(
                        &post_json,
                        id,
                        &KernelErr::internal(trf(Msg::InvalidArgsIn, &[&"clashBatchSliceSection", &e])),
                    );
                    return true;
                }
            };
            std::thread::spawn(move || match rt.clash_batch_slice_section(parsed) {
                Ok(res) => {
                    post_binary(
                        id,
                        json!({
                            "kind": "clash-section",
                            "svg": res.svg,
                            "widthM": res.width_m,
                            "heightM": res.height_m,
                        }),
                        res.dxf_bytes,
                    );
                }
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:clashBatchMergeBegin" => {
            let batch_id = match req_str(&args, "batchId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            let columns = args.get("columns").and_then(Value::as_u64).unwrap_or(0) as u32;
            let margin_m = args.get("marginM").and_then(Value::as_f64).unwrap_or(1.0);
            std::thread::spawn(move || match rt.clash_batch_merge_begin(&batch_id, columns, margin_m) {
                Ok(()) => post_json(logic::reply_ok(id, json!(true))),
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:clashBatchMergeNext" => {
            let batch_id = match req_str(&args, "batchId") {
                Ok(v) => v,
                Err(e) => {
                    post_err(&post_json, id, &e);
                    return true;
                }
            };
            let target = args
                .get("targetBytes")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .unwrap_or(16 * 1024 * 1024);
            std::thread::spawn(move || match rt.clash_batch_merge_next(&batch_id, target) {
                Ok(Some(bytes)) => post_binary(id, json!({ "kind": "bytes" }), bytes),
                Ok(None) => post_json(logic::reply_ok(id, Value::Null)),
                Err(err) => post_err(&post_json, id, &err),
            });
        }
        "kernel:clashBatchDiscard" => {
            if let Ok(batch_id) = req_str(&args, "batchId") {
                rt.clash_batch_discard(&batch_id);
            }
            post_json(logic::reply_ok(id, json!(true)));
        }
        "kernel:applyClashDxf" => {
            let uploaded = args
                .get("uploadId")
                .and_then(Value::as_str)
                .and_then(|uid| uploads.lock().unwrap().remove(uid));
            let (Ok(model_id), Ok(_upload_id), Ok(self_model_id), Ok(conflict)) = (
                req_str(&args, "modelId"),
                req_str(&args, "uploadId"),
                req_str(&args, "selfModelId"),
                req_str(&args, "conflict"),
            ) else {
                post_err(&post_json, id, &KernelErr::internal(trf(Msg::InvalidParamsIn, &[&"applyClashDxf"])));
                return true;
            };
            let open_model_ids: Vec<String> = args
                .get("openModelIds")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_else(|| rt.open_model_ids());
            let exclude: Vec<u32> = args
                .get("exclude")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_u64)
                        .filter_map(|v| u32::try_from(v).ok())
                        .collect()
                })
                .unwrap_or_default();
            let now_ms = args.get("nowMs").and_then(Value::as_f64).unwrap_or(0.0);
            let Some(dxf_bytes) = uploaded else {
                post_err(&post_json, id, &KernelErr::internal(tr(Msg::DxfUploadMissing)));
                return true;
            };
            std::thread::spawn(move || {
                match rt.apply_clash_dxf(
                    &model_id,
                    dxf_bytes,
                    self_model_id,
                    open_model_ids,
                    exclude,
                    conflict,
                    now_ms,
                ) {
                    Ok((patched_ifc, diff_json)) => {
                        post_binary(id, json!({ "kind": "roundtrip", "diffJson": diff_json }), patched_ifc);
                    }
                    Err(err) => post_err(&post_json, id, &err),
                }
            });
        }
        "kernel:cacheUsage" => {
            let (models, bytes) = rt.cache_usage();
            post_json(logic::reply_ok(id, json!({ "models": models, "bytes": bytes })));
        }
        "kernel:clearCache" => {
            rt.clear_cache();
            post_json(logic::reply_ok(id, json!(true)));
        }
        other => {
            post_json(logic::reply_err(id, &trf(Msg::UnknownKernelCommand, &[&other])));
        }
    }
    true
}
