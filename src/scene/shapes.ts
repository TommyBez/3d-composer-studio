// Interleaved position and normal, six floats per vertex, around the origin.
export type Mould = { vertices: Float32Array<ArrayBuffer>; indices: Uint16Array<ArrayBuffer> }

// A unit box with one bevel along each edge, or sharp edges without a radius.
export function box(radius = 0): Mould {
  const vertices: number[] = []
  const indices: number[] = []
  const cells = radius ? 3 : 1
  for (let face = 0; face < 6; face++) {
    const w = face >> 1
    const side = face % 2 ? -1 : 1
    const u = w ? 0 : 2
    const v = w === 1 ? 2 : 1
    for (let y = 0; y <= cells; y++)
      for (let x = 0; x <= cells; x++) {
        const a = vertices.length / 6
        const at = [0, 0, 0]
        at[u] = (x / cells - 0.5) * (w === 1 ? 1 : w ? side : -side)
        at[v] = (y / cells - 0.5) * (w === 1 ? side : -1)
        at[w] = side * 0.5
        const normal = at.map((n, i) => (radius ? n - (Math.sign(n) * 0.5) / cells : i === w ? side : 0))
        const length = Math.hypot(...normal)
        for (let i = 0; i < 3; i++) {
          normal[i] /= length
          if (radius) at[i] = Math.sign(at[i]) * (0.5 - radius) + normal[i] * radius
        }
        vertices.push(...at, ...normal)
        const below = a + cells + 1
        if (x < cells && y < cells) indices.push(a, below, a + 1, below, below + 1, a + 1)
      }
  }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) }
}

// A ball of unit diameter.
export function ball(columns: number, rows: number): Mould {
  const vertices: number[] = []
  const indices: number[] = []
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i <= columns; i++) {
      const a = vertices.length / 6
      const theta = (j / rows) * Math.PI
      const phi = (i / columns) * 2 * Math.PI
      const x = -Math.sin(theta) * Math.cos(phi)
      const y = Math.cos(theta)
      const z = Math.sin(theta) * Math.sin(phi)
      vertices.push(x / 2, y / 2, z / 2, x, y, z)
      if (i === columns || j === rows) continue
      const below = a + columns + 1
      if (j > 0) indices.push(a + 1, a, below + 1)
      if (j < rows - 1) indices.push(a, below, below + 1)
    }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) }
}
