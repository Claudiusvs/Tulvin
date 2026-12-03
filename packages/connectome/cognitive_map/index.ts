/**
 * Cognitive Map Layer.
 *
 * Implements the neuroscience-grounded spatial organization axis for Connectome.
 * Grounded in O'Keefe & Nadel place cells + Moser & Moser grid codes
 * (Bellmund et al. 2018, Science: grid-like codes for conceptual spaces).
 *
 * Key concepts:
 *   - locus      = per-engram 2D coordinate (UMAP over bge-m3 embeddings)
 *                  analogous to a hippocampal place field
 *   - regions    = Phase-1 Leiden/Louvain clusters (emergent, not assigned)
 *                  analogous to the "rooms" of a memory palace — but discovered
 *   - atlas      = the browsable HTML visualization of the full engram space
 *   - spatial proximity = an additional factor in the retrieval composite
 *
 * UMAP (McInnes, Healy & Melville 2018) projects the high-dimensional
 * bge-m3 embedding manifold to 2D, preserving local neighbourhood
 * structure — semantically related engrams cluster spatially.
 *
 * Fallback: if umap-js fails (n < 3) we use 2-component PCA — simpler
 * but still puts similar embeddings near each other.
 */

import { UMAP } from 'umap-js';

// ─── Types ────────────────────────────────────────────────────────────────────

/** 2D coordinate in the cognitive map */
export type Locus = [number, number];

export interface LocusInput {
  id: string;
  embedding: number[];
}

export interface AtlasNode {
  id: string;
  locus: Locus;
  community_id?: number;
  content_preview?: string;
}

// ─── computeLoci ─────────────────────────────────────────────────────────────

/**
 * Project a set of engram embeddings to 2D loci using UMAP (preferred) or
 * PCA (fallback for very small sets).
 *
 * Edge cases:
 *   - 0 engrams: empty Map
 *   - 1 engram:  locus [0, 0]
 *   - 2 engrams: loci [0, 0] and [1, 0] (PCA degenerate; skip UMAP)
 *   - n >= 3:    UMAP with nNeighbors = min(15, n-1)
 */
export function computeLoci(engrams: LocusInput[]): Map<string, Locus> {
  const n = engrams.length;
  const out = new Map<string, Locus>();

  if (n === 0) return out;
  if (n === 1) {
    out.set(engrams[0].id, [0, 0]);
    return out;
  }
  if (n === 2) {
    // PCA on 2 points degenerates to a line; just place them apart
    out.set(engrams[0].id, [0, 0]);
    out.set(engrams[1].id, [1, 0]);
    return out;
  }

  // Try UMAP first
  if (n >= 3) {
    try {
      const data = engrams.map((e) => e.embedding);
      const nNeighbors = Math.min(15, n - 1);
      const umap = new UMAP({ nComponents: 2, nNeighbors });
      const result = umap.fit(data);
      for (let i = 0; i < n; i++) {
        const row = result[i];
        out.set(engrams[i].id, [row[0], row[1]]);
      }
      return out;
    } catch {
      // UMAP failed — fall through to PCA
    }
  }

  // PCA fallback
  const loci = pca2d(engrams.map((e) => e.embedding));
  for (let i = 0; i < n; i++) {
    out.set(engrams[i].id, loci[i]);
  }
  return out;
}

// ─── spatialProximityScore ────────────────────────────────────────────────────

/**
 * Score in [0, 1] representing how spatially close two loci are.
 *   1.0 = same location
 *   → 0 as distance → infinity
 *
 * Formula: 1 / (1 + euclidean_distance(a, b))
 * This is a valid metric kernel — symmetric, bounded, monotone in distance.
 */
export function spatialProximityScore(a: Locus, b: Locus): number {
  const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
  return 1 / (1 + dist);
}

// ─── generateAtlasHTML ───────────────────────────────────────────────────────

/**
 * Render the engram atlas as a self-contained HTML string with an SVG plot.
 *
 * Each node is:
 *   - Positioned by its locus (scaled to a 800×600 canvas with 40px margin)
 *   - Colored by community_id (up to 20 community colors via COMMUNITY_PALETTE)
 *   - Shows content_preview as a tooltip on hover
 *
 * No external dependencies, no CDN links. Plain SVG. Usable offline.
 */
