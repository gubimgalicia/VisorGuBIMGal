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
    stream_with_budget(bytes, parallel, None)
}

fn stream_with_budget(bytes: &[u8], parallel: bool, budget: Option<usize>) -> StreamOutput {
    let file = index(bytes).expect("parse IFC");
    let mut evaluator = ModelEvaluator::new(&file).expect("evaluator");
    if let Some(budget) = budget {
        evaluator = evaluator.with_instance_budget(budget);
    }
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

fn fixture_paths() -> Vec<PathBuf> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..");
    let dirs = [
        root.join("public").join("samples"),
        root.join("test").join("fixtures"),
        root.join("test").join("fixtures").join("authored"),
    ];
    let mut out = Vec::new();
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("ifc")) {
                out.push(path);
            }
        }
    }
    out.sort();
    out
}

/// An IFC4 model of `products` proxies, product `i` drawn by a mapped item of block shape
/// `i % shapes`, so every shape repeats and shapes first appear in product order. The fixtures
/// have no model with repeated shapes and enough products (64) to take the parallel path.
fn repeated_blocks_model(products: usize, shapes: usize) -> Vec<u8> {
    let mut data = String::new();
    let mut next = 100u32;
    let mut id = || {
        next += 1;
        next
    };
    data.push_str(
        "#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.0001,#2,$);\n\
         #2=IFCAXIS2PLACEMENT3D(#3,$,$);\n\
         #3=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #4=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#1,$,.MODEL_VIEW.,$);\n\
         #5=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#1),#6);\n\
         #6=IFCUNITASSIGNMENT((#7));\n\
         #7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #8=IFCBUILDING('0000000000000000000002',$,'B',$,$,#9,$,$,.ELEMENT.,$,$,$);\n\
         #9=IFCLOCALPLACEMENT($,#2);\n\
         #10=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#5,(#8));\n\
         #11=IFCDIRECTION((1.,0.,0.));\n\
         #12=IFCDIRECTION((0.,1.,0.));\n\
         #13=IFCDIRECTION((0.,0.,1.));\n",
    );
    let mut maps = Vec::new();
    for s in 0..shapes {
        let (block, rep, map) = (id(), id(), id());
        let size = 1.0 + s as f64 * 0.01;
        data.push_str(&format!(
            "#{block}=IFCBLOCK(#2,{size:.2},1.,1.);\n\
             #{rep}=IFCSHAPEREPRESENTATION(#4,'Body','CSG',(#{block}));\n\
             #{map}=IFCREPRESENTATIONMAP(#2,#{rep});\n"
        ));
        maps.push(map);
    }
    let mut product_ids = Vec::new();
    for i in 0..products {
        let (origin, op, item, rep, pds, product) = (id(), id(), id(), id(), id(), id());
        let x = i as f64 * 3.0;
        let map = maps[i % shapes];
        data.push_str(&format!(
            "#{origin}=IFCCARTESIANPOINT(({x:.1},0.,0.));\n\
             #{op}=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#11,#12,#{origin},1.,#13);\n\
             #{item}=IFCMAPPEDITEM(#{map},#{op});\n\
             #{rep}=IFCSHAPEREPRESENTATION(#4,'Body','MappedRepresentation',(#{item}));\n\
             #{pds}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{rep}));\n\
             #{product}=IFCBUILDINGELEMENTPROXY('1{i:0>21}',$,'P{i}',$,$,#9,#{pds},$,$);\n"
        ));
        product_ids.push(format!("#{product}"));
    }
    let rel = id();
    data.push_str(&format!(
        "#{rel}=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000004',$,$,$,({}),#8);\n",
        product_ids.join(",")
    ));
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n"
    )
    .into_bytes()
}

fn assert_same_stream(par: &StreamOutput, seq: &StreamOutput, what: &str) {
    assert_eq!(par.batches.len(), seq.batches.len(), "batch count mismatch on {what}");
    for (i, (p, s)) in par.batches.iter().zip(seq.batches.iter()).enumerate() {
        assert_eq!(p, s, "batch #{i} byte mismatch on {what}");
    }
    assert_eq!(par.mesh_count, seq.mesh_count, "mesh count mismatch on {what}");
    assert_eq!(par.bounds, seq.bounds, "bounds mismatch on {what}");
    assert_eq!(par.diag_count, seq.diag_count, "diagnostic count mismatch on {what}");
}

/// The model-wide budget of instanced triangles (1M in production) decides, in element order,
/// which repeated shapes are drawn by instances. Parallel workers each see part of the model,
/// so the budget must still be applied once, in order: with budgets small enough to run out,
/// parallel output must stay byte-identical to sequential.
#[test]
fn parallel_stream_matches_sequential_when_the_instance_budget_runs_out() {
    // 400 fits inside PARALLEL_FIRST_WAVE (512); 520 spills an 8-element tail (< PARALLEL_MIN_ELEMENTS = 64)
    // into a second wave so tail elements must still honour the shared instance_budget.
    for count in [400usize, 520] {
        let bytes = repeated_blocks_model(count, 40);
        let unlimited = stream_with_budget(&bytes, false, None);
        let mut budget_bit = false;
        // A block is 12 triangles: these budgets keep 0, 1, 5 and 20 of the 40 shapes.
        for budget in [0usize, 12, 60, 240] {
            let seq = stream_with_budget(&bytes, false, Some(budget));
            let par = stream_with_budget(&bytes, true, Some(budget));
            budget_bit |= seq.batches != unlimited.batches;
            assert_same_stream(&par, &seq, &format!("{count} repeated blocks, budget {budget}"));
        }
        assert!(budget_bit, "the budget never ran out on {count} blocks: the test would prove nothing");
    }
    for path in fixture_paths() {
        let bytes = std::fs::read(&path).expect("read fixture");
        for budget in [0usize, 12, 1_000] {
            let seq = stream_with_budget(&bytes, false, Some(budget));
            let par = stream_with_budget(&bytes, true, Some(budget));
            assert_same_stream(&par, &seq, &format!("{} with budget {budget}", path.display()));
        }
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
