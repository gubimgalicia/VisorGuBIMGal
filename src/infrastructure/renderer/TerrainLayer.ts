import { MAX_SECTION_PLANES, type TerrainTile } from '../../domain/kernel/RendererPort';
import { withDepthMode, type DepthMode } from './glDepth';

const VS_TERRAIN = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_uv;
uniform mat4 u_proj;
uniform mat4 u_view;
uniform vec3 u_offset;
out vec2 v_uv;
out vec3 v_relPos;
#ifdef FRAG_DEPTH
out vec2 v_clipZW;
#endif
void main() {
  v_uv = a_uv;
  v_relPos = u_offset + a_position;
  vec4 clipPos = u_proj * (u_view * vec4(v_relPos, 1.0));
#ifdef FRAG_DEPTH
  v_clipZW = clipPos.zw;
  clipPos.z = clipPos.z * 2.0 - clipPos.w;
#endif
  gl_Position = clipPos;
}
`;

const FS_TERRAIN = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec3 v_relPos;
#ifdef FRAG_DEPTH
in vec2 v_clipZW;
#endif
uniform sampler2D u_image;
uniform float u_opacity;
uniform vec4 u_sections[${MAX_SECTION_PLANES}];
out vec4 fragColor;
void main() {
  // Before the discard: mipmap derivatives are undefined after it.
  vec3 color = texture(u_image, v_uv).rgb;
  for (int i = 0; i < ${MAX_SECTION_PLANES}; i++) {
    if (dot(u_sections[i].xyz, v_relPos) > u_sections[i].w) discard;
  }
#ifdef FRAG_DEPTH
  gl_FragDepth = v_clipZW.x / v_clipZW.y;
#endif
  fragColor = vec4(color, u_opacity);
}
`;

interface GlTile {
  origin: readonly [number, number, number];
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  texture: WebGLTexture;
  indexCount: number;
  bytes: number;
}

type LinkProgram = (gl: WebGL2RenderingContext, vertex: string, fragment: string) => WebGLProgram;

/** Textured ground drawn with the scene's camera and sections. It is never picked. */
export class TerrainLayer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly at: (name: string) => WebGLUniformLocation | null;
  private readonly tiles = new Map<string, GlTile>();
  private drawn: GlTile[] = [];

  constructor(gl: WebGL2RenderingContext, mode: DepthMode, link: LinkProgram) {
    this.gl = gl;
    const program = link(gl, withDepthMode(VS_TERRAIN, mode), withDepthMode(FS_TERRAIN, mode));
    this.program = program;
    const names = ['u_proj', 'u_view', 'u_offset', 'u_image', 'u_opacity', 'u_sections'];
    const locations = new Map(names.map((name) => [name, gl.getUniformLocation(program, name)]));
    this.at = (name) => locations.get(name) ?? null;
  }

  get gpuBytes(): number {
    return [...this.tiles.values()].reduce((sum, tile) => sum + tile.bytes, 0);
  }

  add(key: string, tile: TerrainTile): void {
    const { gl } = this;
    this.remove(key);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const upload = (target: number, data: Float32Array | Uint32Array): WebGLBuffer => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return buffer;
    };
    const buffers = [upload(gl.ARRAY_BUFFER, tile.positions)];
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    buffers.push(upload(gl.ARRAY_BUFFER, tile.uvs));
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    buffers.push(upload(gl.ELEMENT_ARRAY_BUFFER, tile.indices));
    gl.bindVertexArray(null);

    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, tile.image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);

    const texels = tile.image.width * tile.image.height;
    this.tiles.set(key, {
      origin: tile.origin,
      vao,
      buffers,
      texture,
      indexCount: tile.indices.length,
      // The mipmaps add a third.
      bytes:
        tile.positions.byteLength + tile.uvs.byteLength + tile.indices.byteLength + Math.round((texels * 16) / 3)
    });
  }

  setDrawn(keys: readonly string[]): void {
    this.drawn = keys.flatMap((key) => this.tiles.get(key) ?? []);
  }

  /**
   * Draws the chosen tiles. `scene` holds the projection, the view and the sections relative to `eye`,
   * as the renderer's uniform data. Leaves the terrain's program in use.
   *
   * See-through ground goes in two passes, depth and then colour, so only its nearest surface is
   * blended and hills do not show through one another.
   * shortcut: that depth hides glass and ghosts below the ground, until they get a pass of their own.
   */
  draw(scene: Float32Array, eye: readonly [number, number, number], opacity: number): WebGLProgram | null {
    if (this.drawn.length === 0) return null;
    const { gl, at } = this;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(at('u_proj'), false, scene, 0, 16);
    gl.uniformMatrix4fv(at('u_view'), false, scene, 16, 16);
    gl.uniform4fv(at('u_sections'), scene, 32, MAX_SECTION_PLANES * 4);
    gl.uniform1i(at('u_image'), 1);
    gl.uniform1f(at('u_opacity'), opacity);
    gl.activeTexture(gl.TEXTURE1);
    if (opacity < 1) {
      gl.colorMask(false, false, false, false);
      this.drawTiles(eye);
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.EQUAL);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.drawTiles(eye);
      gl.disable(gl.BLEND);
      gl.depthFunc(gl.GREATER);
    } else {
      this.drawTiles(eye);
    }
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    return this.program;
  }

  private drawTiles(eye: readonly [number, number, number]): void {
    const { gl, at } = this;
    for (const tile of this.drawn) {
      const [x, y, z] = tile.origin;
      gl.uniform3f(at('u_offset'), x - eye[0], y - eye[1], z - eye[2]);
      gl.bindTexture(gl.TEXTURE_2D, tile.texture);
      gl.bindVertexArray(tile.vao);
      gl.drawElements(gl.TRIANGLES, tile.indexCount, gl.UNSIGNED_INT, 0);
    }
  }

  remove(key: string): void {
    const tile = this.tiles.get(key);
    if (!tile) return;
    this.gl.deleteVertexArray(tile.vao);
    for (const buffer of tile.buffers) this.gl.deleteBuffer(buffer);
    this.gl.deleteTexture(tile.texture);
    this.tiles.delete(key);
    this.drawn = this.drawn.filter((other) => other !== tile);
  }

  clear(): void {
    for (const key of [...this.tiles.keys()]) this.remove(key);
  }

  dispose(): void {
    this.clear();
    this.gl.deleteProgram(this.program);
  }
}
