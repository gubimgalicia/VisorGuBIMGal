//! Quick native x86-64 benchmark for E8: measures `LoadedModel::open`, geometry streaming
//! (`wire::pack` + `batch_wire::encode_wire_batch`), and spatial tree extraction on an `.ifc` file.
//!
//! Usage: `cargo run --release -p kernel-core --example bench_native -- <path.ifc> [runs]`

use kernel_core::batch_wire::encode_wire_batch;
use kernel_core::loaded::LoadedModel;
use kernel_core::wire;
use std::time::Instant;

const MAX_TRIANGLES_PER_BATCH: usize = 65_536;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let Some(path) = args.get(1) else {
        eprintln!("usage: bench_native <path.ifc> [runs]");
        std::process::exit(2);
    };
    let runs: usize = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(3);
    let bytes = std::fs::read(path).expect("failed to read IFC file");
    let mb = bytes.len() as f64 / (1024.0 * 1024.0);

    let mut totals = Vec::with_capacity(runs);
    for run in 0..runs {
        let t0 = Instant::now();
        let mut model = LoadedModel::open(bytes.clone()).expect("failed to open IFC");
        let open_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t1 = Instant::now();
        model.start_stream();
        let mut batches = 0u32;
        let mut wire_bytes = 0usize;
        while let Some(batch) = model.next_batch(MAX_TRIANGLES_PER_BATCH) {
            batches += 1;
            let packed = wire::pack(batch);
            let encoded = encode_wire_batch(
                &packed,
                batches,
                model.processed_elements() as u32,
                model.total_elements() as u32,
            );
            wire_bytes += encoded.len();
        }
        let _complete = model.finish_stream();
        let stream_ms = t1.elapsed().as_secs_f64() * 1000.0;

        let t2 = Instant::now();
        let _tree = model.spatial_tree_json();
        let tree_ms = t2.elapsed().as_secs_f64() * 1000.0;

        let total_ms = t0.elapsed().as_secs_f64() * 1000.0;
        totals.push(total_ms);
        println!(
            "run {}: file={:.2} MB open={:.1} ms stream={:.1} ms tree={:.1} ms total={:.1} ms batches={} wire={:.2} MB",
            run + 1,
            mb,
            open_ms,
            stream_ms,
            tree_ms,
            total_ms,
            batches,
            wire_bytes as f64 / (1024.0 * 1024.0)
        );
    }
    totals.sort_by(|a, b| a.total_cmp(b));
    let median = totals[totals.len() / 2];
    println!("median total: {median:.1} ms");
}
