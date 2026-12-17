import type { Request } from "express";
import { asyncHandler } from "../../middleware/error";
import { parseSingleMultipartUpload } from "./multipart";

export async function readUploadForm(req: Request) {
  const upload = await parseSingleMultipartUpload(req, {
    maxBytes: 16 * 1024 * 1024,
  });
  const form = new FormData();
  for (const [key, value] of Object.entries(upload.fields))
    form.set(key, value);
  form.set(
    "file",
    new Blob([new Uint8Array(upload.buffer)], { type: upload.mimeType }),
    upload.filename,
  );
  return form;
}

export function portalHandler<P extends Record<string, string>>(
  handler: (
    req: Request,
    context: { params: Promise<P> },
  ) => Promise<Response | { _status: number }>,
) {
  return asyncHandler(async (req, res) => {
    const result = await handler(req, {
      params: Promise.resolve(req.params as P),
    });
    if (result instanceof Response) {
      result.headers.forEach((value, key) => res.set(key, value));
      return res
        .status(result.status)
        .send(Buffer.from(await result.arrayBuffer()));
    }
    const { _status, ...body } = result;
    return res.status(_status).json(body);
  });
}
