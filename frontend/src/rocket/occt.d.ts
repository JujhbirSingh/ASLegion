declare module "occt-import-js" {
  interface Mesh { name: string; attributes: { position: { array: number[] }; normal?: { array: number[] } }; index: { array: number[] } }
  interface Result { success: boolean; meshes: Mesh[] }
  interface Occt { ReadStepFile(b: Uint8Array, p: object | null): Result; ReadIgesFile(b: Uint8Array, p: object | null): Result; ReadBrepFile(b: Uint8Array, p: object | null): Result }
  export default function occtimportjs(o: { locateFile: () => string }): Promise<Occt>;
}
