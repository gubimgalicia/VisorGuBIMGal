//! Pure Rust orchestration facade of the BIM/CAD kernel, shared by `wasm-api` (browser/WASM)
//! and `visor-gubim-desktop` (native x86-64 Windows desktop host, E8).
//!
//! Contract: `docs/05_kernel_contract.md`.

pub mod batch_wire;
pub mod batches;
pub mod clash;
pub mod clash_dxf;
pub mod drawing;
pub mod encode;
pub mod json;
pub mod loaded;
pub mod section_grid;
pub mod shape;
pub mod wire;

/// Kernel crate version.
pub fn kernel_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
