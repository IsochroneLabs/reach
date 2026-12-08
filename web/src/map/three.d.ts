/**
 * The few three.js types the Real 3D layer uses (`lgl3d.ts`). three ships no types and
 * `@types/three` is not a dependency of this app; this covers exactly what is called.
 */
declare module 'three' {
  export const DoubleSide: number
  export const NotEqualStencilFunc: number
  export const ReplaceStencilOp: number
  export const CustomBlending: number
  export const SrcAlphaFactor: number
  export const OneFactor: number
  export const OneMinusSrcAlphaFactor: number
  export class Vector3 {
    constructor(x?: number, y?: number, z?: number)
    x: number
    y: number
    z: number
    set(x: number, y: number, z: number): this
    sub(v: Vector3): this
    normalize(): this
    clone(): Vector3
  }
  export class Matrix4 {
    elements: number[]
    fromArray(a: ArrayLike<number>): this
  }
  export class BufferAttribute {
    constructor(array: ArrayLike<number>, itemSize: number, normalized?: boolean)
    needsUpdate: boolean
  }
  export class InstancedBufferAttribute extends BufferAttribute {}
  export class BufferGeometry {
    index: BufferAttribute | null
    setAttribute(name: string, a: BufferAttribute): this
    getAttribute(name: string): BufferAttribute
    setIndex(index: BufferAttribute | null): this
    computeBoundingSphere(): void
    computeBoundingBox(): void
    dispose(): void
  }
  export class InstancedBufferGeometry extends BufferGeometry {
    instanceCount: number
  }
  export class IcosahedronGeometry extends BufferGeometry {
    constructor(radius?: number, detail?: number)
  }
  export class CylinderGeometry extends BufferGeometry {
    constructor(radiusTop?: number, radiusBottom?: number, height?: number, radialSegments?: number, heightSegments?: number, openEnded?: boolean)
  }
  export class Object3D {
    frustumCulled: boolean
    visible: boolean
    renderOrder: number
    userData: Record<string, unknown>
    add(...o: Object3D[]): this
    remove(...o: Object3D[]): this
  }
  export class Group extends Object3D {}
  export class Scene extends Object3D {}
  export class Camera extends Object3D {
    projectionMatrix: Matrix4
    projectionMatrixInverse: Matrix4
  }
  export interface ShaderMaterialParameters {
    uniforms?: Record<string, { value: unknown }>
    vertexShader?: string
    fragmentShader?: string
    vertexColors?: boolean
    side?: number
    transparent?: boolean
    depthWrite?: boolean
    polygonOffset?: boolean
    polygonOffsetFactor?: number
    polygonOffsetUnits?: number
    stencilWrite?: boolean
    blending?: number
    blendSrc?: number
    blendDst?: number
    blendSrcAlpha?: number
    blendDstAlpha?: number
    depthTest?: boolean
    stencilFunc?: number
    stencilRef?: number
    stencilZPass?: number
  }
  export class ShaderMaterial {
    constructor(p?: ShaderMaterialParameters)
    uniforms: Record<string, { value: unknown }>
    stencilRef: number
    dispose(): void
  }
  export class Mesh extends Object3D {
    constructor(g?: BufferGeometry, m?: ShaderMaterial)
    geometry: BufferGeometry
  }
  export class LineSegments extends Object3D {
    constructor(g?: BufferGeometry, m?: ShaderMaterial)
    geometry: BufferGeometry
  }
  export interface Intersection {
    distance: number
    faceIndex?: number | null
    object: Object3D
  }
  export class Ray {
    origin: Vector3
    direction: Vector3
    set(origin: Vector3, direction: Vector3): this
  }
  export class Raycaster {
    ray: Ray
    far: number
    intersectObjects(o: Object3D[], recursive?: boolean): Intersection[]
  }
  export class WebGLRenderer {
    constructor(p: { canvas: HTMLCanvasElement; context: WebGL2RenderingContext; antialias?: boolean })
    autoClear: boolean
    resetState(): void
    render(scene: Scene, camera: Camera): void
    dispose(): void
  }
}
