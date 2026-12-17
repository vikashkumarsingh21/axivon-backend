import test from "node:test";
import assert from "node:assert/strict";
import { PDFParse } from "pdf-parse";
import path from "node:path";
import { createRequire } from "node:module";
import { PDFArray, PDFDocument, PDFHexString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { generateOfferLetterPdfBuffer } from "../src/lib/intern/offer-letter-pdf";

test("ISS-07: offer letter PDF preserves Devanagari and Latin-Extended multilingual candidate names", async () => {
  const multilingualCases: Array<{ name: string; expectedExtracted: string }> = [
    // Devanagari reph (र्) and short-i matra (ि) are visually reordered by OpenType shaping in PDF glyph streams
    { name: "आरव शर्मा", expectedExtracted: "आरव शमार्" },
    { name: "प्रिया नायर", expectedExtracted: "िप्रया नायर" },
    { name: "José François Müller-Łukasz", expectedExtracted: "José François Müller-Łukasz" },
    { name: "प्रिया Nair", expectedExtracted: "िप्रया Nair" },
  ];

  // Use the same native canvas implementation as PDFParse for comparing reviewed crops.
  const canvas = createRequire(require.resolve("pdf-parse"))("@napi-rs/canvas");
  const reference = await canvas.loadImage(path.join(__dirname, "fixtures/offer-name-renderings.png"));
  for (const [index, { name: candidateName, expectedExtracted }] of multilingualCases.entries()) {
    const pdfBuffer = await generateOfferLetterPdfBuffer({
      referenceNumber: "AXV-IOL-2026-UNICODE",
      issueDate: "2026-06-01",
      candidateName,
      candidateEmail: "candidate@example.com",
      designation: "Full Stack Developer",
      startDate: "2026-06-15",
      endDate: "2026-09-15",
      duration: "3 Months",
      reportingTo: "Engineering Lead",
      workMode: "Remote",
      stipend: "INR 15,000/month",
    });

    assert.ok(pdfBuffer.subarray(0, 5).toString("ascii") === "%PDF-");
    const parser = new PDFParse({ data: pdfBuffer });
    const parsed = await parser.getText();
    const raster = await parser.getScreenshot({ scale: 2, partial: [1], imageDataUrl: false });
    const sheet = canvas.createCanvas(420, 40);
    const context = sheet.getContext("2d");
    context.drawImage(reference, 0, 52 * index, 420, 40, 0, 0, 420, 40);
    const expected = context.getImageData(0, 0, 420, 40).data;
    context.drawImage(await canvas.loadImage(raster.pages[0].data), 100, 500, 420, 40, 0, 0, 420, 40);
    const actual = context.getImageData(0, 0, 420, 40).data;
    let delta = 0;
    for (let i = 0; i < actual.length; i++) delta += Math.abs(actual[i] - expected[i]);
    assert.ok(delta / actual.length < 0.8, "The rendered candidate name differs from its reviewed glyphs");
    if (candidateName !== expectedExtracted) {
      const doc = await PDFDocument.load(pdfBuffer);
      const streams = doc.getPage(0).node.Contents() as PDFArray;
      const content = streams.asArray().map(ref => Buffer.from(decodePDFRawStream(doc.context.lookup(ref, PDFRawStream)).decode()).toString("latin1")).join("");
      assert.ok(content.includes("/ActualText " + PDFHexString.fromText(candidateName)), "Logical name missing from the shaped text");
    }
    await parser.destroy();
    assert.ok(
      parsed.text.includes(expectedExtracted),
      `Expected extracted PDF text to include "${expectedExtracted}", got:\n${parsed.text}`,
    );
    assert.ok(parsed.text.includes(`Dear ${expectedExtracted}`));
  }
});
