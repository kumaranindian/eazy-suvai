/**
 * SVG sanitiser for dish illustrations (M15).
 *
 * Claude writes the SVG, so it is untrusted input to the rasteriser
 * (librsvg in sharp). The sanitiser never edits the input. It parses it and
 * **rebuilds** a new document from an allow-list, so anything not listed
 * below cannot reach the output:
 *
 * - elements: shapes, groups, gradients, clip paths, masks and a few
 *   filter primitives. No `script`, `style`, `image`, `use`, `a`,
 *   `foreignObject`, `text`, animation or unknown elements (they are dropped
 *   with their children);
 * - attributes: geometry and presentation only. No `href` or `xlink:href`,
 *   no event handlers, no `style`, no namespaces other than SVG;
 * - values: a small character set, and `url(...)` only as `url(#id)`;
 * - no DOCTYPE, entities, processing instructions (other than the XML
 *   declaration) or CDATA;
 * - size, element and depth limits.
 *
 * The output is always `<svg xmlns=… viewBox=… width="1024" height="1024">`.
 */
import { XMLParser, XMLValidator } from "fast-xml-parser";

export const SVG_LIMITS = {
  maxInputBytes: 200_000,
  maxElements: 3_000,
  maxDepth: 24,
  maxAttrChars: 40_000,
  /** Shapes needed for a real illustration (not an empty frame). */
  minShapes: 6,
  /** Output size in px. */
  size: 1024,
} as const;

const SHAPES = new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);

const ELEMENTS = new Set([
  "svg", "g", "defs",
  ...SHAPES,
  "linearGradient", "radialGradient", "stop",
  "clipPath", "mask",
  "filter", "feGaussianBlur", "feOffset", "feBlend", "feMerge", "feMergeNode", "feColorMatrix", "feFlood", "feComposite", "feDropShadow",
]);

const ATTRIBUTES = new Set([
  "id", "d", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "fr",
  "width", "height", "points", "viewBox", "transform", "pathLength",
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "stroke-dasharray", "stroke-dashoffset", "stroke-miterlimit", "stroke-opacity", "opacity",
  "clip-path", "clip-rule", "mask", "filter",
  "offset", "stop-color", "stop-opacity",
  "gradientUnits", "gradientTransform", "spreadMethod",
  "clipPathUnits", "maskUnits", "maskContentUnits", "filterUnits", "primitiveUnits",
  "stdDeviation", "dx", "dy", "in", "in2", "result", "mode", "values", "type", "operator",
  "k1", "k2", "k3", "k4", "flood-color", "flood-opacity", "preserveAspectRatio",
]);

/** Root attributes the output sets itself. */
const ROOT_FIXED = new Set(["width", "height", "viewBox", "preserveAspectRatio"]);

