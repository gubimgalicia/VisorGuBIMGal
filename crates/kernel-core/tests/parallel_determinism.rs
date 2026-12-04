//! Verifies that `rayon` multi-core parallel geometry streaming (E8 Phase 2) produces
//! byte-for-byte identical `WireBatch` streams, bounds, mesh counts, and diagnostics to
//! single-threaded sequential evaluation across every test model.

#![cfg(feature = "parallel")]

use ifc_geometry::ModelEvaluator;
use kernel_core::batch_wire::encode_wire_batch;
use kernel_core::batches::GeometryStream;
use kernel_core::wire;
use std::path::PathBuf;
use step_parser::index;

const MAX_TRIANGLES: usize = 65_536;

struct StreamOutput {
    batches: Vec<Vec<u8>>,
    mesh_count: u32,
    bounds: Option<([f64; 3], [f64; 3])>,
    diag_count: usize,
}

fn stream_all(bytes: &[u8], parallel: bool) -> StreamOutput {
    let file = index(bytes).expect("parse IFC");
    let mut evaluator = ModelEvaluator::new(&file).expect("evaluator");
    let mut stream = GeometryStream::new(evaluator.element_ids())
        .with_instances(evaluator.instance_uses())
        .with_parallel(parallel);
    let mut batches = Vec::new();
    let mut seq = 0u32;
    while let Some(batch) = stream.next_batch(&mut evaluator, MAX_TRIANGLES) {
        seq += 1;
        let packed = wire::pack(batch);
        batches.push(encode_wire_batch(
            &packed,
            seq,
            stream.processed() as u32,
            stream.total() as u32,
        ));
    }
    let diag_count = evaluator.diagnostics().len() + stream.diagnostics().len();
    StreamOutput {
        batches,
        mesh_count: stream.mesh_count(),
        bounds: stream.bounds(),
        diag_count,
    }
}

#[test]
fn parallel_stream_is_byte_identical_to_sequential_on_fixtures() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..");
    let dirs = [
        root.join("public").join("samples"),
        root.join("test").join("fixtures"),
        root.join("test").join("fixtures").join("authored"),
    ];
    let mut checked = 0usize;
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("ifc")) {
                let bytes = std::fs::read(&path).expect("read fixture");
                let seq = stream_all(&bytes, false);
                let par = stream_all(&bytes, true);
                assert_eq!(
                    par.batches.len(),
                    seq.batches.len(),
                    "batch count mismatch on {}",
                    path.display()
                );
                for (i, (p, s)) in par.batches.iter().zip(seq.batches.iter()).enumerate() {
                    assert_eq!(p, s, "batch #{i} byte mismatch on {}", path.display());
                }
                assert_eq!(par.mesh_count, seq.mesh_count, "mesh count mismatch on {}", path.display());
                assert_eq!(par.bounds, seq.bounds, "bounds mismatch on {}", path.display());
                assert_eq!(par.diag_count, seq.diag_count, "diagnostic count mismatch on {}", path.display());
                checked += 1;
            }
        }
    }
    assert!(checked >= 5, "expected at least 5 IFC fixtures, checked {checked}");
}
