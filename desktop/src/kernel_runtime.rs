//! Platform-independent native Rust kernel runtime for the desktop shell (E8).
//!
//! Each open IFC model runs on its own dedicated OS thread with an 8 MiB stack, mirroring the
//! per-model isolation of browser Web Workers while removing the 4 GiB wasm32 memory cap and
//! local HTTP file-copy overhead. Multi-model drawings, clash detection, and clash alignment DXF
//! slicing execute directly in Rust memory without per-chunk IPC round trips through JavaScript.

use crate::i18n::{tr, trf, Msg};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Instant;

use glam::DMat4;
use kernel_core::batch_wire::{encode_element_shape, encode_wire_batch};
use kernel_core::clash::{capsule_bounds, swept_bounds, ClashSessionStore, RawElementMesh};
use kernel_core::clash_dxf::{ApplyScope, ClashBatchStore, ClashSectionResult, ConflictPolicy};
use kernel_core::drawing::{DrawingRequest, ExportOptions, LayerColouring, SheetStore};
use kernel_core::loaded::{LoadedModel, OpenError};
use kernel_core::section_grid::SectionGridStore;
use kernel_core::wire;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::disk_cache::{
    bytes_quick_key, file_quick_key, sha256_bytes, sha256_file, CachedBatchStep, DiskCache,
    DiskCacheReader, DiskCacheWriter,
};

pub const MAX_TRIANGLES_PER_BATCH: usize = 65_536;
pub const MAX_TRIANGLES_PER_CHUNK: usize = 65_536;
const MODEL_THREAD_STACK_BYTES: usize = 8 * 1024 * 1024;
const NATIVE_CLASH_CACHE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct KernelErr {
    pub code: &'static str,
    pub message: String,
    pub offset: Option<usize>,
    /// The model's native thread is gone (it panicked): the page must treat the model as crashed,
    /// as it does when a WASM Worker dies. Ordinary `internal` failures leave the model usable.
    pub fatal: bool,
}

impl KernelErr {
    pub fn new(code: &'static str, message: impl Into<String>, offset: Option<usize>) -> Self {
        Self { code, message: message.into(), offset, fatal: false }
    }

    pub fn model_not_open(model_id: &str) -> Self {
        Self::new("model-not-open", trf(Msg::ModelNotOpen, &[&model_id]), None)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("internal", message, None)
    }

    fn from_open(error: OpenError) -> Self {
        match error {
            OpenError::Parse(err) => Self::new("parse", err.to_string(), Some(err.offset())),
            OpenError::UnsupportedSchema(ids) => Self::new(
                "unsupported-schema",
                format!("schema not supported: {}", ids.join(", ")),
                None,
            ),
        }
    }
}

pub enum StreamStepOut {
    Batch {
        wire_bytes: Vec<u8>,
        processed_elements: u32,
        total_elements: u32,
    },
    Complete {
        json: String,
    },
}

enum ModelSource {
    Path(PathBuf),
    Bytes(Vec<u8>),
}

enum ModelCmd {
    Place {
        placement: [f64; 16],
        reply: mpsc::Sender<Result<(), KernelErr>>,
    },
    StartStream {
        reply: mpsc::Sender<Result<(), KernelErr>>,
    },
    NextBatch {
        max_triangles: usize,
        reply: mpsc::Sender<Result<StreamStepOut, KernelErr>>,
    },
    SpatialTree {
        reply: mpsc::Sender<Result<Option<String>, KernelErr>>,
    },
    ElementDetails {
        express_id: u32,
        reply: mpsc::Sender<Result<Option<String>, KernelErr>>,
    },
    ElementSnapshots {
        reply: mpsc::Sender<Result<String, KernelErr>>,
    },
    FindElements {
        field: String,
        text: String,
        property_name: Option<String>,
        reply: mpsc::Sender<Result<Vec<u32>, KernelErr>>,
    },
    ElementMesh {
        express_id: u32,
        reply: mpsc::Sender<Result<Option<Vec<u8>>, KernelErr>>,
    },
    ElementBounds {
        express_ids: Vec<u32>,
        reply: mpsc::Sender<Result<Vec<f64>, KernelErr>>,
    },
    RawElementMesh {
        express_id: u32,
        reply: mpsc::Sender<Result<Option<RawElementMesh>, KernelErr>>,
    },
    ElementSlabSpan {
        express_id: u32,
        tx: f64,
        ty: f64,
        px: f64,
        py: f64,
        pz: f64,
        long_min_extent_m: f64,
        long_aspect_ratio: f64,
        max_transverse_slab_m: f64,
        reply: mpsc::Sender<Result<Option<[f64; 7]>, KernelErr>>,
    },
    CullAndSlabChunk {
        tx: f64,
        ty: f64,
        s_min: f64,
        s_max: f64,
        eps: f64,
        transform: Option<[f64; 16]>,
        reply: mpsc::Sender<Result<Vec<u8>, KernelErr>>,
    },
    DrawChunks {
        request: DrawingRequest,
        max_triangles: usize,
        chunk_tx: mpsc::SyncSender<Vec<u8>>,
        reply: mpsc::Sender<Result<String, KernelErr>>,
    },
    ApplyClashDxf {
        dxf_bytes: Vec<u8>,
        self_model_id: String,
        open_model_ids: Vec<String>,
        exclude: Vec<u32>,
        conflict: String,
        now_ms: f64,
        reply: mpsc::Sender<Result<(Vec<u8>, String), KernelErr>>,
    },
    #[cfg(test)]
    PanicForTest(mpsc::Sender<Result<(), KernelErr>>),
}

struct ModelThreadState {
    source: Option<ModelSource>,
    model: Option<LoadedModel>,
    replay: Option<DiskCacheReader>,
    writing: Option<WriterState>,
    cached_tree: Option<Option<String>>,
    sequence: u32,
    placement: Option<[f64; 16]>,
    summary: String,
    /// Where its first stream would be cached.
    slot: Option<CacheSlot>,
}

struct WriterState {
    writer: DiskCacheWriter,
    complete: bool,
}

struct CacheSlot {
    cache: DiskCache,
    quick_key: [u8; 32],
    file_hash: [u8; 32],
}

impl CacheSlot {
    /// The slot of the same file placed by a matrix: its geometry differs, so its cache does too.
    fn placed(self, placement: &[f64; 16]) -> Self {
        let salted = |hash: [u8; 32]| {
            let mut bytes = hash.to_vec();
            bytes.extend(placement.iter().flat_map(|value| value.to_le_bytes()));
            sha256_bytes(&bytes)
        };
        Self {
            quick_key: salted(self.quick_key),
            file_hash: salted(self.file_hash),
            cache: self.cache,
        }
    }
}

fn set_placement(model: &mut LoadedModel, placement: &[f64; 16]) -> Result<(), KernelErr> {
    if model.set_placement(placement) {
        Ok(())
    } else {
        Err(KernelErr::internal(trf(Msg::InvalidParamsIn, &[&"placeModel"])))
    }
}

impl ModelThreadState {
    fn open(source: ModelSource, cache: Option<&DiskCache>) -> Result<(Self, String), KernelErr> {
        let quick_key = match &source {
            ModelSource::Path(p) => file_quick_key(p).ok(),
            ModelSource::Bytes(b) => Some(bytes_quick_key(b)),
        };

        let compute_full_hash = |src: &ModelSource| -> Option<[u8; 32]> {
            match src {
                ModelSource::Path(p) => sha256_file(p).ok(),
                ModelSource::Bytes(b) => Some(sha256_bytes(b)),
            }
        };

        if let (Some(cache), Some(qk)) = (cache, quick_key.as_ref()) {
            let mut full_hash_memo: Option<Option<[u8; 32]>> = None;
            let hit = cache.try_open_reader(qk, || {
                *full_hash_memo.get_or_insert_with(|| compute_full_hash(&source))
            });
            if let Some(mut reader) = hit {
                match (reader.summary(), reader.tree()) {
                    (Ok(summary), Ok(tree)) => {
                        let slot = full_hash_memo.flatten().map(|file_hash| CacheSlot {
                            cache: cache.clone(),
                            quick_key: *qk,
                            file_hash,
                        });
                        let state = Self {
                            placement: None,
                            summary: summary.clone(),
                            slot,
                            source: Some(source),
                            model: None,
                            replay: Some(reader),
                            writing: None,
                            cached_tree: Some(tree),
                            sequence: 0,
                        };
                        return Ok((state, summary));
                    }
                    _ => {
                        reader.purge();
                    }
                }
            }
        }

        let bytes = match source {
            ModelSource::Path(ref p) => std::fs::read(p)
                .map_err(|e| KernelErr::internal(trf(Msg::ReadFailed, &[&p.display(), &e])))?,
            ModelSource::Bytes(b) => b,
        };
        let qk = quick_key.unwrap_or_else(|| bytes_quick_key(&bytes));
        let full_hash_bytes = cache.map(|_| sha256_bytes(&bytes));

        let model = LoadedModel::open(bytes).map_err(KernelErr::from_open)?;
        let summary = model.summary_json();
        let slot = cache.zip(full_hash_bytes).map(|(cache, file_hash)| CacheSlot {
            cache: cache.clone(),
            quick_key: qk,
            file_hash,
        });

        let state = Self {
            placement: None,
            summary: summary.clone(),
            slot,
            source: None,
            model: Some(model),
            replay: None,
            writing: None,
            cached_tree: None,
            sequence: 0,
        };
        Ok((state, summary))
    }

    fn ensure_loaded(&mut self) -> Result<&mut LoadedModel, KernelErr> {
        if self.model.is_none() {
            let src = self
                .source
                .take()
                .ok_or_else(|| KernelErr::internal(tr(Msg::SourceUnavailable)))?;
            let bytes = match src {
                ModelSource::Path(p) => std::fs::read(&p).map_err(|e| {
                    KernelErr::internal(trf(Msg::ReadFailed, &[&p.display(), &e]))
                })?,
                ModelSource::Bytes(b) => b,
            };
            let mut loaded = LoadedModel::open(bytes).map_err(KernelErr::from_open)?;
            if let Some(placement) = &self.placement {
                set_placement(&mut loaded, placement)?;
            }
            self.model = Some(loaded);
        }
        Ok(self.model.as_mut().expect("model loaded"))
    }

    /// Places the opened model, before its first stream. An unplaced cache being replayed is
    /// closed and kept: it still serves the same file on its own.
    fn place(&mut self, placement: [f64; 16]) -> Result<(), KernelErr> {
        if let Some(model) = self.model.as_mut() {
            set_placement(model, &placement)?;
        }
        self.placement = Some(placement);
        self.cached_tree = None;
        self.replay = None;
        self.slot = self.slot.take().map(|slot| slot.placed(&placement));
        let hit = self
            .slot
            .as_ref()
            .and_then(|slot| slot.cache.try_open_reader(&slot.quick_key, || Some(slot.file_hash)));
        if let Some(mut reader) = hit {
            match reader.tree() {
                Ok(tree) => {
                    self.cached_tree = Some(tree);
                    self.replay = Some(reader);
                }
                Err(_) => reader.purge(),
            }
        }
        Ok(())
    }

