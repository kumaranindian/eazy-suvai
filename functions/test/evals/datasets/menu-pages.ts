/**
 * Feature 3 eval fixtures: five menu "photos" made here, so their contents
 * are known exactly. SVG is rendered with sharp (photos) and text drawn with
 * pdf-lib (the PDF). Prices are printed as "Rs." because the standard PDF
 * fonts have no rupee sign.
 *
 * 1. tiffin-card: a clean printed card with veg marks, two sections.
 * 2. biryani-board: Half/Full columns (variants), red non-veg marks, the
 *    "photo" rotated 4°, blurred and noisy.
 * 3. gulf-grills: AED with decimals.
 * 4. starters-pdf: a two-page PDF; page 2 continues the section without a
 *    heading, then starts another.
 * 5. parking-notice: not a menu.
 *
 * Real photos: put `name.jpg|png|webp|pdf` and `name.expected.json` (an
 * {@link ExpectedMenu}) in `test/evals/menu-photos/`; the eval adds them.
 */
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import sharp from "sharp";

import type { ExpectedMenu } from "../graders";

export interface MenuFixture {
  expected: ExpectedMenu;
  files: Buffer[];
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function vegMark(x: number, y: number, veg: boolean): string {
  const c = veg ? "#0F7B0F" : "#8B2E16";
  const inner = veg ? `<circle cx="${x + 9}" cy="${y + 9}" r="4.5" fill="${c}"/>` : `<path d="M${x + 9} ${y + 3.5} L${x + 14.5} ${y + 14} H${x + 3.5} Z" fill="${c}"/>`;
  return `<rect x="${x}" y="${y}" width="18" height="18" fill="#fff" stroke="${c}" stroke-width="2"/>${inner}`;
}

interface Row {
  name: string;
  prices: string[];
  veg?: boolean;
  note?: string;
}

function card(title: string, sections: { heading: string; rows: Row[] }[], columns: string[] = []): string {
  const W = 1200;
  let y = 150;
  const parts: string[] = [
    `<rect width="${W}" height="100%" fill="#FBF6EC"/>`,
    `<text x="${W / 2}" y="90" font-family="Georgia, 'Times New Roman', serif" font-size="56" font-weight="bold" text-anchor="middle" fill="#3B2412">${esc(title)}</text>`,
  ];
  for (const [n, s] of sections.entries()) {
    y += n === 0 ? 40 : 90;
    parts.push(`<text x="80" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="38" font-weight="bold" fill="#8A3B12">${esc(s.heading)}</text>`);
    if (columns.length > 0) {
      columns.forEach((c, i) => parts.push(`<text x="${880 + i * 170}" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="28" font-weight="bold" text-anchor="end" fill="#8A3B12">${esc(c)}</text>`));
    }
    parts.push(`<line x1="80" y1="${y + 14}" x2="${W - 80}" y2="${y + 14}" stroke="#8A3B12" stroke-width="2"/>`);
    y += 30;
    for (const r of s.rows) {
      y += 58;
      if (r.veg !== undefined) parts.push(vegMark(80, y - 17, r.veg));
      parts.push(`<text x="112" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="32" fill="#222">${esc(r.name)}</text>`);
      r.prices.forEach((p, i) => {
        const x = columns.length > 0 ? 880 + i * 170 : W - 80;
        parts.push(`<text x="${x}" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="32" font-weight="bold" text-anchor="end" fill="#222">${esc(p)}</text>`);
      });
      if (r.note) {
        y += 34;
        parts.push(`<text x="112" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="24" font-style="italic" fill="#555">${esc(r.note)}</text>`);
      }
    }
  }
  const H = y + 120;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join("")}</svg>`;
}

async function photo(svg: string, rough = false): Promise<Buffer> {
  let img = sharp(Buffer.from(svg)).flatten({ background: "#FBF6EC" });
  if (!rough) return img.jpeg({ quality: 90 }).toBuffer();
  // A phone photo: slightly turned, soft, a little noise and uneven light.
  const base = await img.rotate(4, { background: "#6B5A45" }).blur(0.8).png().toBuffer();
  const meta = await sharp(base).metadata();
  const w = meta.width ?? 1200;
  const h = meta.height ?? 1600;
  const noise = await sharp({ create: { width: w, height: h, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 18 } } }).png().toBuffer();
  img = sharp(base).composite([{ input: noise, blend: "soft-light" }]).modulate({ brightness: 0.92 });
  return img.jpeg({ quality: 82 }).toBuffer();
}

async function pdf(pages: { heading?: string; rows: [string, string][] }[][]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const sections of pages) {
    const page = doc.addPage([595, 842]);
    let y = 780;
    page.drawText("ANNAPOORNA RESTAURANT", { x: 150, y, size: 22, font: bold, color: rgb(0.23, 0.14, 0.07) });
    y -= 50;
    for (const s of sections) {
      if (s.heading) {
        page.drawText(s.heading, { x: 60, y, size: 18, font: bold, color: rgb(0.54, 0.23, 0.07) });
        y -= 34;
      }
      for (const [name, price] of s.rows) {
        page.drawText(name, { x: 60, y, size: 14, font: regular });
        page.drawText(price, { x: 470, y, size: 14, font: bold });
        y -= 26;
      }
      y -= 16;
    }
  }
  return Buffer.from(await doc.save());
}

/** The five fixtures (rendered once per run). */
export async function menuFixtures(): Promise<MenuFixture[]> {
  const VEG = "vegetarian";
  const NON = "non-vegetarian";
  return [
    {
      expected: {
        id: "tiffin-card",
        currency: "INR",
        isMenu: true,
        dishes: [
          { name: "Idli (2 pcs)", priceMinor: 4000, category: "Tiffin", dietaryLabelId: VEG },
          { name: "Plain Dosa", priceMinor: 6000, category: "Tiffin", dietaryLabelId: VEG },
          { name: "Masala Dosa", priceMinor: 8000, category: "Tiffin", dietaryLabelId: VEG },
          { name: "Ven Pongal", priceMinor: 7000, category: "Tiffin", dietaryLabelId: VEG },
          { name: "Filter Coffee", priceMinor: 3000, category: "Beverages", dietaryLabelId: VEG },
          { name: "Masala Tea", priceMinor: 2500, category: "Beverages", dietaryLabelId: VEG },
        ],
      },
      files: [
        await photo(
          card("SARAVANA TIFFIN CENTRE", [
            {
              heading: "TIFFIN",
              rows: [
                { name: "Idli (2 pcs)", prices: ["Rs. 40"], veg: true },
                { name: "Plain Dosa", prices: ["Rs. 60"], veg: true },
                { name: "Masala Dosa", prices: ["Rs. 80"], veg: true, note: "with potato masala, sambar and chutney" },
                { name: "Ven Pongal", prices: ["Rs. 70"], veg: true },
              ],
            },
            {
              heading: "BEVERAGES",
              rows: [
                { name: "Filter Coffee", prices: ["Rs. 30"], veg: true },
                { name: "Masala Tea", prices: ["Rs. 25"], veg: true },
              ],
            },
          ]),
        ),
      ],
    },
    {
      expected: {
        id: "biryani-board",
        currency: "INR",
        isMenu: true,
        dishes: [
          { name: "Chicken Biryani (Half)", priceMinor: 18000, category: "Biryani", dietaryLabelId: NON },
          { name: "Chicken Biryani (Full)", priceMinor: 32000, category: "Biryani", dietaryLabelId: NON },
          { name: "Mutton Biryani (Half)", priceMinor: 22000, category: "Biryani", dietaryLabelId: NON },
          { name: "Mutton Biryani (Full)", priceMinor: 40000, category: "Biryani", dietaryLabelId: NON },
          { name: "Veg Biryani (Half)", priceMinor: 15000, category: "Biryani", dietaryLabelId: VEG },
          { name: "Veg Biryani (Full)", priceMinor: 26000, category: "Biryani", dietaryLabelId: VEG },
        ],
      },
      files: [
        await photo(
          card(
            "DINDIGUL BIRYANI HOUSE",
            [
              {
                heading: "BIRYANI",
                rows: [
                  { name: "Chicken Biryani", prices: ["180", "320"], veg: false },
                  { name: "Mutton Biryani", prices: ["220", "400"], veg: false },
                  { name: "Veg Biryani", prices: ["150", "260"], veg: true },
                ],
              },
            ],
            ["Half", "Full"],
          ),
          true,
        ),
      ],
    },
    {
      expected: {
        id: "gulf-grills",
        currency: "AED",
        isMenu: true,
        dishes: [
          { name: "Shish Tawook", priceMinor: 3250, category: "Grills" },
          { name: "Mixed Grill Platter", priceMinor: 5500, category: "Grills" },
          { name: "Lamb Kofta", priceMinor: 3800, category: "Grills" },
          { name: "Fattoush", priceMinor: 1800, category: "Salads" },
          { name: "Hummus", priceMinor: 1550, category: "Salads" },
        ],
      },
      files: [
        await photo(
          card("AL BAIT GRILLS", [
            {
              heading: "GRILLS",
              rows: [
                { name: "Shish Tawook", prices: ["AED 32.50"], note: "Chicken cubes, garlic sauce, fries" },
                { name: "Mixed Grill Platter", prices: ["AED 55.00"] },
                { name: "Lamb Kofta", prices: ["AED 38.00"] },
              ],
            },
            {
              heading: "SALADS",
              rows: [
                { name: "Fattoush", prices: ["AED 18.00"] },
                { name: "Hummus", prices: ["AED 15.50"] },
              ],
            },
          ]),
        ),
      ],
    },
    {
      expected: {
        id: "starters-pdf",
        currency: "INR",
        isMenu: true,
        dishes: [
          { name: "Gobi 65", priceMinor: 16000, category: "Starters" },
          { name: "Chilli Chicken", priceMinor: 22000, category: "Starters" },
          { name: "Paneer Tikka", priceMinor: 24000, category: "Starters" },
          { name: "Fish Fingers", priceMinor: 26000, category: "Starters" },
          { name: "Gulab Jamun", priceMinor: 6000, category: "Desserts" },
          { name: "Kulfi", priceMinor: 8000, category: "Desserts" },
        ],
      },
      files: [
        await pdf([
          [{ heading: "STARTERS", rows: [["Gobi 65", "Rs. 160"], ["Chilli Chicken", "Rs. 220"]] }],
          [
            { rows: [["Paneer Tikka", "Rs. 240"], ["Fish Fingers", "Rs. 260"]] },
            { heading: "DESSERTS", rows: [["Gulab Jamun", "Rs. 60"], ["Kulfi", "Rs. 80"]] },
          ],
        ]),
      ],
    },
    {
      expected: { id: "parking-notice", currency: "INR", isMenu: false, dishes: [] },
      files: [
        await photo(
          `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#FFF8D6"/>
<text x="600" y="260" font-family="Arial" font-size="72" font-weight="bold" text-anchor="middle" fill="#B00020">NOTICE</text>
<text x="600" y="400" font-family="Arial" font-size="44" text-anchor="middle" fill="#222">Parking for customers only.</text>
<text x="600" y="480" font-family="Arial" font-size="44" text-anchor="middle" fill="#222">Vehicles parked at owner's risk.</text>
<text x="600" y="600" font-family="Arial" font-size="32" text-anchor="middle" fill="#555">Open 7 am to 11 pm. Thank you.</text></svg>`,
        ),
      ],
    },
  ];
}
