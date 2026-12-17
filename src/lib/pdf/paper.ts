import "regenerator-runtime/runtime";
import fs from "node:fs";
import path from "node:path";
import { PDFDocument, PDFRawStream, PDFFont, PDFPage, PDFOperator, PDFOperatorNames, PDFName, PDFHexString, endMarkedContent, RGB, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { COMPANY_LEGAL } from "../../config/companyLegal";
import { CONTACT_CONFIG } from "../../config/contact";


const DEVANAGARI_RUN_RE = /([\u0900-\u097F\uA8E0-\uA8FF]+(?:\s+[\u0900-\u097F\uA8E0-\uA8FF]+)*)/g;

let cachedFonts: {
  regular: Uint8Array;
  bold: Uint8Array;
  devanagari: Uint8Array;
} | null = null;

export function registerOfferFonts(regular: ArrayBuffer, bold: ArrayBuffer, devanagari: ArrayBuffer) {
  cachedFonts = { regular: new Uint8Array(regular), bold: new Uint8Array(bold), devanagari: new Uint8Array(devanagari) };
}

function loadFontBytes(): { regular: Uint8Array; bold: Uint8Array; devanagari: Uint8Array } {
  if (cachedFonts) return cachedFonts;
  const readFont = (fileName: string): Uint8Array => {
    const directPath = path.join(__dirname, "../intern/fonts", fileName);
    if (fs.existsSync(directPath)) {
      return fs.readFileSync(directPath);
    }
    const fallbackPath = path.resolve(process.cwd(), "src/lib/intern/fonts", fileName);
    return fs.readFileSync(fallbackPath);
  };
  cachedFonts = {
    regular: readFont("NotoSans-Regular.ttf"),
    bold: readFont("NotoSans-Bold.ttf"),
    devanagari: readFont("NotoSansDevanagari-Regular.ttf"),
  };
  return cachedFonts;
}

function sanitizeControlChars(text: string): string {
  // Strip only ASCII control characters while preserving all valid Unicode codepoints.
  return (text || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ");
}

interface Marks {
  logo: Uint8Array;
  seal: Uint8Array;
  signature: Uint8Array;
}

let marks: Marks | undefined;

export function registerMarks(logo: ArrayBuffer, seal: ArrayBuffer, signature: ArrayBuffer) {
  marks = { logo: new Uint8Array(logo), seal: new Uint8Array(seal), signature: new Uint8Array(signature) };
}

function loadMarks(): Marks {
  if (marks) return marks;
  const local = path.join(__dirname, "assets");
  const directory = fs.existsSync(local) ? local : path.resolve(process.cwd(), "src/lib/pdf/assets");
  marks = {
    logo: fs.readFileSync(path.join(directory, "logo.png")),
    seal: fs.readFileSync(path.join(directory, "seal.jpg")),
    signature: fs.readFileSync(path.join(directory, "signature.jpg")),
  };
  return marks;
}

function drawUnicodeText(
  page: PDFPage,
  x: number,
  y: number,
  text: string,
  size: number,
  color: RGB,
  primaryFont: PDFFont,
  devanagariFont: PDFFont,
) {
  const clean = sanitizeControlChars(text);
  if (!clean) return;
  const shaped = /[\u0900-\u097F\uA8E0-\uA8FF]/.test(clean);
  if (shaped) {
    const logicalText = PDFHexString.fromText(clean).toString();
    page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence,
      [PDFName.of("Span"), `<< /ActualText ${logicalText} >>`]));
  }
  const parts = clean.split(DEVANAGARI_RUN_RE);
  let cursorX = x;
  for (const part of parts) {
    if (!part) continue;
    const isDevanagari = /[\u0900-\u097F\uA8E0-\uA8FF]/.test(part);
    const font = isDevanagari ? devanagariFont : primaryFont;
    page.drawText(part, {
      x: cursorX,
      y,
      size,
      font,
      color,
    });
    cursorX += font.widthOfTextAtSize(part, size);
  }
  if (shaped) page.pushOperators(endMarkedContent());
}


export const ink = rgb(0.13, 0.16, 0.15);
export const pine = rgb(0.06, 0.31, 0.23);
const muted = rgb(0.32, 0.36, 0.34);
const rule = rgb(0.78, 0.81, 0.78);
const margin = 52;
const width = 491;

export function displayDate(value?: string | null): string {
  if (!value) return "To be agreed";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleDateString("en-GB", {
    timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric",
  });
}

