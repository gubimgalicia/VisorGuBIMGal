import { MAX_SECTION_PLANES, type TerrainTile } from '../../domain/kernel/RendererPort';

const TERRAIN_WGSL = /* wgsl */ `
struct SceneUniforms {
  proj: mat4x4<f32>,
  view: mat4x4<f32>,
  sections: array<vec4<f32>, ${MAX_SECTION_PLANES}>,
};
struct TileUniforms {
  // From the eye to the tile's origin.
  offset: vec3<f32>,
  opacity: f32,
};
@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var<uniform> tile: TileUniforms;
@group(0) @binding(2) var image: texture_2d<f32>;
@group(0) @binding(3) var imageSampler: sampler;

struct Varyings {
  // The see-through ground's second pass draws only where the depth is equal to the first's.
  @invariant @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) relPos: vec3<f32>,
};

@vertex
fn vs_terrain(@location(0) pos: vec3<f32>, @location(1) uv: vec2<f32>) -> Varyings {
  var out: Varyings;
  out.relPos = tile.offset + pos;
  out.uv = uv;
  out.clipPos = scene.proj * (scene.view * vec4<f32>(out.relPos, 1.0));
  return out;
}

@fragment
fn fs_terrain(in: Varyings) -> @location(0) vec4<f32> {
  // Before the discard, which leaves the derivatives that choose the mipmap undefined.
  let color = textureSample(image, imageSampler, in.uv).rgb;
  for (var i = 0u; i < ${MAX_SECTION_PLANES}u; i++) {
    if (dot(scene.sections[i].xyz, in.relPos) > scene.sections[i].w) {
      discard;
    }
  }
  return vec4<f32>(color, tile.opacity);
}
`;

/** Halves a texture into its next mipmap, which WebGPU does not make by itself. */
const MIPMAP_WGSL = /* wgsl */ `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;

struct Varyings {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_mip(@builtin(vertex_index) i: u32) -> Varyings {
  let corner = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  var out: Varyings;
  out.clipPos = vec4<f32>(corner * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2<f32>(corner.x, 1.0 - corner.y);
  return out;
}

@fragment
fn fs_mip(in: Varyings) -> @location(0) vec4<f32> {
  return textureSample(source, sourceSampler, in.uv);
}
`;

const TILE_UNIFORM_BYTES = 16;
const TEXTURE_FORMAT = 'rgba8unorm';

interface GpuTile {
  origin: readonly [number, number, number];
  positions: GPUBuffer;
  uvs: GPUBuffer;
  indices: GPUBuffer;
  uniforms: GPUBuffer;
  texture: GPUTexture;
  bindGroup: GPUBindGroup;
  indexCount: number;
  bytes: number;
}

/** The WebGPU twin of `TerrainLayer`: the same ground, drawn in the same place of the frame. */
export class WebGpuTerrainLayer {
  private readonly device: GPUDevice;
  private readonly sceneUniforms: GPUBuffer;
  private readonly layout: GPUBindGroupLayout;
  private readonly opaque: GPURenderPipeline;
  private readonly depthOnly: GPURenderPipeline;
  private readonly blended: GPURenderPipeline;
  private readonly mipmap: GPURenderPipeline;
  private readonly sampler: GPUSampler;
  private readonly tiles = new Map<string, GpuTile>();
  private drawn: GpuTile[] = [];

