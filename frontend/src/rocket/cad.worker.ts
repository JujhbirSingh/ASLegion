// Reads STEP, IGES and BREP files with occt-import-js (LGPL-2.1), away from the drawing thread.
import occtimportjs from "occt-import-js";
import wasm from "occt-import-js/dist/occt-import-js.wasm?url";

self.onmessage = async (e: MessageEvent<{ kind: "step" | "iges" | "brep"; data: ArrayBuffer }>) => {
  const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
  try {
    const occt = await occtimportjs({ locateFile: () => wasm });
    const bytes = new Uint8Array(e.data.data), q = { linearUnit: "meter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.002, angularDeflection: 0.4 };
    const r = e.data.kind === "step" ? occt.ReadStepFile(bytes, q) : e.data.kind === "iges" ? occt.ReadIgesFile(bytes, q) : occt.ReadBrepFile(bytes, q);
    if (!r?.success || !r.meshes.length) { post({ error: "The file holds no solid or surface that could be read." }); return; }
    const meshes = r.meshes.map((m) => ({ name: m.name, position: new Float32Array(m.attributes.position.array), normal: m.attributes.normal ? new Float32Array(m.attributes.normal.array) : null, index: new Uint32Array(m.index.array) }));
    post({ meshes }, meshes.flatMap((m) => [m.position.buffer, m.index.buffer, ...(m.normal ? [m.normal.buffer] : [])]) as Transferable[]);
  } catch (x) { post({ error: `The file could not be read (${String(x).slice(0, 120)}).` }); }
};
