# PDF extraction

Users can upload PDFs, wait for text extraction and download the original bytes.

## Sub-features

- `queue` checks concurrent imports and extraction attempts.
- `download` checks the original file content.

## How to get to it (user POV)

Upload to `POST /api/v1/pdfs`, check the document status and fetch the PDF content.

## Driving it with just

Preconditions: Use the locked Python dependencies and a free port 8896.

- **Upload.** Run `just verify-api-reliability`. Check `pdf_queue` in
  `api-reliability.json` for six ready documents and one attempt per PDF.
- **Download.** Require the same command to exit successfully. It compares
  each download with the uploaded bytes and checks the extraction rows.

## Gotchas

An accepted upload alone does not prove extraction. Keep failures from the
other reliability checks visible if they prevent reaching the PDF journey.