export async function createPaper(title: string, reference: string, issued: string) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(title);
  doc.setAuthor("Axivon Technologies");
  const fonts = loadFontBytes();
  const images = loadMarks();
  const [regular, bold, devanagari, logo, seal, signature] = await Promise.all([
    doc.embedFont(fonts.regular, { subset: true }),
    doc.embedFont(fonts.bold, { subset: true }),
    doc.embedFont(fonts.devanagari, { subset: true }),
    doc.embedPng(images.logo),
    doc.embedJpg(Uint8Array.from(images.seal)),
    doc.embedJpg(Uint8Array.from(images.signature)),
  ]);

  let page: PDFPage;
  let y = 0;
  function measure(value: string, size: number, font: PDFFont) {
    return value.split(DEVANAGARI_RUN_RE).reduce((sum, part, index) =>
      sum + (index % 2 ? devanagari : font).widthOfTextAtSize(part, size), 0);
  }

  function wrap(text: string, size: number, font: PDFFont, available = width) {
    const lines: string[] = [];
    for (const paragraph of sanitizeControlChars(text).trim().split(/\r?\n+/)) {
      let current = "";
      for (const word of paragraph.trim().split(/\s+/)) {
        const next = current ? current + " " + word : word;
        if (measure(next, size, font) <= available) {
          current = next;
          continue;
        }
        if (current) lines.push(current);
        current = word;
        if (measure(word, size, font) <= available) continue;
        current = "";
        for (const char of word) {
          if (measure(current + char, size, font) > available) {
            lines.push(current);
            current = "";
          }
          current += char;
        }
      }
      if (current) lines.push(current);
    }
    return lines;
  }

  function draw(value: string, x: number, baseline: number, size: number, font = regular, color = ink) {
    drawUnicodeText(page, x, baseline, value, size, color, font, devanagari);
  }

  function line(height: number, from = margin, to = margin + width) {
    page.drawLine({ start: { x: from, y: height }, end: { x: to, y: height }, thickness: 0.7, color: rule });
  }

  function newPage() {
    page = doc.addPage([595, 842]);
    page.drawImage(logo, { x: margin, y: 760, width: 41, height: 41 });
    draw("AXIVON", 103, 782, 18, bold, pine);
    draw("TECHNOLOGIES", 104, 766, 9, bold, muted);
    const registration = COMPANY_LEGAL.msmeUdyamNumber?.trim();
    const contact = [CONTACT_CONFIG.email + "   /   " + CONTACT_CONFIG.phoneDisplay, COMPANY_LEGAL.website];
    if (registration) contact.push("Udyam   " + registration);
    contact.forEach((value, i) => draw(value, 543 - measure(value, 9, regular), 792 - i * 13, 9, regular, muted));
    line(745);
    y = 721;
    const refLines = wrap(reference, 8.5, bold, 342);
    refLines.forEach((part, index) => draw(part, margin, y - index * 12, 8.5, bold, pine));
    const date = "Issued   " + displayDate(issued);
    draw(date, 543 - measure(date, 9, regular), y, 9, regular, muted);
    y -= Math.max(1, refLines.length) * 12 + 23;
    if (doc.getPageCount() > 1) {
      draw(title + "   /   continued", margin, y, 11, bold, muted);
      y -= 29;
    }
  }

  function reserve(height: number) {
    if (y - height < 66) newPage();
  }

  function text(value: string, size = 10.5, gap = 10, font = regular, color = ink) {
    const leading = Math.ceil(size * 1.46);
    for (const part of wrap(value, size, font)) {
      reserve(leading);
      draw(part, margin, y, size, font, color);
      y -= leading;
    }
    y -= gap;
  }

  function section(label: string, number?: string) {
    reserve(58);
    if (number) draw(number, margin, y, 10, bold, pine);
    draw(label, number ? 80 : margin, y, 13, bold);
    y -= 21;
  }

  function row(label: string, value: string) {
    const lines = wrap(value, 10.5, regular, width - 125);
    if (!lines.length) return;
    reserve(Math.min(lines.length, 10) * 16 + 10);
    line(y + 11);
    draw(label, margin, y - 6, 9.5, bold, pine);
    for (const part of lines) {
      reserve(16);
      draw(part, margin + 125, y - 6, 10.5);
      y -= 16;
    }
    y -= 7;
  }

  function summary(items: [string, string][]) {
    const column = width / items.length;
    const values = items.map(([, value]) => wrap(value, 12, bold, column - 20));
    const height = 41 + Math.max(...values.map(parts => parts.length)) * 17;
    reserve(height);
    page.drawRectangle({ x: margin, y: y - height + 12, width, height, color: rgb(0.936, 0.953, 0.933) });
    items.forEach(([label], i) => {
      const left = margin + column * i + 12;
      draw(label.toUpperCase(), left, y - 8, 8, bold, pine);
      values[i].forEach((part, j) => draw(part, left, y - 29 - j * 17, 12, bold));
    });
    y -= height + 16;
  }

  function sign(client?: { name: string; signedAt?: string | null }) {
    const signer = COMPANY_LEGAL.authorizedSignatory;
    const names = client ? wrap(client.name, 10, bold, 220) : [];
    reserve(127 + names.length * 14);
    line(y + 7);
    y -= 14;
    draw("FOR AXIVON TECHNOLOGIES", margin, y, 8.5, bold, pine);
    page.drawImage(signature, { x: margin, y: y - 62, width: 74, height: 57 });
    page.drawImage(seal, { x: 186, y: y - 90, width: 82, height: 82 });
    draw(signer.name, margin, y - 79, 11.5, bold);
    draw(signer.designation, margin, y - 95, 9.5, regular, muted);
    if (client) {
      draw("FOR THE CLIENT", 322, y, 8.5, bold, pine);
      if (client.signedAt) draw("Signed on " + displayDate(client.signedAt), 322, y - 44, 10, regular, pine);
      line(y - 61, 322, 543);
      names.forEach((part, i) => draw(part, 322, y - 79 - i * 14, 10, bold));
      draw(client.signedAt ? "Authorised signatory" : "Signature and date", 322, y - 81 - names.length * 14, 9, regular, muted);
    }
  }

  async function finish() {
    const pages = doc.getPages();
    pages.forEach((item, i) => {
      page = item;
      line(53);
      draw(title, margin, 33, 8.5, regular, muted);
      draw(`${i + 1}  /  ${pages.length}`, 508, 33, 9, bold, pine);
    });
    // The source scans have a grey paper background. Map that paper to white in print.
    await doc.flush();
    for (const [image, gain] of [[signature, 2.2], [seal, 1.12]] as const) {
      const stream = doc.context.lookup(image.ref);
      if (!(stream instanceof PDFRawStream)) throw new Error("Unable to embed the company marks.");
      stream.dict.set(PDFName.of("Decode"), doc.context.obj([0, gain, 0, gain, 0, gain]));
    }
    return Buffer.from(await doc.save());
  }

  newPage();
  return { text, section, row, summary, sign, reserve, newPage, finish, bold,
    space(points: number) { y -= points; } };
}