  constructor(device: GPUDevice, sceneUniforms: GPUBuffer, canvasFormat: GPUTextureFormat) {
    this.device = device;
    this.sceneUniforms = sceneUniforms;
    this.layout = device.createBindGroupLayout({
      label: 'gubim-terrain-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} }
      ]
    });
    const module = device.createShaderModule({ label: 'gubim-terrain-shader', code: TERRAIN_WGSL });
    const layout = device.createPipelineLayout({ label: 'gubim-terrain-layout', bindGroupLayouts: [this.layout] });
    const pipeline = (
      label: string,
      target: Omit<GPUColorTargetState, 'format'>,
      depthCompare: GPUCompareFunction,
      depthWriteEnabled: boolean
    ): GPURenderPipeline =>
      device.createRenderPipeline({
        label,
        layout,
        vertex: {
          module,
          entryPoint: 'vs_terrain',
          buffers: [
            { arrayStride: 12, attributes: [{ format: 'float32x3', offset: 0, shaderLocation: 0 }] },
            { arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 1 }] }
          ]
        },
        fragment: { module, entryPoint: 'fs_terrain', targets: [{ format: canvasFormat, ...target }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: 'depth32float', depthWriteEnabled, depthCompare }
      });
    this.opaque = pipeline('gubim-terrain-opaque', {}, 'greater', true);
    this.depthOnly = pipeline('gubim-terrain-depth', { writeMask: 0 }, 'greater', true);
    this.blended = pipeline(
      'gubim-terrain-blended',
      {
        blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
        }
      },
      'equal',
      false
    );

    const mipModule = device.createShaderModule({ label: 'gubim-mipmap-shader', code: MIPMAP_WGSL });
    this.mipmap = device.createRenderPipeline({
      label: 'gubim-mipmap-pipeline',
      layout: 'auto',
      vertex: { module: mipModule, entryPoint: 'vs_mip' },
      fragment: { module: mipModule, entryPoint: 'fs_mip', targets: [{ format: TEXTURE_FORMAT }] },
      primitive: { topology: 'triangle-list' }
    });
    this.sampler = device.createSampler({
      label: 'gubim-terrain-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 8
    });
  }

  get gpuBytes(): number {
    return [...this.tiles.values()].reduce((sum, tile) => sum + tile.bytes, 0);
  }

  add(key: string, tile: TerrainTile): void {
    const { device } = this;
    this.remove(key);
    const upload = (data: Float32Array | Uint32Array, usage: number): GPUBuffer => {
      const buffer = device.createBuffer({
        label: 'gubim-terrain-buffer',
        size: data.byteLength,
        usage: usage | GPUBufferUsage.COPY_DST
      });
      device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, data.byteLength);
      return buffer;
    };
    const uniforms = device.createBuffer({
      label: 'gubim-terrain-tile',
      size: TILE_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    const texture = this.uploadImage(tile.image);
    this.tiles.set(key, {
      origin: tile.origin,
      positions: upload(tile.positions, GPUBufferUsage.VERTEX),
      uvs: upload(tile.uvs, GPUBufferUsage.VERTEX),
      indices: upload(tile.indices, GPUBufferUsage.INDEX),
      uniforms,
      texture,
      bindGroup: device.createBindGroup({
        label: 'gubim-terrain-bg',
        layout: this.layout,
        entries: [
          { binding: 0, resource: { buffer: this.sceneUniforms } },
          { binding: 1, resource: { buffer: uniforms } },
          { binding: 2, resource: texture.createView() },
          { binding: 3, resource: this.sampler }
        ]
      }),
      indexCount: tile.indices.length,
      // The mipmaps add a third.
      bytes:
        tile.positions.byteLength +
        tile.uvs.byteLength +
        tile.indices.byteLength +
        Math.round((tile.image.width * tile.image.height * 16) / 3)
    });
  }

  private uploadImage(image: ImageBitmap): GPUTexture {
    const { device } = this;
    const { width, height } = image;
    const mipLevelCount = 1 + Math.floor(Math.log2(Math.max(width, height)));
    const texture = device.createTexture({
      label: 'gubim-terrain-image',
      size: { width, height },
      format: TEXTURE_FORMAT,
      mipLevelCount,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
    });
    device.queue.copyExternalImageToTexture({ source: image }, { texture }, { width, height });
    const encoder = device.createCommandEncoder();
    const level = (baseMipLevel: number) => texture.createView({ baseMipLevel, mipLevelCount: 1 });
    for (let mip = 1; mip < mipLevelCount; mip++) {
      const pass = encoder.beginRenderPass({
        label: 'gubim-mipmap-pass',
        colorAttachments: [
          { view: level(mip), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }
        ]
      });
      pass.setPipeline(this.mipmap);
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: this.mipmap.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: level(mip - 1) },
            { binding: 1, resource: this.sampler }
          ]
        })
      );
      pass.draw(3);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
    return texture;
  }

  setDrawn(keys: readonly string[]): void {
    this.drawn = keys.flatMap((key) => this.tiles.get(key) ?? []);
  }

  /** Draws the chosen tiles, in two passes when see-through: see `TerrainLayer.draw`. Changes bind group 0. */
  draw(pass: GPURenderPassEncoder, eye: readonly [number, number, number], opacity: number): void {
    for (const { origin, uniforms } of this.drawn) {
      const [x, y, z] = origin;
      const values = new Float32Array([x - eye[0], y - eye[1], z - eye[2], opacity]);
      this.device.queue.writeBuffer(uniforms, 0, values);
    }
    for (const pipeline of opacity < 1 ? [this.depthOnly, this.blended] : [this.opaque]) {
      pass.setPipeline(pipeline);
      for (const tile of this.drawn) {
        pass.setBindGroup(0, tile.bindGroup);
        pass.setVertexBuffer(0, tile.positions);
        pass.setVertexBuffer(1, tile.uvs);
        pass.setIndexBuffer(tile.indices, 'uint32');
        pass.drawIndexed(tile.indexCount);
      }
    }
  }

  remove(key: string): void {
    const tile = this.tiles.get(key);
    if (!tile) return;
    for (const buffer of [tile.positions, tile.uvs, tile.indices, tile.uniforms]) buffer.destroy();
    tile.texture.destroy();
    this.tiles.delete(key);
    this.drawn = this.drawn.filter((other) => other !== tile);
  }

  clear(): void {
    for (const key of [...this.tiles.keys()]) this.remove(key);
  }
}