    fn handle(&mut self, cmd: ModelCmd) {
        match cmd {
            ModelCmd::Place { placement, reply } => {
                let _ = reply.send(self.place(placement));
            }
            ModelCmd::StartStream { reply } => {
                self.sequence = 0;
                let slot = self.slot.take();
                if let Some(reader) = self.replay.as_mut() {
                    reader.rewind();
                    let _ = reply.send(Ok(()));
                    return;
                }
                // Only the first stream of an open is cached: a second would write its batches again.
                if let Some(w) = self.writing.take() {
                    w.writer.abort();
                }
                self.writing = slot
                    .and_then(|s| {
                        s.cache.maybe_start_writer(&s.quick_key, || Some(s.file_hash), &self.summary)
                    })
                    .map(|writer| WriterState { writer, complete: false });
                let res = self.ensure_loaded().map(|m| m.start_stream());
                let _ = reply.send(res);
            }
            ModelCmd::NextBatch { max_triangles, reply } => {
                if let Some(mut reader) = self.replay.take() {
                    match reader.next_step() {
                        Ok(CachedBatchStep::Batch(wire_bytes)) => {
                            let (processed, total) = read_batch_progress(&wire_bytes);
                            self.replay = Some(reader);
                            let _ = reply.send(Ok(StreamStepOut::Batch {
                                wire_bytes,
                                processed_elements: processed,
                                total_elements: total,
                            }));
                            return;
                        }
                        Ok(CachedBatchStep::Complete(json)) => {
                            let _ = reply.send(Ok(StreamStepOut::Complete { json }));
                            return;
                        }
                        Err(_) => {
                            reader.purge();
                            // Corrupt cache during replay: surface error after purging so retry reopens cleanly.
                            let _ = reply.send(Err(KernelErr::internal(
                                tr(Msg::CacheCorrupt),
                            )));
                            return;
                        }
                    }
                }

                let res = match self.ensure_loaded() {
                    Err(e) => Err(e),
                    Ok(_) => {
                        let model = self.model.as_mut().expect("model loaded");
                        if let Some(batch) = model.next_batch(max_triangles) {
                            self.sequence += 1;
                            let processed = model.processed_elements() as u32;
                            let total = model.total_elements() as u32;
                            let packed = wire::pack(batch);
                            let wire_bytes =
                                encode_wire_batch(&packed, self.sequence, processed, total);
                            if let Some(w) = self.writing.as_mut() {
                                if w.writer.write_batch(&wire_bytes).is_err() {
                                    if let Some(failed) = self.writing.take() {
                                        failed.writer.abort();
                                    }
                                }
                            }
                            Ok(StreamStepOut::Batch {
                                wire_bytes,
                                processed_elements: processed,
                                total_elements: total,
                            })
                        } else {
                            let json = model.finish_stream();
                            if let Some(w) = self.writing.as_mut() {
                                if w.writer.write_complete(&json).is_ok() {
                                    w.complete = true;
                                } else if let Some(failed) = self.writing.take() {
                                    failed.writer.abort();
                                }
                            }
                            Ok(StreamStepOut::Complete { json })
                        }
                    }
                };
                let _ = reply.send(res);
            }
            ModelCmd::SpatialTree { reply } => {
                if let Some(cached) = self.cached_tree.clone() {
                    let _ = reply.send(Ok(cached));
                    return;
                }
                let res = self.ensure_loaded().map(|m| m.spatial_tree_json());
                if let Ok(ref tree) = res {
                    self.cached_tree = Some(tree.clone());
                    if let Some(w) = self.writing.take() {
                        if w.complete {
                            let _ = w.writer.finish(tree.as_deref());
                        } else {
                            w.writer.abort();
                        }
                    }
                }
                let _ = reply.send(res);
            }
            ModelCmd::ElementDetails { express_id, reply } => {
                let res = self.ensure_loaded().map(|m| m.element_details_json(express_id));
                let _ = reply.send(res);
            }
            ModelCmd::ElementSnapshots { reply } => {
                let res = self.ensure_loaded().map(|m| m.element_snapshots_json());
                let _ = reply.send(res);
            }
            ModelCmd::FindElements { field, text, property_name, reply } => {
                let res = self.ensure_loaded().and_then(|m| {
                    m.find_elements(&field, &text, property_name.as_deref())
                        .ok_or_else(|| KernelErr::internal(format!("unknown search field: {field}")))
                });
                let _ = reply.send(res);
            }
            ModelCmd::ElementMesh { express_id, reply } => {
                let res = self
                    .ensure_loaded()
                    .map(|m| m.element_mesh(express_id).map(|s| encode_element_shape(&s)));
                let _ = reply.send(res);
            }
            ModelCmd::ElementBounds { express_ids, reply } => {
                let res = self.ensure_loaded().map(|m| m.element_bounds(&express_ids));
                let _ = reply.send(res);
            }
            ModelCmd::RawElementMesh { express_id, reply } => {
                let res = self.ensure_loaded().map(|m| m.raw_element_mesh(express_id));
                let _ = reply.send(res);
            }
            ModelCmd::ElementSlabSpan {
                express_id,
                tx,
                ty,
                px,
                py,
                pz,
                long_min_extent_m,
                long_aspect_ratio,
                max_transverse_slab_m,
                reply,
            } => {
                let res = self.ensure_loaded().map(|m| {
                    m.element_slab_span(
                        express_id,
                        tx,
                        ty,
                        px,
                        py,
                        pz,
                        long_min_extent_m,
                        long_aspect_ratio,
                        max_transverse_slab_m,
                    )
                });
                let _ = reply.send(res);
            }
            ModelCmd::CullAndSlabChunk { tx, ty, s_min, s_max, eps, transform, reply } => {
                let res = self.ensure_loaded().map(|m| {
                    let ids = m.cull_elements_by_slab(tx, ty, s_min, s_max, eps);
                    if ids.is_empty() {
                        return Vec::new();
                    }
                    let xf = transform.map(|arr| DMat4::from_cols_array(&arr));
                    m.slab_chunk_for_elements(&ids, xf)
                });
                let _ = reply.send(res);
            }
            ModelCmd::DrawChunks { request, max_triangles, chunk_tx, reply } => {
                let res = self.ensure_loaded().map(|m| {
                    m.start_drawing(request);
                    while let Some(chunk) = m.next_drawing_chunk(max_triangles) {
                        if chunk_tx.send(chunk).is_err() {
                            break;
                        }
                    }
                    m.finish_drawing()
                });
                let _ = reply.send(res);
            }
            ModelCmd::ApplyClashDxf {
                dxf_bytes,
                self_model_id,
                open_model_ids,
                exclude,
                conflict,
                now_ms,
                reply,
            } => {
                let res = self.ensure_loaded().and_then(|m| {
                    let scope = ApplyScope {
                        self_model_id: Some(self_model_id),
                        open_model_ids,
                        exclude,
                        require_global_id: true,
                        conflict: ConflictPolicy::parse(&conflict),
                        now_ms: (now_ms.is_finite() && now_ms >= 0.0).then_some(now_ms),
                    };
                    m.apply_clash_dxf(&dxf_bytes, &scope)
                        .map_err(|msg| KernelErr::new("parse", msg, None))
                });
                let _ = reply.send(res);
            }
            #[cfg(test)]
            ModelCmd::PanicForTest(reply) => {
                drop(reply);
                panic!("simulated native model thread panic");
            }
        }
    }
}

fn read_batch_progress(wire_bytes: &[u8]) -> (u32, u32) {
    if wire_bytes.len() < 88 {
        return (0, 0);
    }
    let processed = u32::from_le_bytes(wire_bytes[80..84].try_into().unwrap_or([0; 4]));
    let total = u32::from_le_bytes(wire_bytes[84..88].try_into().unwrap_or([0; 4]));
    (processed, total)
}

#[derive(Clone)]
struct ModelHandle {
    tx: mpsc::Sender<ModelCmd>,
    closed: Arc<AtomicBool>,
}

impl ModelHandle {
    fn spawn(
        model_id: &str,
        source: ModelSource,
        cache: Option<DiskCache>,
    ) -> Result<(Self, String), KernelErr> {
        let (cmd_tx, cmd_rx) = mpsc::channel::<ModelCmd>();
        let (init_tx, init_rx) = mpsc::channel::<Result<String, KernelErr>>();
        let closed = Arc::new(AtomicBool::new(false));
        let name = format!("gubim-model-{}", &model_id[..model_id.len().min(24)]);
        std::thread::Builder::new()
            .name(name)
            .stack_size(MODEL_THREAD_STACK_BYTES)
            .spawn(move || {
                let opened = catch_unwind(AssertUnwindSafe(|| {
                    ModelThreadState::open(source, cache.as_ref())
                }));
                match opened {
                    Ok(Ok((mut state, summary))) => {
                        let _ = init_tx.send(Ok(summary));
                        while let Ok(cmd) = cmd_rx.recv() {
                            if catch_unwind(AssertUnwindSafe(|| state.handle(cmd))).is_err() {
                                break;
                            }
                        }
                    }
                    Ok(Err(err)) => {
                        let _ = init_tx.send(Err(err));
                    }
                    Err(_) => {
                        let _ = init_tx.send(Err(KernelErr::internal(
                            tr(Msg::ThreadPanicOnOpen),
                        )));
                    }
                }
            })
            .map_err(|e| KernelErr::internal(trf(Msg::ThreadSpawnFailed, &[&e])))?;

        let summary = init_rx
            .recv()
            .map_err(|_| KernelErr::internal(tr(Msg::ThreadClosedUnexpectedly)))??;
        Ok((Self { tx: cmd_tx, closed }, summary))
    }

    fn mark_closed(&self) {
        self.closed.store(true, Ordering::Release);
    }

    fn disconnected_err(&self) -> KernelErr {
        if self.closed.load(Ordering::Acquire) {
            KernelErr::new("model-not-open", tr(Msg::ModelClosed), None)
        } else {
            KernelErr {
                fatal: true,
                ..KernelErr::internal(tr(Msg::ThreadDied))
            }
        }
    }

    fn call<T>(&self, build: impl FnOnce(mpsc::Sender<Result<T, KernelErr>>) -> ModelCmd) -> Result<T, KernelErr> {
        let (reply_tx, reply_rx) = mpsc::channel();
        self.tx
            .send(build(reply_tx))
            .map_err(|_| self.disconnected_err())?;
        reply_rx
            .recv()
            .map_err(|_| self.disconnected_err())?
    }
}

#[derive(Debug, Deserialize)]
pub struct DrawingModelInput {
    pub index: u32,
    #[serde(rename = "modelId")]
    pub model_id: String,
    #[serde(deserialize_with = "f64_list_null_as_nan")]
    pub request: Vec<f64>,
    /// Colour by property: flat `[expressId, group, ...]` into [`DrawingColouringInput`].
    #[serde(default, rename = "elementGroups")]
    pub element_groups: Vec<u32>,
}

/// Colour-by-property groups of a drawing: one label and one `0xRRGGBB` colour per group.
#[derive(Debug, Default, Deserialize)]
pub struct DrawingColouringInput {
    pub labels: Vec<String>,
    pub colours: Vec<u32>,
}

