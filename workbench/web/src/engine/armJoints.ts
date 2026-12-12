import type { Mesh, Vec2 } from "./types";

interface Joint { uv: Vec2; radius: number }
export interface ArmJoints { elbow: Joint; wrist: Joint }

// Locate joint centers on the actual opaque sleeve, including slot-specific silhouettes.
// Restrict the approximation to single, hanging arms. Folded poses need authored art.
export function findArmJoints(image: ImageBitmap): ArmJoints | undefined {
  if (image.height < image.width * 1.45) return;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", {willReadFrequently: true});
  if (!context) return;
  canvas.width = 96;
  canvas.height = 160;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  function center(v: number): Joint | undefined {
    const row = Math.round(v * canvas.height);
    let left = canvas.width, right = -1;
    for (let x = 0; x < canvas.width; x++) {
      if (data[4 * (row * canvas.width + x) + 3] < 150) continue;
      left = Math.min(x, left);
      right = x;
    }
    if (right <= left) return;
    return { uv: [(left + right + 1) / (2 * canvas.width), v],
      radius: (right - left + 1) * image.width / (2 * canvas.width) };
  }
  const elbow = center(.415), wrist = center(.76);
  if (elbow && wrist) return {elbow, wrist};
}

// Use the same barycentric interpolation as the GPU so the hinge follows painted weights.
export function jointPosition(mesh: Mesh, points: Float32Array, [u,v]: Vec2): Vec2 | undefined {
  const {triangles, uvs} = mesh;
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i]*2, b = triangles[i+1]*2, c = triangles[i+2]*2;
    const bx = uvs[b]-uvs[a], by = uvs[b+1]-uvs[a+1];
    const cx = uvs[c]-uvs[a], cy = uvs[c+1]-uvs[a+1];
    const det = bx*cy - cx*by;
    if (Math.abs(det) < 1e-10) continue;
    const x = u-uvs[a], y = v-uvs[a+1];
    const wb = (x*cy-y*cx)/det, wc = (bx*y-by*x)/det, wa = 1-wb-wc;
    if (Math.min(wa,wb,wc) < -1e-5) continue;
    return [points[a]*wa+points[b]*wb+points[c]*wc, points[a+1]*wa+points[b+1]*wb+points[c+1]*wc];
  }
}