const VALUE = /^[A-Za-z0-9#.,%()\s+\-_]*$/;
const URL_REF = /url\(\s*#[A-Za-z_][A-Za-z0-9_-]*\s*\)/g;
const ID = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const VIEWBOX = /^\s*-?\d+(\.\d+)?([\s,]+-?\d+(\.\d+)?){3}\s*$/;

export class SvgRejected extends Error {
  constructor(readonly reason: string) {
    super(`svg rejected: ${reason}`);
  }
}

export interface SanitizedSvg {
  svg: string;
  elements: number;
  shapes: number;
  /** Elements or attributes left out, for the log. */
  dropped: number;
}

type Node = Record<string, unknown>;

const BASIC_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Decodes the five XML entities and numeric references; anything else is rejected. */
function decode(value: string): string {
  return value.replace(/&(#x[0-9A-Fa-f]{1,6}|#\d{1,7}|[A-Za-z]+);?/g, (_, ref: string) => {
    if (ref.startsWith("#x")) return String.fromCodePoint(parseInt(ref.slice(2), 16));
    if (ref.startsWith("#")) return String.fromCodePoint(parseInt(ref.slice(1), 10));
    const e = BASIC_ENTITIES[ref];
    if (e === undefined) throw new SvgRejected("entity");
    return e;
  });
}

function escapeAttr(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A clean attribute value, or null to drop the attribute. */
function cleanValue(name: string, raw: string): string | null {
  const v = decode(raw).trim();
  if (v.length > SVG_LIMITS.maxAttrChars) return null;
  if (name === "id") return ID.test(v) ? v : null;
  const withoutRefs = v.replace(URL_REF, "");
  if (/url\s*\(/i.test(withoutRefs)) return null;
  if (!VALUE.test(withoutRefs)) return null;
  // No scheme-like text anywhere ("javascript", "data", "file").
  if (/(javascript|data|file|https?)\s*:/i.test(v)) return null;
  return v.replace(/\s+/g, " ");
}

/**
 * Sanitises an SVG written by the model.
 *
 * @param input The model's SVG text.
 * @return The rebuilt SVG and counts.
 * @throws {@link SvgRejected} when the input is too big, not an SVG, uses
 *   DOCTYPE, entities, processing instructions or CDATA, or has too few
 *   shapes after cleaning.
 */
export function sanitizeSvg(input: string): SanitizedSvg {
  if (Buffer.byteLength(input, "utf8") > SVG_LIMITS.maxInputBytes) throw new SvgRejected("too-large");
  let text = input.trim();
  // Models sometimes wrap the SVG in a code fence.
  text = text.replace(/^```(?:svg|xml)?\s*/i, "").replace(/\s*```$/, "");
  text = text.replace(/^<\?xml[^?]*\?>\s*/i, "");
  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[|<\?/i.test(text)) throw new SvgRejected("markup");
  if (!/^<svg[\s>]/.test(text)) throw new SvgRejected("not-svg");

  // The parser is lenient about unclosed tags; validate the structure first.
  if (XMLValidator.validate(text, { allowBooleanAttributes: false }) !== true) throw new SvgRejected("parse");
  let tree: Node[];
  try {
    tree = new XMLParser({
      preserveOrder: true,
      ignoreAttributes: false,
      attributeNamePrefix: "",
      processEntities: false,
      htmlEntities: false,
      allowBooleanAttributes: false,
      ignoreDeclaration: true,
      ignorePiTags: true,
      commentPropName: "#comment",
      parseAttributeValue: false,
      parseTagValue: false,
      trimValues: true,
    }).parse(text) as Node[];
  } catch {
    throw new SvgRejected("parse");
  }
  const roots = tree.filter((n) => !("#comment" in n) && !("#text" in n));
  if (roots.length !== 1 || !("svg" in roots[0])) throw new SvgRejected("not-svg");

  let elements = 0;
  let shapes = 0;
  let dropped = 0;

  const attrsOf = (node: Node, root: boolean): string => {
    const raw = (node[":@"] ?? {}) as Record<string, unknown>;
    let out = "";
    for (const [name, value] of Object.entries(raw)) {
      if (root && (ROOT_FIXED.has(name) || name === "xmlns" || name.startsWith("xmlns:"))) continue;
      if (!ATTRIBUTES.has(name) || typeof value !== "string") {
        dropped++;
        continue;
      }
      const clean = cleanValue(name, value);
      if (clean === null) {
        dropped++;
        continue;
      }
      out += ` ${name}="${escapeAttr(clean)}"`;
    }
    return out;
  };

  const render = (nodes: Node[], depth: number): string => {
    let out = "";
    for (const node of nodes) {
      if ("#text" in node || "#comment" in node) continue;
      const tag = Object.keys(node).find((k) => k !== ":@");
      if (!tag) continue;
      if (!ELEMENTS.has(tag) || tag === "svg" || depth > SVG_LIMITS.maxDepth) {
        dropped++;
        continue;
      }
      if (++elements > SVG_LIMITS.maxElements) throw new SvgRejected("too-many-elements");
      if (SHAPES.has(tag)) shapes++;
      const children = Array.isArray(node[tag]) ? (node[tag] as Node[]) : [];
      const inner = render(children, depth + 1);
      const attrs = attrsOf(node, false);
      out += inner ? `<${tag}${attrs}>${inner}</${tag}>` : `<${tag}${attrs}/>`;
    }
    return out;
  };

  const root = roots[0];
  const rootAttrs = (root[":@"] ?? {}) as Record<string, unknown>;
  const viewBox = typeof rootAttrs.viewBox === "string" && VIEWBOX.test(rootAttrs.viewBox)
    ? rootAttrs.viewBox.trim().replace(/[\s,]+/g, " ")
    : `0 0 ${SVG_LIMITS.size} ${SVG_LIMITS.size}`;
  const body = render(Array.isArray(root.svg) ? (root.svg as Node[]) : [], 1);
  if (shapes < SVG_LIMITS.minShapes) throw new SvgRejected("too-simple");

  const size = SVG_LIMITS.size;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid meet"${attrsOf(root, true)}>` +
    body +
    "</svg>";
  return { svg, elements, shapes, dropped };
}