/// JSON encodes NaN/Infinity as `null`; read it back as NaN, which `DrawingRequest::decode`
/// takes as unlimited depth (same rule as the bridge's `sheetRequest`).
fn f64_list_null_as_nan<'de, D>(deserializer: D) -> Result<Vec<f64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = Vec::<Option<f64>>::deserialize(deserializer)?;
    Ok(raw.into_iter().map(|v| v.unwrap_or(f64::NAN)).collect())
}

#[derive(Debug, Serialize)]
pub struct GenerateDrawingOut {
    #[serde(rename = "drawingId")]
    pub drawing_id: String,
    #[serde(rename = "keptModelIndices")]
    pub kept_model_indices: Vec<u32>,
    #[serde(rename = "lostModelIds")]
    pub lost_model_ids: Vec<String>,
    #[serde(rename = "modelDiagnostics")]
    pub model_diagnostics: Vec<(String, String)>,
    #[serde(rename = "sheetDiagnosticsJson")]
    pub sheet_diagnostics_json: String,
}

#[derive(Debug, Deserialize)]
pub struct ClashSpecInput {
    #[serde(rename = "modelId")]
    pub model_id: String,
    #[serde(rename = "expressIds")]
    pub express_ids: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Deserialize)]
pub struct ElementRefInput {
    #[serde(rename = "modelId")]
    pub model_id: String,
    #[serde(rename = "expressId")]
    pub express_id: u32,
}

#[derive(Debug, Deserialize)]
pub struct SweptQueryInput {
    #[serde(rename = "queryId")]
    pub query_id: String,
    #[serde(rename = "movingElement")]
    pub moving_element: ElementRefInput,
    #[serde(rename = "posesFlat")]
    pub poses_flat: Vec<f64>,
    pub obstacles: Vec<ElementRefInput>,
    #[serde(rename = "clearanceM")]
    pub clearance_m: f64,
}

#[derive(Debug, Deserialize)]
pub struct CapsuleQueryInput {
    #[serde(rename = "queryId")]
    pub query_id: String,
    #[serde(rename = "capsulesFlat")]
    pub capsules_flat: Vec<f64>,
    pub obstacles: Vec<ElementRefInput>,
    #[serde(rename = "clearanceM")]
    pub clearance_m: f64,
}

#[derive(Debug, Deserialize)]
pub struct SweptCollisionArgs {
    #[serde(rename = "sweptQueries")]
    pub swept_queries: Vec<SweptQueryInput>,
    #[serde(rename = "capsuleQueries")]
    pub capsule_queries: Vec<CapsuleQueryInput>,
    /// Zero or absent means no limit.
    #[serde(rename = "maxHitsPerQuery", default)]
    pub max_hits_per_query: Option<f64>,
}

/// One collision of a swept or capsule query, before it becomes JSON.
struct SweptHit {
    obstacle: ElementRefInput,
    hard: bool,
    t_or_segment: f64,
    penetration_m: f64,
    gap_m: f64,
    point: [f64; 3],
}

impl SweptHit {
    fn by_severity(&self, other: &Self) -> std::cmp::Ordering {
        other
            .hard
            .cmp(&self.hard)
            .then_with(|| other.penetration_m.total_cmp(&self.penetration_m))
            .then_with(|| self.gap_m.total_cmp(&other.gap_m))
    }

    fn into_json(self, query_id: &str) -> Value {
        json!({
            "queryId": query_id,
            "obstacle": {
                "modelId": self.obstacle.model_id,
                "expressId": self.obstacle.express_id,
            },
            "kind": if self.hard { "hard" } else { "soft" },
            "tOrSegment": self.t_or_segment,
            "penetrationM": self.penetration_m,
            "gapM": self.gap_m,
            "point": self.point,
        })
    }
}

/// Unique obstacles whose box comes within `clearance` of `reach`, in request order.
fn reachable_obstacles(
    boxes: &HashMap<ElementRefInput, [f64; 6]>,
    reach: Option<[f64; 6]>,
    obstacles: &[ElementRefInput],
    clearance: f64,
    exclude: Option<&ElementRefInput>,
) -> Vec<ElementRefInput> {
    let Some(reach) = reach else {
        return Vec::new();
    };
    let mut seen: HashSet<&ElementRefInput> = HashSet::new();
    obstacles
        .iter()
        .filter(|r| Some(*r) != exclude && seen.insert(r))
        .filter(|r| {
            boxes.get(r).is_some_and(|b| {
                (0..3).all(|i| {
                    reach[i] <= b[i + 3] + clearance && b[i] <= reach[i + 3] + clearance
                })
            })
        })
        .cloned()
        .collect()
}

#[derive(Debug, Deserialize)]
pub struct ClashSliceModelInput {
    #[serde(rename = "modelIndex")]
    pub model_index: u32,
    #[serde(rename = "modelId")]
    pub model_id: String,
    pub tx: f64,
    pub ty: f64,
    #[serde(rename = "sMin")]
    pub s_min: f64,
    #[serde(rename = "sMax")]
    pub s_max: f64,
    pub eps: f64,
    pub transform: Option<Vec<f64>>,
}

#[derive(Debug, Deserialize)]
pub struct ClashSliceSectionArgs {
    #[serde(rename = "batchId")]
    pub batch_id: String,
    pub models: Vec<ClashSliceModelInput>,
    pub origin: [f64; 3],
    pub normal: [f64; 3],
    #[serde(rename = "depthM")]
    pub depth_m: f64,
    #[serde(rename = "clashAModelIndices")]
    pub clash_a_model_indices: Vec<u32>,
    #[serde(rename = "clashAIds")]
    pub clash_a_ids: Vec<u32>,
    #[serde(rename = "clashAGuids")]
    pub clash_a_guids: Vec<String>,
    #[serde(rename = "clashAOwners")]
    pub clash_a_owners: Vec<String>,
    #[serde(rename = "clashBModelIndices")]
    pub clash_b_model_indices: Vec<u32>,
    #[serde(rename = "clashBIds")]
    pub clash_b_ids: Vec<u32>,
    #[serde(rename = "clashPoints")]
    pub clash_points: Vec<[f64; 3]>,
    #[serde(rename = "alignmentPoint")]
    pub alignment_point: [f64; 3],
    #[serde(rename = "modelId")]
    pub model_id: String,
    #[serde(rename = "pkM")]
    pub pk_m: f64,
    #[serde(rename = "pkLabel")]
    pub pk_label: String,
    #[serde(rename = "sMin")]
    pub s_min: f64,
    #[serde(rename = "sMax")]
    pub s_max: f64,
    pub annotations: Vec<String>,
}

/// Multi-threaded native kernel host shared by all desktop requests.
pub struct KernelRuntime {
    models: Mutex<HashMap<String, ModelHandle>>,
    opening: Mutex<HashMap<String, u64>>,
    sheets: Mutex<HashMap<String, SheetStore>>,
    grids: Mutex<HashMap<String, SectionGridStore>>,
    clash_batches: Mutex<HashMap<String, ClashBatchStore>>,
    next_open_gen: AtomicU64,
    next_sheet: AtomicU64,
    next_grid: AtomicU64,
    next_clash_batch: AtomicU64,
    disk_cache: Option<DiskCache>,
}

impl KernelRuntime {
    pub fn new(cache_dir: Option<PathBuf>) -> Self {
        Self {
            models: Mutex::new(HashMap::new()),
            opening: Mutex::new(HashMap::new()),
            sheets: Mutex::new(HashMap::new()),
            grids: Mutex::new(HashMap::new()),
            clash_batches: Mutex::new(HashMap::new()),
            next_open_gen: AtomicU64::new(1),
            next_sheet: AtomicU64::new(1),
            next_grid: AtomicU64::new(1),
            next_clash_batch: AtomicU64::new(1),
            disk_cache: cache_dir.map(|d| DiskCache::new(d, MAX_TRIANGLES_PER_BATCH)),
        }
    }

    pub fn open_from_path(&self, model_id: &str, path: PathBuf) -> Result<String, KernelErr> {
        self.open_source(model_id, ModelSource::Path(path))
    }

    pub fn open_from_bytes(&self, model_id: &str, bytes: Vec<u8>) -> Result<String, KernelErr> {
        self.open_source(model_id, ModelSource::Bytes(bytes))
    }

    fn open_source(&self, model_id: &str, source: ModelSource) -> Result<String, KernelErr> {
        self.open_source_inner(model_id, source, || {})
    }

    fn open_source_inner(
        &self,
        model_id: &str,
        source: ModelSource,
        before_register: impl FnOnce(),
    ) -> Result<String, KernelErr> {
        let open_gen = {
            let guard = self.models.lock().unwrap();
            let mut opening = self.opening.lock().unwrap();
            if guard.contains_key(model_id) || opening.contains_key(model_id) {
                return Err(KernelErr::internal(trf(Msg::ModelAlreadyOpen, &[&model_id])));
            }
            let gen_id = self.next_open_gen.fetch_add(1, Ordering::Relaxed);
            opening.insert(model_id.to_string(), gen_id);
            gen_id
        };
        let spawned = ModelHandle::spawn(model_id, source, self.disk_cache.clone());
        before_register();
        let mut guard = self.models.lock().unwrap();
        let mut opening = self.opening.lock().unwrap();
        let still_valid = opening.get(model_id) == Some(&open_gen);
        if still_valid {
            opening.remove(model_id);
        }
        match spawned {
            Ok((handle, summary)) => {
                if !still_valid || guard.contains_key(model_id) {
                    handle.mark_closed();
                    drop(handle);
                    return Err(KernelErr::model_not_open(model_id));
                }
                guard.insert(model_id.to_string(), handle);
                Ok(summary)
            }
            Err(err) => {
                if !still_valid {
                    Err(KernelErr::model_not_open(model_id))
                } else {
                    Err(err)
                }
            }
        }
    }

    fn handle_of(&self, model_id: &str) -> Result<ModelHandle, KernelErr> {
        self.models
            .lock()
            .unwrap()
            .get(model_id)
            .cloned()
            .ok_or_else(|| KernelErr::model_not_open(model_id))
    }

    pub fn close_model(&self, model_id: &str) {
        let mut guard = self.models.lock().unwrap();
        let mut opening = self.opening.lock().unwrap();
        opening.remove(model_id);
        if let Some(handle) = guard.remove(model_id) {
            handle.mark_closed();
        }
    }

    pub fn open_model_ids(&self) -> Vec<String> {
        self.models.lock().unwrap().keys().cloned().collect()
    }

    pub fn place_model(&self, model_id: &str, placement: [f64; 16]) -> Result<(), KernelErr> {
        self.handle_of(model_id)?
            .call(|reply| ModelCmd::Place { placement, reply })
    }

    pub fn start_stream(&self, model_id: &str) -> Result<(), KernelErr> {
        self.handle_of(model_id)?
            .call(|reply| ModelCmd::StartStream { reply })
    }

