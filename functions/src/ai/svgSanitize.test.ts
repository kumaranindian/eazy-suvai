import sharp from "sharp";

import { sanitizeSvg, SvgRejected, SVG_LIMITS } from "./svgSanitize";

const shapes = Array.from({ length: 6 }, (_, n) => `<circle cx="${100 + n * 50}" cy="500" r="40" fill="#C0392B"/>`).join("");
const wrap = (inner: string, attrs = 'viewBox="0 0 1024 1024"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}${shapes}</svg>`;

function reason(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof SvgRejected) return e.reason;
    throw e;
  }
  return "accepted";
}

describe("sanitizeSvg", () => {
  it("keeps shapes, gradients and filters and fixes the size", () => {
    const out = sanitizeSvg(
      wrap(
        "<defs><radialGradient id=\"g1\" cx=\"50%\" cy=\"50%\" r=\"50%\"><stop offset=\"0\" stop-color=\"#fff\"/><stop offset=\"1\" stop-color=\"#e67e22\"/></radialGradient>" +
          "<filter id=\"s\"><feGaussianBlur stdDeviation=\"8\"/></filter></defs>" +
          "<g transform=\"translate(10 20) rotate(5)\"><ellipse cx=\"512\" cy=\"600\" rx=\"400\" ry=\"120\" fill=\"url(#g1)\" filter=\"url(#s)\"/></g>",
        'viewBox="0 0 512 512" width="20" height="20"',
      ),
    );
    expect(out.svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 512 512" width="1024" height="1024"/);
    expect(out.svg).toContain('fill="url(#g1)"');
    expect(out.svg).toContain("<feGaussianBlur");
    expect(out.shapes).toBe(7);
  });

  it.each([
    ["script", "<script>alert(1)</script>"],
    ["foreignObject", "<foreignObject><div xmlns=\"http://www.w3.org/1999/xhtml\">x</div></foreignObject>"],
    ["image", "<image href=\"https://evil.example/a.png\" width=\"10\" height=\"10\"/>"],
    ["use", "<use href=\"file:///etc/passwd#x\"/>"],
    ["style", "<style>@import url(https://evil.example/x.css);</style>"],
    ["a", "<a href=\"javascript:alert(1)\"><rect width=\"1\" height=\"1\"/></a>"],
    ["text", "<text x=\"1\" y=\"1\">Best in town</text>"],
    ["animate", "<animate attributeName=\"href\" to=\"javascript:alert(1)\"/>"],
  ])("drops <%s> with its children", (tag, inner) => {
    const out = sanitizeSvg(wrap(inner));
    expect(out.svg).not.toContain(`<${tag}`);
    expect(out.svg).not.toMatch(/javascript|evil|passwd|alert|Best in town/);
    expect(out.dropped).toBeGreaterThan(0);
  });

  it.each([
    ["onload", "<rect width=\"10\" height=\"10\" onload=\"alert(1)\"/>"],
    ["xlink:href", "<rect width=\"10\" height=\"10\" xlink:href=\"https://evil.example\"/>"],
    ["href", "<path d=\"M0 0\" href=\"#x\"/>"],
    ["style", "<rect width=\"10\" height=\"10\" style=\"fill:url(https://evil.example/a)\"/>"],
    ["external url", "<rect width=\"10\" height=\"10\" fill=\"url(https://evil.example/a#b)\"/>"],
    ["javascript value", "<rect width=\"10\" height=\"10\" fill=\"javascript:alert(1)\"/>"],
    ["data value", "<rect width=\"10\" height=\"10\" mask=\"url(data:image/svg+xml;base64,AAA)\"/>"],
    ["bad id", "<rect id=\"a b<\" width=\"10\" height=\"10\"/>"],
  ])("drops a dangerous attribute (%s)", (_name, inner) => {
    const out = sanitizeSvg(wrap(inner));
    expect(out.svg).not.toMatch(/onload|href|style=|evil|javascript|data:|a b/);
  });

  it.each([
    ["doctype", `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg>${shapes}</svg>`, "markup"],
    ["entity use", wrap("<rect width=\"&x;\" height=\"1\"/>"), "entity"],
    ["cdata", wrap("<![CDATA[<script>alert(1)</script>]]>"), "markup"],
    ["pi", wrap("<?xml-stylesheet href=\"https://evil.example/a.css\"?>"), "markup"],
    ["html", `<html><body>${shapes}</body></html>`, "not-svg"],
    ["two roots", `<svg>${shapes}</svg><svg/>`, "not-svg"],
    ["empty", "<svg xmlns=\"http://www.w3.org/2000/svg\"><rect width=\"1\" height=\"1\"/></svg>", "too-simple"],
    ["broken", "<svg><g><circle r=\"1\"></svg>", "parse"],
  ])("rejects %s", (_name, svg, why) => {
    expect(reason(() => sanitizeSvg(svg))).toBe(why);
  });

  it("rejects input over the size limit", () => {
    expect(reason(() => sanitizeSvg(wrap(`<path d="${"M0 0 ".repeat(SVG_LIMITS.maxInputBytes / 4)}"/>`)))).toBe("too-large");
  });

  it("rejects too many elements", () => {
    expect(reason(() => sanitizeSvg(wrap(`<g>${"<rect width='1' height='1'/>".repeat(SVG_LIMITS.maxElements + 1)}</g>`)))).toBe("too-many-elements");
  });

  it("accepts a code fence and the XML declaration and decodes basic entities", () => {
    const out = sanitizeSvg("```svg\n<?xml version=\"1.0\"?>" + wrap("<path id=\"p\" d=\"M 0 0 L 10 10\" fill=\"#a&#48;0000\"/>") + "\n```");
    expect(out.svg).toContain('fill="#a00000"');
  });

  it("rasterises to a 1024 px PNG", async () => {
    const out = sanitizeSvg(wrap("<rect width=\"1024\" height=\"1024\" fill=\"#fdf6e3\"/>"));
    const png = await sharp(Buffer.from(out.svg)).png().toBuffer();
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1024, 1024, "png"]);
  });
});