export function generateAtlasHTML(nodes: AtlasNode[]): string {
  if (nodes.length === 0) {
    return `<!DOCTYPE html><html><body><p>No engrams to display.</p></body></html>`;
  }

  const W = 800;
  const H = 600;
  const MARGIN = 40;
  const R = 5; // node radius

  // Find locus bounds for scaling
  const xs = nodes.map((n) => n.locus[0]);
  const ys = nodes.map((n) => n.locus[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const rangeX = maxX - minX || 1;
  const rangeY = maxY - minY || 1;

  const scaleX = (x: number) =>
    MARGIN + ((x - minX) / rangeX) * (W - 2 * MARGIN);
  const scaleY = (y: number) =>
    H - MARGIN - ((y - minY) / rangeY) * (H - 2 * MARGIN);

  // Build SVG circles
  const circles = nodes
    .map((node) => {
      const cx = scaleX(node.locus[0]).toFixed(1);
      const cy = scaleY(node.locus[1]).toFixed(1);
      const fill = communityColor(node.community_id);
      const preview = escapeHtml(node.content_preview ?? node.id);
      return `  <circle cx="${cx}" cy="${cy}" r="${R}" fill="${fill}" stroke="#333" stroke-width="0.5" opacity="0.85">
    <title>${preview}</title>
  </circle>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Connectome — Engram Atlas</title>
<style>
  body { margin: 0; background: #0d1117; color: #e6edf3; font-family: -apple-system, monospace; }
  h1 { font-size: 1rem; padding: 12px 16px; color: #58a6ff; margin: 0; }
  svg circle:hover { r: 8; stroke: #f0c040; stroke-width: 1.5; cursor: pointer; }
  p.meta { font-size: 0.75rem; padding: 0 16px 8px; color: #8b949e; }
</style>
</head>
<body>
<h1>Connectome Engram Atlas</h1>
<p class="meta">${nodes.length} engrams &mdash; colored by community &mdash; hover for preview</p>
<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${W}" height="${H}" fill="#0d1117"/>
${circles}
</svg>
</body>
</html>`;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * 20-color community palette (colorblind-friendly + dark-bg contrast).
 * Community id is taken modulo palette length.
 */
const COMMUNITY_PALETTE: string[] = [
  '#58a6ff', '#3fb950', '#f85149', '#d2a8ff', '#ffa657',
  '#79c0ff', '#56d364', '#ff7b72', '#bc8cff', '#ffc680',
  '#a5d6ff', '#85e89d', '#ff9492', '#d2a8ff', '#ffcf77',
  '#cae8ff', '#abf2bc', '#ffdcd7', '#e9b8ff', '#ffe9aa',
];

function communityColor(communityId?: number): string {
  if (communityId === undefined || communityId === null) return '#8b949e';
  return COMMUNITY_PALETTE[Math.abs(communityId) % COMMUNITY_PALETTE.length];
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ─── PCA 2D (fallback for UMAP failures) ─────────────────────────────────────

/**
 * Simple 2-component PCA via power-iteration / covariance SVD.
 *
 * Not production-quality but sufficient as a layout fallback for small n
 * or when UMAP errors. Returns [x, y] coordinates for each input row.
 */
function pca2d(data: number[][]): Locus[] {
  const n = data.length;
  const d = data[0]?.length ?? 0;
  if (n === 0 || d === 0) return data.map(() => [0, 0]);

  // Center the data
  const mean = new Array<number>(d).fill(0);
  for (const row of data) {
    for (let j = 0; j < d; j++) mean[j] += row[j] / n;
  }
  const centered = data.map((row) => row.map((v, j) => v - mean[j]));

  // Power iteration for 2 principal components
  const pc1 = powerIterate(centered, d);
  // Deflate: subtract projection onto pc1
  const deflated = deflate(centered, pc1);
  const pc2 = powerIterate(deflated, d);

  return centered.map((row) => [dot(row, pc1), dot(row, pc2)]);
}

function powerIterate(data: number[][], d: number, iters = 20): number[] {
  // Random init
  let v = new Array<number>(d).fill(0).map(() => Math.random() - 0.5);
  v = normalize(v);
  for (let i = 0; i < iters; i++) {
    // Multiply by data^T * data * v  (covariance direction)
    const Av = new Array<number>(d).fill(0);
    for (const row of data) {
      const proj = dot(row, v);
      for (let j = 0; j < d; j++) Av[j] += proj * row[j];
    }
    v = normalize(Av);
  }
  return v;
}

function deflate(data: number[][], pc: number[]): number[][] {
  return data.map((row) => {
    const proj = dot(row, pc);
    return row.map((v, j) => v - proj * pc[j]);
  });
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function normalize(v: number[]): number[] {
  const mag = Math.hypot(...v) || 1;
  return v.map((x) => x / mag);
}