    pub fn next_batch(
        &self,
        model_id: &str,
        max_triangles: usize,
    ) -> Result<StreamStepOut, KernelErr> {
        self.handle_of(model_id)?
            .call(|reply| ModelCmd::NextBatch { max_triangles, reply })
    }

    pub fn spatial_tree(&self, model_id: &str) -> Result<Option<String>, KernelErr> {
        let Ok(handle) = self.handle_of(model_id) else {
            return Ok(None);
        };
        match handle.call(|reply| ModelCmd::SpatialTree { reply }) {
            Ok(v) => Ok(v),
            Err(e) if e.code == "model-not-open" => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub fn element_details(&self, model_id: &str, express_id: u32) -> Result<Option<String>, KernelErr> {
        let Ok(handle) = self.handle_of(model_id) else {
            return Ok(None);
        };
        match handle.call(|reply| ModelCmd::ElementDetails { express_id, reply }) {
            Ok(v) => Ok(v),
            Err(e) if e.code == "model-not-open" => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub fn element_snapshots(&self, model_id: &str) -> Result<String, KernelErr> {
        let Ok(handle) = self.handle_of(model_id) else {
            return Ok("[]".into());
        };
        match handle.call(|reply| ModelCmd::ElementSnapshots { reply }) {
            Ok(v) => Ok(v),
            Err(e) if e.code == "model-not-open" => Ok("[]".into()),
            Err(e) => Err(e),
        }
    }

    pub fn find_elements(
        &self,
        model_id: &str,
        field: String,
        text: String,
        property_name: Option<String>,
    ) -> Result<Vec<u32>, KernelErr> {
        let Ok(handle) = self.handle_of(model_id) else {
            return Ok(Vec::new());
        };
        match handle.call(|reply| ModelCmd::FindElements { field, text, property_name, reply }) {
            Ok(v) => Ok(v),
            Err(e) if e.code == "model-not-open" => Ok(Vec::new()),
            Err(e) => Err(e),
        }
    }

    pub fn element_mesh(&self, model_id: &str, express_id: u32) -> Result<Option<Vec<u8>>, KernelErr> {
        let Ok(handle) = self.handle_of(model_id) else {
            return Ok(None);
        };
        match handle.call(|reply| ModelCmd::ElementMesh { express_id, reply }) {
            Ok(v) => Ok(v),
            Err(e) if e.code == "model-not-open" => Ok(None),
            Err(e) => Err(e),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn element_slab_span(
        &self,
        model_id: &str,
        express_id: u32,
        tx: f64,
        ty: f64,
        px: f64,
        py: f64,
        pz: f64,
        long_min_extent_m: f64,
        long_aspect_ratio: f64,
        max_transverse_slab_m: f64,
    ) -> Result<Option<[f64; 7]>, KernelErr> {
        let Ok(handle) = self.handle_of(model_id) else {
            return Ok(None);
        };
        match handle.call(|reply| ModelCmd::ElementSlabSpan {
            express_id,
            tx,
            ty,
            px,
            py,
            pz,
            long_min_extent_m,
            long_aspect_ratio,
            max_transverse_slab_m,
            reply,
        }) {
            Ok(v) => Ok(v),
            Err(e) if e.code == "model-not-open" => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Cuts all requested models in-process into a `SheetStore` (no chunk IPC through JS).
    pub fn generate_drawing(
        &self,
        sheet_request: &[f64],
        models: Vec<DrawingModelInput>,
        colouring: Option<DrawingColouringInput>,
        mut on_progress: impl FnMut(&str, u32),
    ) -> Result<GenerateDrawingOut, KernelErr> {
        let malformed = || KernelErr::internal("malformed drawing request");
        let colouring = colouring.filter(|c| !c.labels.is_empty());
        let colouring_for = |element_groups: &[u32]| -> Result<Option<LayerColouring>, KernelErr> {
            colouring
                .as_ref()
                .map(|c| {
                    LayerColouring::from_wire(c.labels.clone(), &c.colours, element_groups)
                        .ok_or_else(malformed)
                })
                .transpose()
        };
        let parsed_sheet = DrawingRequest::decode(sheet_request).ok_or_else(malformed)?;
        let mut sheet = SheetStore::new(parsed_sheet.with_colouring(colouring_for(&[])?));
        let mut kept: Vec<(u32, String)> = Vec::new();
        let mut lost: Vec<String> = Vec::new();
        let mut model_diagnostics: Vec<(String, String)> = Vec::new();
        let total = models.len().max(1);

        for (done, item) in models.into_iter().enumerate() {
            on_progress(tr(Msg::PhaseCutting), ((done * 90) / total) as u32);
            let Some(req) = DrawingRequest::decode(&item.request) else {
                lost.push(item.model_id);
                continue;
            };
            let Ok(model_colouring) = colouring_for(&item.element_groups) else {
                lost.push(item.model_id);
                continue;
            };
            let req = req.with_colouring(model_colouring);
            let Ok(handle) = self.handle_of(&item.model_id) else {
                lost.push(item.model_id);
                continue;
            };

            let (chunk_tx, chunk_rx) = mpsc::sync_channel::<Vec<u8>>(4);
            let (reply_tx, reply_rx) = mpsc::channel();
            if handle
                .tx
                .send(ModelCmd::DrawChunks {
                    request: req,
                    max_triangles: MAX_TRIANGLES_PER_CHUNK,
                    chunk_tx,
                    reply: reply_tx,
                })
                .is_err()
            {
                lost.push(item.model_id);
                continue;
            }
            for chunk in chunk_rx {
                sheet.add_chunk(item.index, &chunk);
            }
            match reply_rx.recv() {
                Ok(Ok(diag_json)) => {
                    kept.push((item.index, item.model_id.clone()));
                    model_diagnostics.push((item.model_id, diag_json));
                }
                _ => {
                    sheet.drop_model(item.index);
                    lost.push(item.model_id);
                }
            }
        }

        // Re-check that every kept model is still open, matching docs/05 section 5.
        let mut still_kept: Vec<u32> = Vec::new();
        {
            let guard = self.models.lock().unwrap();
            for (index, model_id) in kept {
                if guard.contains_key(&model_id) {
                    still_kept.push(index);
                } else {
                    sheet.drop_model(index);
                    lost.push(model_id);
                }
            }
        }
        if still_kept.is_empty() {
            return Err(KernelErr::new(
                "model-not-open",
                tr(Msg::NoModelForDrawing),
                None,
            ));
        }

        on_progress(tr(Msg::PhaseDrawing), 95);
        let sheet_diagnostics_json = sheet.generate();
        on_progress(tr(Msg::PhaseDrawing), 100);

        let id = format!("native-drawing-{}", self.next_sheet.fetch_add(1, Ordering::Relaxed));
        self.sheets.lock().unwrap().insert(id.clone(), sheet);
        Ok(GenerateDrawingOut {
            drawing_id: id,
            kept_model_indices: still_kept,
            lost_model_ids: lost,
            model_diagnostics,
            sheet_diagnostics_json,
        })
    }

    pub fn export_drawing(
        &self,
        drawing_id: &str,
        svg: bool,
        scale: f64,
        show_hidden: bool,
        show_hatching: bool,
        comment: Option<String>,
    ) -> Result<Vec<u8>, KernelErr> {
        let guard = self.sheets.lock().unwrap();
        let sheet = guard
            .get(drawing_id)
            .ok_or_else(|| KernelErr::new("drawing-not-found", tr(Msg::DrawingGone), None))?;
        sheet
            .export(&ExportOptions { svg, scale, show_hidden, show_hatching, comment })
            .ok_or_else(|| KernelErr::new("drawing-not-found", tr(Msg::DrawingNotReady), None))
    }

    pub fn discard_drawing(&self, drawing_id: &str) {
        self.sheets.lock().unwrap().remove(drawing_id);
    }

    pub fn create_drawing_grid(&self) -> String {
        let id = format!("native-grid-{}", self.next_grid.fetch_add(1, Ordering::Relaxed));
        self.grids
            .lock()
            .unwrap()
            .insert(id.clone(), SectionGridStore::new());
        id
    }

    pub fn add_drawing_to_grid(
        &self,
        grid_id: &str,
        drawing_id: &str,
        pk_m: f64,
        pk_label: String,
        title: String,
    ) -> Result<(), KernelErr> {
        let cell = {
            let sheets = self.sheets.lock().unwrap();
            let sheet = sheets
                .get(drawing_id)
                .ok_or_else(|| KernelErr::new("drawing-not-found", tr(Msg::DrawingGone), None))?;
            sheet
                .grid_cell()
                .ok_or_else(|| KernelErr::new("drawing-not-found", tr(Msg::DrawingNotReady), None))?
        };
        let mut grids = self.grids.lock().unwrap();
        let grid = grids
            .get_mut(grid_id)
            .ok_or_else(|| KernelErr::internal(tr(Msg::MasterDxfGone)))?;
        if !grid.add_cell(&cell, pk_m, pk_label, title) {
            return Err(KernelErr::internal(tr(Msg::MasterDxfAddFailed)));
        }
        Ok(())
    }

    pub fn begin_drawing_grid(
        &self,
        grid_id: &str,
        columns: u32,
        margin_m: f64,
        include_hidden: bool,
        include_hatch: bool,
    ) -> Result<(), KernelErr> {
        let mut grids = self.grids.lock().unwrap();
        let grid = grids
            .get_mut(grid_id)
            .ok_or_else(|| KernelErr::internal(tr(Msg::MasterDxfGone)))?;
        let cols = (columns > 0).then_some(columns as usize);
        grid.begin(cols, margin_m, include_hidden, include_hatch);
        Ok(())
    }

    pub fn next_drawing_grid_chunk(
        &self,
        grid_id: &str,
        target_bytes: usize,
    ) -> Result<Option<Vec<u8>>, KernelErr> {
        let mut grids = self.grids.lock().unwrap();
        let grid = grids
            .get_mut(grid_id)
            .ok_or_else(|| KernelErr::internal(tr(Msg::MasterDxfGone)))?;
        Ok(grid.next_chunk(target_bytes))
    }

    pub fn discard_drawing_grid(&self, grid_id: &str) {
        self.grids.lock().unwrap().remove(grid_id);
    }

    /// Swept rigid-body and capsule collisions, in-process. Same rules and hit order as
    /// `WasmKernelAdapter.detectSweptCollisions`.
    pub fn detect_swept_collisions(
        &self,
        args: SweptCollisionArgs,
        mut on_progress: impl FnMut(&str, u32),
    ) -> Result<Value, KernelErr> {
        let started = Instant::now();
        let max_hits = match args.max_hits_per_query {
            Some(n) if n > 0.0 => (n as usize).max(1),
            _ => usize::MAX,
        };
        let sanitize = |c: f64| if c.is_finite() && c > 0.0 { c } else { 0.0 };
        let open_handles: HashMap<String, ModelHandle> = self.models.lock().unwrap().clone();

        // Phase 1: compact f64 AABBs, to fetch only the meshes a path or a capsule can reach.
        let mut wanted: BTreeMap<&str, BTreeSet<u32>> = BTreeMap::new();
        let refs = args
            .swept_queries
            .iter()
            .flat_map(|q| std::iter::once(&q.moving_element).chain(&q.obstacles))
            .chain(args.capsule_queries.iter().flat_map(|q| &q.obstacles));
        for r in refs {
            if open_handles.contains_key(&r.model_id) {
                wanted.entry(&r.model_id).or_default().insert(r.express_id);
            }
        }
        if !wanted.is_empty() {
            on_progress(tr(Msg::PhaseBoxes), 5);
        }
        let mut model_index: HashMap<&str, u32> = HashMap::new();
        let mut boxes: HashMap<ElementRefInput, [f64; 6]> = HashMap::new();
        for (idx, (&model_id, ids)) in wanted.iter().enumerate() {
            model_index.insert(model_id, idx as u32);
            let express_ids: Vec<u32> = ids.iter().copied().collect();
            let flat = match open_handles[model_id]
                .call(|reply| ModelCmd::ElementBounds { express_ids, reply })
            {
                Ok(f) => f,
                Err(e) if e.code == "model-not-open" => continue,
                Err(e) => return Err(e),
            };
            for &[id, ax, ay, az, bx, by, bz] in flat.as_chunks::<7>().0 {
                let key = ElementRefInput { model_id: model_id.to_owned(), express_id: id as u32 };
                boxes.insert(key, [ax, ay, az, bx, by, bz]);
            }
        }

        let swept: Vec<Vec<ElementRefInput>> = args
            .swept_queries
            .iter()
            .map(|q| {
                let reach =
                    boxes.get(&q.moving_element).and_then(|b| swept_bounds(*b, &q.poses_flat));
                let clearance = sanitize(q.clearance_m);
                reachable_obstacles(&boxes, reach, &q.obstacles, clearance, Some(&q.moving_element))
            })
            .collect();
        let capsules: Vec<Vec<ElementRefInput>> = args
            .capsule_queries
            .iter()
            .map(|q| {
                let reach = capsule_bounds(&q.capsules_flat);
                reachable_obstacles(&boxes, reach, &q.obstacles, sanitize(q.clearance_m), None)
            })
            .collect();
        let total_pairs: usize = swept.iter().chain(&capsules).map(Vec::len).sum();

        // Phase 2: narrow phase over a bounded LRU mesh cache.
        let mut session = ClashSessionStore::new(NATIVE_CLASH_CACHE_BYTES);
        let mut empty_meshes: HashSet<ElementRefInput> = HashSet::new();
        let fetch_mesh = |r: &ElementRefInput| -> Result<Option<RawElementMesh>, KernelErr> {
            match open_handles[&r.model_id]
                .call(|reply| ModelCmd::RawElementMesh { express_id: r.express_id, reply })
            {
                Ok(m) => Ok(m.filter(|m| !m.indices.is_empty())),
                Err(e) if e.code == "model-not-open" => Ok(None),
                Err(e) => Err(e),
            }
        };
        let mut ensure_cached =
            |session: &mut ClashSessionStore, r: &ElementRefInput| -> Result<bool, KernelErr> {
                let model = model_index[r.model_id.as_str()];
                if session.has_cached(model, r.express_id) {
                    return Ok(true);
                }
                if empty_meshes.contains(r) {
                    return Ok(false);
                }
                let ok = fetch_mesh(r)?.is_some_and(|m| {
                    session.cache_mesh(model, r.express_id, &m.positions, &m.indices)
                });
                if !ok {
                    empty_meshes.insert(r.clone());
                }
                Ok(ok)
            };

        let mut done_pairs = 0usize;
        let mut last_pct = 5u32;
        let mut advance = |pairs: usize| {
            done_pairs += pairs;
            let pct = 5 + ((done_pairs * 94) / total_pairs.max(1)) as u32;
            if pct > last_pct {
                last_pct = pct;
                on_progress(tr(Msg::PhaseClashes), pct);
            }
        };

        let mut swept_hits: Vec<Value> = Vec::new();
        for (query, obstacles) in args.swept_queries.iter().zip(&swept) {
            if obstacles.is_empty() {
                continue;
            }
            let moving = &query.moving_element;
            let active = fetch_mesh(moving)?.is_some_and(|m| {
                let model = model_index[moving.model_id.as_str()];
                session.set_active_mesh(model, moving.express_id, &m.positions, &m.indices)
            });
            if !active {
                advance(obstacles.len());
                continue;
            }
            let mut hits: Vec<SweptHit> = Vec::new();
            for obstacle in obstacles {
                if ensure_cached(&mut session, obstacle)? {
                    let hit = session.test_active_swept_against_cached(
                        model_index[obstacle.model_id.as_str()],
                        obstacle.express_id,
                        &query.poses_flat,
                        query.clearance_m,
                    );
                    if let Some(&[kind, t, penetration_m, gap_m, x, y, z]) = hit.as_deref() {
                        hits.push(SweptHit {
                            obstacle: obstacle.clone(),
                            hard: kind == 1.0,
                            t_or_segment: t,
                            penetration_m,
                            gap_m,
                            point: [x, y, z],
                        });
                    }
                }
                advance(1);
            }
            hits.sort_by(|x, y| {
                x.t_or_segment
                    .total_cmp(&y.t_or_segment)
                    .then_with(|| x.by_severity(y))
                    .then_with(|| x.obstacle.cmp(&y.obstacle))
            });
            swept_hits.extend(hits.into_iter().take(max_hits).map(|h| h.into_json(&query.query_id)));
        }

        let mut capsule_hits: Vec<Value> = Vec::new();
        for (query, obstacles) in args.capsule_queries.iter().zip(&capsules) {
            let mut hits: Vec<SweptHit> = Vec::new();
            for obstacle in obstacles {
                if ensure_cached(&mut session, obstacle)? {
                    let hit = session.test_capsules_against_cached(
                        model_index[obstacle.model_id.as_str()],
                        obstacle.express_id,
                        &query.capsules_flat,
                        query.clearance_m,
                    );
                    if let Some(&[segment, kind, penetration_m, gap_m, x, y, z]) = hit.as_deref() {
                        hits.push(SweptHit {
                            obstacle: obstacle.clone(),
                            hard: kind == 1.0,
                            t_or_segment: segment,
                            penetration_m,
                            gap_m,
                            point: [x, y, z],
                        });
                    }
                }
                advance(1);
            }
            hits.sort_by(|x, y| {
                x.by_severity(y)
                    .then_with(|| x.t_or_segment.total_cmp(&y.t_or_segment))
                    .then_with(|| x.obstacle.cmp(&y.obstacle))
            });
            capsule_hits
                .extend(hits.into_iter().take(max_hits).map(|h| h.into_json(&query.query_id)));
        }

        if !wanted.is_empty() {
            on_progress(tr(Msg::PhaseClashes), 100);
        }
        Ok(json!({
            "sweptHits": swept_hits,
            "capsuleHits": capsule_hits,
            "elapsedMs": started.elapsed().as_millis() as u64,
        }))
    }

    /// Runs broad-phase BVH + narrow-phase clash detection completely in-process in Rust.
    pub fn detect_clashes(
        &self,
        set_a: Vec<ClashSpecInput>,
        set_b: Vec<ClashSpecInput>,
        clearance_m: f64,
        max_results: usize,
        mut on_progress: impl FnMut(&str, u32),
    ) -> Result<Value, KernelErr> {
        let started = Instant::now();
        let clearance = if clearance_m.is_finite() && clearance_m > 0.0 { clearance_m } else { 0.0 };
        let max_results = if max_results > 0 { max_results } else { 5000 };
        let mut diagnostics: Vec<Value> = Vec::new();
        let mut missing_diag: HashSet<String> = HashSet::new();

        let mut model_index_by_id: HashMap<String, u32> = HashMap::new();
        let mut model_ids: Vec<String> = Vec::new();
        let mut wanted_by_model: HashMap<String, HashSet<u32>> = HashMap::new();
        let open_handles: HashMap<String, ModelHandle> = self.models.lock().unwrap().clone();

        let mut register = |spec: &ClashSpecInput| {
            if spec.express_ids.is_empty() {
                return;
            }
            if !open_handles.contains_key(&spec.model_id) {
                if missing_diag.insert(spec.model_id.clone()) {
                    diagnostics.push(json!({
                        "severity": "warning",
                        "code": "clash-model-not-open",
                        "message": tr(Msg::ClashModelSkipped),
                        "modelId": spec.model_id,
                    }));
                }
                return;
            }
            if !model_index_by_id.contains_key(&spec.model_id) {
                let idx = model_ids.len() as u32;
                model_index_by_id.insert(spec.model_id.clone(), idx);
                model_ids.push(spec.model_id.clone());
            }
            wanted_by_model
                .entry(spec.model_id.clone())
                .or_default()
                .extend(spec.express_ids.iter().copied());
        };

        for s in &set_a {
            register(s);
        }
        for s in &set_b {
            register(s);
        }

        if model_ids.is_empty() {
            return Ok(json!({
                "clashes": [],
                "broadPhasePairs": 0,
                "testedPairs": 0,
                "truncated": false,
                "elapsedMs": 0,
                "diagnostics": diagnostics,
            }));
        }

        // Phase 1: compact f64 AABBs per open model.
        on_progress(tr(Msg::PhaseBoxes), 5);
        let mut bounds_by_model: HashMap<String, HashMap<u32, [f64; 6]>> = HashMap::new();
        let total_models = model_ids.len();
        for (idx, model_id) in model_ids.iter().enumerate() {
            let Some(handle) = open_handles.get(model_id) else { continue };
            let mut ids: Vec<u32> = wanted_by_model
                .get(model_id)
                .map(|s| s.iter().copied().collect())
                .unwrap_or_default();
            ids.sort_unstable();
            let flat = match handle.call(|reply| ModelCmd::ElementBounds { express_ids: ids, reply }) {
                Ok(f) => f,
                Err(e) if e.code == "model-not-open" => continue,
                Err(e) => return Err(e),
            };
            let mut map = HashMap::with_capacity(flat.len() / 7);
            for chunk in flat.as_chunks::<7>().0 {
                map.insert(
                    chunk[0] as u32,
                    [chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6]],
                );
            }
            bounds_by_model.insert(model_id.clone(), map);
            on_progress(
                "Calculando cajas envolventes",
                5 + (((idx + 1) * 20) / total_models) as u32,
            );
        }

        #[derive(Clone)]
        struct BroadRef {
            model_id: String,
            model_idx: u32,
            express_id: u32,
        }

        let pack_side = |specs: &[ClashSpecInput]| -> (Vec<BroadRef>, Vec<f64>) {
            let mut items = Vec::new();
            let mut flat = Vec::new();
            let mut seen: HashSet<(u32, u32)> = HashSet::new();
            for spec in specs {
                let Some(&model_idx) = model_index_by_id.get(&spec.model_id) else { continue };
                let Some(boxes) = bounds_by_model.get(&spec.model_id) else { continue };
                for &express_id in &spec.express_ids {
                    let Some(&b) = boxes.get(&express_id) else { continue };
                    if !seen.insert((model_idx, express_id)) {
                        continue;
                    }
                    items.push(BroadRef {
                        model_id: spec.model_id.clone(),
                        model_idx,
                        express_id,
                    });
                    flat.extend_from_slice(&[
                        f64::from(model_idx),
                        f64::from(express_id),
                        b[0],
                        b[1],
                        b[2],
                        b[3],
                        b[4],
                        b[5],
                    ]);
                }
            }
            (items, flat)
        };

        let (items_a, flat_a) = pack_side(&set_a);
        let (items_b, flat_b) = pack_side(&set_b);
        if items_a.is_empty() || items_b.is_empty() {
            return Ok(json!({
                "clashes": [],
                "broadPhasePairs": 0,
                "testedPairs": 0,
                "truncated": false,
                "elapsedMs": started.elapsed().as_millis() as u64,
                "diagnostics": diagnostics,
            }));
        }

        on_progress(tr(Msg::PhaseBroad), 30);
        let raw_pairs = ClashSessionStore::broad_phase(&flat_a, &flat_b, clearance);
        let broad_phase_pairs = raw_pairs.len() / 2;
        if broad_phase_pairs == 0 {
            return Ok(json!({
                "clashes": [],
                "broadPhasePairs": 0,
                "testedPairs": 0,
                "truncated": false,
                "elapsedMs": started.elapsed().as_millis() as u64,
                "diagnostics": diagnostics,
            }));
        }

        let mut unique_a: HashSet<u32> = HashSet::new();
        let mut unique_b: HashSet<u32> = HashSet::new();
        for pair in raw_pairs.as_chunks::<2>().0 {
            unique_a.insert(pair[0]);
            unique_b.insert(pair[1]);
        }
        let outer_is_a = unique_a.len() > unique_b.len();

        struct GroupedPair {
            a_idx: usize,
            b_idx: usize,
            cached_is_b: bool,
        }
        let mut group_order: Vec<(u32, u32)> = Vec::new();
        let mut groups: HashMap<(u32, u32), (BroadRef, Vec<GroupedPair>)> = HashMap::new();
        for pair in raw_pairs.as_chunks::<2>().0 {
            let a_idx = pair[0] as usize;
            let b_idx = pair[1] as usize;
            let outer = if outer_is_a { &items_a[a_idx] } else { &items_b[b_idx] };
            let key = (outer.model_idx, outer.express_id);
            let entry = groups.entry(key).or_insert_with(|| {
                group_order.push(key);
                (outer.clone(), Vec::new())
            });
            entry.1.push(GroupedPair { a_idx, b_idx, cached_is_b: outer_is_a });
        }

        let mut session = ClashSessionStore::new(NATIVE_CLASH_CACHE_BYTES);
        let mut empty_meshes: HashSet<(u32, u32)> = HashSet::new();

        struct ClashHit {
            a_model: String,
            a_id: u32,
            b_model: String,
            b_id: u32,
            hard: bool,
            penetration_m: f64,
            gap_m: f64,
            volume_m3: Option<f64>,
            point: [f64; 3],
            min: [f64; 3],
            max: [f64; 3],
        }
        let mut clashes: Vec<ClashHit> = Vec::new();
        let mut tested_pairs = 0usize;
        let mut done_pairs = 0usize;
        let mut truncated = false;
        let mut last_pct = 30u32;

        let fetch_mesh = |r: &BroadRef| -> Result<Option<RawElementMesh>, KernelErr> {
            let Some(h) = open_handles.get(&r.model_id) else {
                return Ok(None);
            };
            match h.call(|reply| ModelCmd::RawElementMesh { express_id: r.express_id, reply }) {
                Ok(m) => Ok(m),
                Err(e) if e.code == "model-not-open" => Ok(None),
                Err(e) => Err(e),
            }
        };

        for key in group_order {
            if truncated {
                break;
            }
            let (outer, pairs) = groups.remove(&key).expect("group");
            if empty_meshes.contains(&key) {
                done_pairs += pairs.len();
                continue;
            }
            let Some(outer_mesh) = fetch_mesh(&outer)? else {
                empty_meshes.insert(key);
                done_pairs += pairs.len();
                continue;
            };
            if outer_mesh.indices.is_empty()
                || !session.set_active_mesh(
                    outer.model_idx,
                    outer.express_id,
                    &outer_mesh.positions,
                    &outer_mesh.indices,
                )
            {
                empty_meshes.insert(key);
                done_pairs += pairs.len();
                continue;
            }

            for pair in pairs {
                if clashes.len() >= max_results {
                    truncated = true;
                    break;
                }
                let ref_a = &items_a[pair.a_idx];
                let ref_b = &items_b[pair.b_idx];
                let cached = if pair.cached_is_b { ref_b } else { ref_a };
                let ckey = (cached.model_idx, cached.express_id);
                if empty_meshes.contains(&ckey) {
                    done_pairs += 1;
                    continue;
                }
                if !session.has_cached(cached.model_idx, cached.express_id) {
                    let Some(raw) = fetch_mesh(cached)? else {
                        empty_meshes.insert(ckey);
                        done_pairs += 1;
                        continue;
                    };
                    if raw.indices.is_empty()
                        || !session.cache_mesh(
                            cached.model_idx,
                            cached.express_id,
                            &raw.positions,
                            &raw.indices,
                        )
                    {
                        empty_meshes.insert(ckey);
                        done_pairs += 1;
                        continue;
                    }
                }
                let hit = session.test_active_against_cached(
                    cached.model_idx,
                    cached.express_id,
                    clearance,
                );
                tested_pairs += 1;
                done_pairs += 1;
                if let Some(d) = hit {
                    if d.len() >= 13 {
                        clashes.push(ClashHit {
                            a_model: ref_a.model_id.clone(),
                            a_id: ref_a.express_id,
                            b_model: ref_b.model_id.clone(),
                            b_id: ref_b.express_id,
                            hard: d[0] == 1.0,
                            penetration_m: d[1],
                            gap_m: d[2],
                            volume_m3: d[3].is_finite().then_some(d[3]),
                            point: [d[4], d[5], d[6]],
                            min: [d[7], d[8], d[9]],
                            max: [d[10], d[11], d[12]],
                        });
                    }
                }
            }

            let pct = 30 + ((done_pairs * 69) / broad_phase_pairs) as u32;
            if pct > last_pct {
                last_pct = pct;
                on_progress(tr(Msg::PhaseClashes), pct);
            }
        }

        clashes.sort_by(|x, y| {
            y.hard
                .cmp(&x.hard)
                .then_with(|| {
                    if x.hard {
                        y.penetration_m.total_cmp(&x.penetration_m)
                    } else {
                        x.gap_m.total_cmp(&y.gap_m)
                    }
                })
                .then_with(|| x.a_model.cmp(&y.a_model))
                .then_with(|| x.a_id.cmp(&y.a_id))
                .then_with(|| x.b_model.cmp(&y.b_model))
                .then_with(|| x.b_id.cmp(&y.b_id))
        });

        on_progress(tr(Msg::PhaseClashes), 100);
        let clash_values: Vec<Value> = clashes
            .into_iter()
            .map(|c| {
                let mut obj = json!({
                    "elementA": { "modelId": c.a_model, "expressId": c.a_id },
                    "elementB": { "modelId": c.b_model, "expressId": c.b_id },
                    "kind": if c.hard { "hard" } else { "soft" },
                    "penetrationM": c.penetration_m,
                    "gapM": c.gap_m,
                    "point": c.point,
                    "bounds": {
                        "min": { "x": c.min[0], "y": c.min[1], "z": c.min[2] },
                        "max": { "x": c.max[0], "y": c.max[1], "z": c.max[2] },
                    }
                });
                if let Some(v) = c.volume_m3 {
                    obj["volumeM3"] = json!(v);
                }
                obj
            })
            .collect();

        Ok(json!({
            "clashes": clash_values,
            "broadPhasePairs": broad_phase_pairs,
            "testedPairs": tested_pairs,
            "truncated": truncated,
            "elapsedMs": started.elapsed().as_millis() as u64,
            "diagnostics": diagnostics,
        }))
    }

    pub fn clash_batch_new(
        &self,
        export_time_ms: f64,
        include_svg: bool,
        placements: &HashMap<String, [f64; 16]>,
    ) -> String {
        let mut store = ClashBatchStore::new();
        for (model_id, placement) in placements {
            store.set_placement(model_id.clone(), placement);
        }
        store.set_export_time_ms(export_time_ms);
        store.set_include_svg(include_svg);
        let id = format!(
            "native-clash-batch-{}",
            self.next_clash_batch.fetch_add(1, Ordering::Relaxed)
        );
        self.clash_batches.lock().unwrap().insert(id.clone(), store);
        id
    }

    pub fn clash_batch_slice_section(
        &self,
        args: ClashSliceSectionArgs,
    ) -> Result<ClashSectionResult, KernelErr> {
        let mut chunks: Vec<(u32, Vec<u8>)> = Vec::new();
        for m in &args.models {
            let Ok(handle) = self.handle_of(&m.model_id) else {
                continue;
            };
            let xf = m
                .transform
                .as_ref()
                .and_then(|v| <[f64; 16]>::try_from(v.as_slice()).ok());
            match handle.call(|reply| ModelCmd::CullAndSlabChunk {
                tx: m.tx,
                ty: m.ty,
                s_min: m.s_min,
                s_max: m.s_max,
                eps: m.eps,
                transform: xf,
                reply,
            }) {
                Ok(chunk) if !chunk.is_empty() => chunks.push((m.model_index, chunk)),
                Ok(_) => {}
                Err(e) if e.code == "model-not-open" => {}
                Err(e) => return Err(e),
            }
        }

        let mut guard = self.clash_batches.lock().unwrap();
        let store = guard
            .get_mut(&args.batch_id)
            .ok_or_else(|| KernelErr::internal(tr(Msg::ClashSheetGone)))?;
        store.clear_current_section();
        for (model_idx, chunk) in chunks {
            store.add_section_chunk(model_idx, &chunk);
        }

        let a_refs: Vec<(u32, u32, String)> = args
            .clash_a_ids
            .into_iter()
            .enumerate()
            .map(|(i, id)| {
                (
                    args.clash_a_model_indices.get(i).copied().unwrap_or(0),
                    id,
                    args.clash_a_guids.get(i).cloned().unwrap_or_default(),
                )
            })
            .collect();
        let b_refs: Vec<(u32, u32)> = args
            .clash_b_ids
            .into_iter()
            .enumerate()
            .map(|(i, id)| (args.clash_b_model_indices.get(i).copied().unwrap_or(0), id))
            .collect();
        let align_pt = (args.alignment_point[0].is_finite()
            && args.alignment_point[1].is_finite()
            && args.alignment_point[2].is_finite())
        .then_some(args.alignment_point);

        Ok(store.finish_section(
            args.origin,
            args.normal,
            args.depth_m,
            a_refs,
            args.clash_a_owners,
            b_refs,
            args.clash_points,
            align_pt,
            args.model_id,
            args.pk_m,
            args.pk_label,
            args.s_min,
            args.s_max,
            args.annotations,
        ))
    }

    pub fn clash_batch_merge_begin(
        &self,
        batch_id: &str,
        columns: u32,
        margin_m: f64,
    ) -> Result<(), KernelErr> {
        let mut guard = self.clash_batches.lock().unwrap();
        let store = guard
            .get_mut(batch_id)
            .ok_or_else(|| KernelErr::internal(tr(Msg::ClashSheetGone)))?;
        let cols = (columns > 0).then_some(columns as usize);
        store.begin_master_dxf(cols, margin_m);
        Ok(())
    }

    pub fn clash_batch_merge_next(
        &self,
        batch_id: &str,
        target_bytes: usize,
    ) -> Result<Option<Vec<u8>>, KernelErr> {
        let mut guard = self.clash_batches.lock().unwrap();
        let store = guard
            .get_mut(batch_id)
            .ok_or_else(|| KernelErr::internal(tr(Msg::ClashSheetGone)))?;
        Ok(store.next_master_dxf_chunk(target_bytes))
    }

    pub fn clash_batch_discard(&self, batch_id: &str) {
        self.clash_batches.lock().unwrap().remove(batch_id);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn apply_clash_dxf(
        &self,
        model_id: &str,
        dxf_bytes: Vec<u8>,
        self_model_id: String,
        open_model_ids: Vec<String>,
        exclude: Vec<u32>,
        conflict: String,
        now_ms: f64,
    ) -> Result<(Vec<u8>, String), KernelErr> {
        self.handle_of(model_id)?.call(|reply| ModelCmd::ApplyClashDxf {
            dxf_bytes,
            self_model_id,
            open_model_ids,
            exclude,
            conflict,
            now_ms,
            reply,
        })
    }

    pub fn cache_usage(&self) -> (usize, u64) {
        self.disk_cache.as_ref().map_or((0, 0), DiskCache::usage)
    }

    pub fn clear_cache(&self) {
        if let Some(c) = &self.disk_cache {
            c.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_path(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("public")
            .join("samples")
            .join(name)
    }

    #[test]
    fn drawing_model_input_reads_null_as_nan() {
        // Unlimited depth (Auto / No limit) arrives as `null` in each model's request.
        let models: Vec<DrawingModelInput> = serde_json::from_value(json!([
            { "index": 0, "modelId": "m1", "request": [4, 0.0, 120.5, 0, 1, null, 1, 1, 1, 0, 0] }
        ]))
        .expect("a null in the request must not reject the model list");
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].request.len(), 11);
        assert!(models[0].request[5].is_nan());
        assert_eq!(models[0].request[2], 120.5);

        // A non-number is still rejected.
        let bad: Result<Vec<DrawingModelInput>, _> = serde_json::from_value(json!([
            { "index": 0, "modelId": "m1", "request": ["x"] }
        ]));
        assert!(bad.is_err());
    }

    #[test]
    fn opens_from_path_streams_batches_queries_and_caches_on_disk() {
        let dir = std::env::temp_dir().join(format!("gubim-rt-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let rt = KernelRuntime::new(Some(dir.clone()));
        let ifc = sample_path("SimpleWall.ifc");

        // 1st open -> .seen marker
        let summary_json = rt.open_from_path("m1", ifc.clone()).expect("open 1");
        let summary: Value = serde_json::from_str(&summary_json).unwrap();
        assert_eq!(summary["schema"], "IFC2X3");
        assert!(summary["elementCount"].as_u64().unwrap() >= 1);

        rt.start_stream("m1").unwrap();
        let mut batches = 0usize;
        loop {
            match rt.next_batch("m1", MAX_TRIANGLES_PER_BATCH).unwrap() {
                StreamStepOut::Batch { wire_bytes, .. } => {
                    assert!(wire_bytes.len() >= 120);
                    batches += 1;
                }
                StreamStepOut::Complete { json } => {
                    let v: Value = serde_json::from_str(&json).unwrap();
                    assert!(v["meshCount"].as_u64().unwrap() >= 1);
                    break;
                }
            }
        }
        assert!(batches >= 1);
        let tree_json = rt.spatial_tree("m1").unwrap().expect("spatial tree");
        assert!(tree_json.contains("IfcWall"));

        let walls = rt.find_elements("m1", "class".into(), "wall".into(), None).unwrap();
        assert!(!walls.is_empty());
        let wall_id = walls[0];
        let details = rt.element_details("m1", wall_id).unwrap().expect("details");
        assert!(details.contains("IfcWall"));
        let mesh_bytes = rt.element_mesh("m1", wall_id).unwrap().expect("mesh");
        assert!(mesh_bytes.len() > 16);

        rt.close_model("m1");
        assert!(rt.element_details("m1", wall_id).unwrap().is_none());

        // 2nd open -> writes disk cache
        rt.open_from_path("m2", ifc.clone()).expect("open 2");
        rt.start_stream("m2").unwrap();
        while matches!(
            rt.next_batch("m2", MAX_TRIANGLES_PER_BATCH).unwrap(),
            StreamStepOut::Batch { .. }
        ) {}
        let _ = rt.spatial_tree("m2").unwrap();
        rt.close_model("m2");
        assert_eq!(rt.cache_usage().0, 1);

        // 3rd open -> replays from disk cache, lazy-loads on details query
        let s3 = rt.open_from_path("m3", ifc).expect("open 3 (cached)");
        assert_eq!(s3, summary_json);
        rt.start_stream("m3").unwrap();
        let mut cached_batches = 0usize;
        while let StreamStepOut::Batch { .. } =
            rt.next_batch("m3", MAX_TRIANGLES_PER_BATCH).unwrap()
        {
            cached_batches += 1;
        }
        assert_eq!(cached_batches, batches);
        assert_eq!(rt.spatial_tree("m3").unwrap().as_deref(), Some(tree_json.as_str()));
        assert!(rt.element_details("m3", wall_id).unwrap().is_some());
        rt.close_model("m3");

        rt.clear_cache();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn placed_and_unplaced_streams_never_share_a_cache() {
        let dir = std::env::temp_dir().join(format!("gubim-rt-place-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let rt = KernelRuntime::new(Some(dir.clone()));
        let min_x = |id: &str, dx: Option<f64>| {
            rt.open_from_path(id, sample_path("SimpleWall.ifc")).unwrap();
            if let Some(dx) = dx {
                let mut placement = glam::DMat4::IDENTITY.to_cols_array();
                placement[12] = dx;
                rt.place_model(id, placement).unwrap();
            }
            rt.start_stream(id).unwrap();
            let bounds = loop {
                if let StreamStepOut::Complete { json } =
                    rt.next_batch(id, MAX_TRIANGLES_PER_BATCH).unwrap()
                {
                    let v: Value = serde_json::from_str(&json).unwrap();
                    break v["bounds"]["min"]["x"].as_f64().unwrap();
                }
            };
            rt.spatial_tree(id).unwrap();
            // After a replay this opens the file, which must be placed too.
            let wall = rt.find_elements(id, "class".into(), "wall".into(), None).unwrap()[0];
            let boxed = rt.handle_of(id).unwrap();
            let own = boxed
                .call(|reply| ModelCmd::ElementBounds { express_ids: vec![wall], reply })
                .unwrap();
            rt.close_model(id);
            // The first value is the element's id.
            (bounds, own[1])
        };
        let plain = min_x("a0", None);
        for round in 0..3 {
            let placed = min_x(&format!("p{round}"), Some(100.0));
            assert!((placed.0 - plain.0 - 100.0).abs() < 1e-3, "{placed:?} {plain:?}");
            assert!((placed.1 - plain.1 - 100.0).abs() < 1e-3, "{placed:?} {plain:?}");
            assert_eq!(min_x(&format!("u{round}"), None), plain);
        }
        assert_eq!(rt.cache_usage().0, 2, "one placed, one unplaced");
        rt.open_from_path("bad", sample_path("SimpleWall.ifc")).unwrap();
        assert!(rt.place_model("bad", [0.0; 16]).is_err() || rt.start_stream("bad").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn generates_drawing_exports_svg_dxf_and_combined_grid_in_process() {
        let rt = KernelRuntime::new(None);
        rt.open_from_path("m1", sample_path("SimpleWall.ifc")).unwrap();

        // Axial plan at Z = 1.0 m, look = -1, depth = NaN (unlimited), projection=1, hatch=1, hidden=1
        let req = vec![0.0, 1.0, -1.0, f64::NAN, 1.0, 1.0, 1.0];
        let out = rt
            .generate_drawing(
                &req,
                vec![DrawingModelInput {
                    index: 0,
                    model_id: "m1".into(),
                    request: req.clone(),
                    element_groups: Vec::new(),
                }],
                None,
                |_, _| {},
            )
            .expect("generate drawing");
        assert_eq!(out.kept_model_indices, vec![0]);
        assert!(out.lost_model_ids.is_empty());

        let svg = rt
            .export_drawing(&out.drawing_id, true, 1.0, true, true, None)
            .expect("svg");
        assert!(std::str::from_utf8(&svg).unwrap().contains("<svg"));
        let dxf = rt
            .export_drawing(&out.drawing_id, false, 1.0, true, true, None)
            .expect("dxf");
        assert!(std::str::from_utf8(&dxf).unwrap().contains("AC1009"));

        let grid_id = rt.create_drawing_grid();
        rt.add_drawing_to_grid(&grid_id, &out.drawing_id, 10.0, "0+010".into(), "PK 0+010".into())
            .expect("add to grid");
        rt.discard_drawing(&out.drawing_id);
        rt.begin_drawing_grid(&grid_id, 0, 1.0, true, true).unwrap();
        let mut combined = Vec::new();
        while let Some(chunk) = rt.next_drawing_grid_chunk(&grid_id, 1024 * 1024).unwrap() {
            combined.extend_from_slice(&chunk);
        }
        assert!(std::str::from_utf8(&combined).unwrap().contains("AC1009"));
        rt.discard_drawing_grid(&grid_id);
        rt.close_model("m1");
    }

    #[test]
    fn generates_plane_cut_with_unlimited_depth_sent_as_json() {
        let rt = KernelRuntime::new(None);
        rt.open_from_path("m1", sample_path("SimpleWall.ifc")).unwrap();

        // An alignment cross-section is a plane cut; unlimited depth arrives as JSON `null`,
        // exactly as the front end sends it over the bridge.
        let args: Value = serde_json::from_str(
            r#"{
                "sheetRequest": [3, 0, 0, 1, 1, 0, 0, null, 1, 1, 1],
                "models": [
                    { "index": 0, "modelId": "m1", "request": [3, 0, 0, 1, 1, 0, 0, null, 1, 1, 1] }
                ]
            }"#,
        )
        .unwrap();
        let sheet_req: Vec<f64> = args["sheetRequest"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap_or(f64::NAN))
            .collect();
        let models: Vec<DrawingModelInput> =
            serde_json::from_value(args["models"].clone()).expect("model list with null depth");
        assert!(models[0].request[7].is_nan());

        let out = rt
            .generate_drawing(&sheet_req, models, None, |_, _| {})
            .expect("generate plane drawing with unlimited depth");
        assert!(out.lost_model_ids.is_empty());
        rt.discard_drawing(&out.drawing_id);
        rt.close_model("m1");
    }

    #[test]
    fn colours_a_drawing_by_property_through_the_bridge_json() {
        let rt = KernelRuntime::new(None);
        rt.open_from_path("m1", sample_path("SimpleWall.ifc")).unwrap();

        // The front end's shape: groups once, and each model's element -> group pairs.
        let args: Value = serde_json::from_str(
            r#"{
                "colouring": { "labels": ["IfcWallStandardCase"], "colours": [16347926] },
                "models": [
                    { "index": 0, "modelId": "m1", "request": [0, 1, -1, null, 1, 1, 1],
                      "elementGroups": [219, 0] }
                ]
            }"#,
        )
        .unwrap();
        let colouring: DrawingColouringInput =
            serde_json::from_value(args["colouring"].clone()).unwrap();
        let models: Vec<DrawingModelInput> = serde_json::from_value(args["models"].clone()).unwrap();
        let req = vec![0.0, 1.0, -1.0, f64::NAN, 1.0, 1.0, 1.0];
        let out = rt
            .generate_drawing(&req, models, Some(colouring), |_, _| {})
            .expect("coloured drawing");

        let svg = rt.export_drawing(&out.drawing_id, true, 1.0, true, true, None).unwrap();
        let svg = String::from_utf8(svg).unwrap();
        assert!(svg.contains("stroke=\"#f97316\""), "{svg}");

        let dxf = rt.export_drawing(&out.drawing_id, false, 1.0, true, true, None).unwrap();
        let dxf = String::from_utf8_lossy(&dxf).into_owned();
        // #f97316 is nearest to index 30, (255, 127, 0).
        assert!(dxf.contains("2\r\nIfcWallStandardCase\r\n70\r\n0\r\n62\r\n30\r\n"), "{dxf}");
        rt.discard_drawing(&out.drawing_id);

        // A group index past the labels is refused, never half-applied.
        let bad = vec![DrawingModelInput {
            index: 0,
            model_id: "m1".into(),
            request: req.clone(),
            element_groups: vec![219, 3],
        }];
        let colouring = DrawingColouringInput { labels: vec!["A".into()], colours: vec![0] };
        let out = rt.generate_drawing(&req, bad, Some(colouring), |_, _| {});
        assert!(out.is_err());
        rt.close_model("m1");
    }

    #[test]
    fn detects_clashes_in_process_across_two_open_models() {
        let rt = KernelRuntime::new(None);
        let ifc = sample_path("SimpleWall.ifc");
        rt.open_from_path("a", ifc.clone()).unwrap();
        rt.open_from_path("b", ifc).unwrap();
        let ids_a = rt.find_elements("a", "class".into(), "wall".into(), None).unwrap();
        let ids_b = rt.find_elements("b", "class".into(), "wall".into(), None).unwrap();

        let report = rt
            .detect_clashes(
                vec![ClashSpecInput { model_id: "a".into(), express_ids: ids_a }],
                vec![ClashSpecInput { model_id: "b".into(), express_ids: ids_b }],
                0.25,
                100,
                |_, _| {},
            )
            .expect("clash report");
        let clashes = report["clashes"].as_array().unwrap();
        assert!(!clashes.is_empty(), "overlapping walls within clearance must clash");
        assert!(report["broadPhasePairs"].as_u64().unwrap() >= 1);
        assert!(report["testedPairs"].as_u64().unwrap() >= 1);
        rt.close_model("a");
        rt.close_model("b");
    }

    #[test]
    fn detects_swept_and_capsule_collisions_in_process() {
        let rt = KernelRuntime::new(None);
        let ifc = sample_path("SimpleWall.ifc");
        rt.open_from_path("a", ifc.clone()).unwrap();
        rt.open_from_path("b", ifc).unwrap();
        let wall = rt.find_elements("a", "class".into(), "wall".into(), None).unwrap()[0];
        let el = |m: &str| json!({ "modelId": m, "expressId": wall });
        let flat = rt.models.lock().unwrap()["a"]
            .call(|reply| ModelCmd::ElementBounds { express_ids: vec![wall], reply })
            .unwrap();
        let (min, max) = ([flat[1], flat[2], flat[3]], [flat[4], flat[5], flat[6]]);
        let mid = [0, 1, 2].map(|i| (min[i] + max[i]) * 0.5);

        // Lowered from 10 m above onto its twin in the other model.
        let pose = |t: f64, z: f64| {
            vec![t, 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., z, 1.]
        };
        let poses = [pose(0.0, 10.0), pose(1.0, 0.0)].concat();
        let above = [mid[0], mid[1], max[2] + 0.3, mid[0], mid[1], max[2] + 5.0, 0.1];
        let args: SweptCollisionArgs = serde_json::from_value(json!({
            "sweptQueries": [{
                "queryId": "s", "movingElement": el("a"), "posesFlat": poses,
                "obstacles": [el("a"), el("b"), el("b"), el("closed")], "clearanceM": 0.0,
            }],
            "capsuleQueries": [
                { "queryId": "far", "capsulesFlat": above, "obstacles": [el("a")], "clearanceM": 0.1 },
                { "queryId": "near", "capsulesFlat": above, "obstacles": [el("a"), el("b")], "clearanceM": 0.25 },
            ],
            "maxHitsPerQuery": 1,
        }))
        .unwrap();
        let mut last = 0;
        let report = rt.detect_swept_collisions(args, |_, pct| last = pct).expect("report");
        assert_eq!(last, 100);

        let swept = report["sweptHits"].as_array().unwrap();
        assert_eq!(swept.len(), 1, "{report}");
        assert_eq!(swept[0]["obstacle"], el("b"));
        assert_eq!(swept[0]["kind"], "hard");
        let t = swept[0]["tOrSegment"].as_f64().unwrap();
        let contact = 1.0 - (max[2] - min[2]) / 10.0;
        assert!((contact - 1e-9..contact + 0.026).contains(&t), "t = {t}, contact = {contact}");

        let capsules = report["capsuleHits"].as_array().unwrap();
        assert_eq!(capsules.len(), 1, "{report}");
        assert_eq!(capsules[0]["queryId"], "near");
        assert_eq!(capsules[0]["obstacle"], el("a"));
        assert_eq!(capsules[0]["kind"], "soft");
        assert!((capsules[0]["gapM"].as_f64().unwrap() - 0.2).abs() < 1e-6);
        rt.close_model("a");
        rt.close_model("b");
    }

    #[test]
    fn purges_corrupt_gbc_cache_entries_and_recovers_on_reopen() {
        let dir = std::env::temp_dir().join(format!("gubim-rt-purge-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let rt = KernelRuntime::new(Some(dir.clone()));
        let ifc = sample_path("SimpleWall.ifc");

        let populate_cache = |rt: &KernelRuntime| {
            for id in ["seed1", "seed2"] {
                rt.open_from_path(id, ifc.clone()).unwrap();
                rt.start_stream(id).unwrap();
                while matches!(
                    rt.next_batch(id, MAX_TRIANGLES_PER_BATCH).unwrap(),
                    StreamStepOut::Batch { .. }
                ) {}
                let _ = rt.spatial_tree(id).unwrap();
                rt.close_model(id);
            }
        };

        populate_cache(&rt);
        assert_eq!(rt.cache_usage().0, 1);

        let gbc_path = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .find(|p| p.extension().and_then(|s| s.to_str()) == Some("gbc"))
            .expect("gbc file written");

        // 1) Corrupt summary UTF-8 payload (starts at HEADER_BYTES 80 + 8 = 88) -> open purges & falls back
        let mut raw = std::fs::read(&gbc_path).unwrap();
        raw[88] = 0xFF;
        std::fs::write(&gbc_path, &raw).unwrap();
        let summary = rt.open_from_path("rec1", ifc.clone()).expect("fallback open");
        assert!(summary.contains("IFC2X3"));
        rt.close_model("rec1");
        assert_eq!(rt.cache_usage().0, 0, "corrupt summary must purge .gbc");

        // 2) Repopulate and corrupt KIND_COMPLETE UTF-8 payload -> NextBatch purges .gbc so retry works
        populate_cache(&rt);
        assert_eq!(rt.cache_usage().0, 1);
        let gbc_path = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .find(|p| p.extension().and_then(|s| s.to_str()) == Some("gbc"))
            .expect("repopulated gbc");
        let mut raw = std::fs::read(&gbc_path).unwrap();
        let needle = b"\"meshCount\"";
        let pos = raw
            .windows(needle.len())
            .rposition(|w| w == needle)
            .expect("complete json in gbc");
        raw[pos] = 0xFF;
        std::fs::write(&gbc_path, &raw).unwrap();

        rt.open_from_path("rec2", ifc.clone()).expect("cached open");
        rt.start_stream("rec2").unwrap();
        let mut saw_err = None;
        loop {
            match rt.next_batch("rec2", MAX_TRIANGLES_PER_BATCH) {
                Ok(StreamStepOut::Batch { .. }) => continue,
                Ok(StreamStepOut::Complete { .. }) => break,
                Err(e) => {
                    saw_err = Some(e);
                    break;
                }
            }
        }
        assert_eq!(saw_err.as_ref().map(|e| e.code), Some("internal"));
        rt.close_model("rec2");
        assert_eq!(rt.cache_usage().0, 0, "corrupt replay step must purge .gbc");

        // Retry now succeeds cleanly from source
        rt.open_from_path("rec3", ifc).expect("clean retry open");
        rt.start_stream("rec3").unwrap();
        while matches!(
            rt.next_batch("rec3", MAX_TRIANGLES_PER_BATCH).unwrap(),
            StreamStepOut::Batch { .. }
        ) {}
        rt.close_model("rec3");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn model_thread_panic_reports_internal_error_and_close_during_open_cancels_registration() {
        let rt = KernelRuntime::new(None);
        let ifc = sample_path("SimpleWall.ifc");

        // Close-during-open cancellation must not leave a zombie open model
        let cancelled = rt.open_source_inner("race", ModelSource::Path(ifc.clone()), || {
            rt.close_model("race");
        });
        assert_eq!(cancelled.unwrap_err().code, "model-not-open");
        assert!(rt.open_model_ids().is_empty());

        // Unexpected thread panic must surface "internal" (not "model-not-open")
        rt.open_from_path("crashy", ifc).unwrap();
        let handle = rt.handle_of("crashy").unwrap();
        let crash_err = handle
            .call(ModelCmd::PanicForTest)
            .unwrap_err();
        assert_eq!(crash_err.code, "internal");
        assert!(crash_err.fatal, "a dead model thread must be reported as fatal");
        let again = rt.spatial_tree("crashy").unwrap_err();
        assert_eq!(again.code, "internal");
        assert!(again.fatal);
        // An ordinary internal error (bad argument) is not fatal: the model stays usable.
        rt.open_from_path("healthy", sample_path("SimpleWall.ifc")).unwrap();
        assert!(!KernelErr::internal("x").fatal);
        assert!(rt.spatial_tree("healthy").is_ok());
        rt.close_model("healthy");

        // Intentional close_model marks closed so subsequent queries return graceful closed semantics
        rt.close_model("crashy");
        assert_eq!(rt.spatial_tree("crashy").unwrap(), None);
    }
}
