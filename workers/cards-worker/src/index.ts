import crypto from 'node:crypto';
import express from 'express';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';
import {
  BOARD_NAME,
  CardGenerationJobPayloadV1,
  EXAM_TITLE,
  QUEUES,
  SHIFTS,
  buildServiceUrl,
} from '@pariksha/contracts';
import { ServiceTelemetry } from '@pariksha/tracing';
import { createBrokerClient, createObjectStoreClient, getInternalServiceSecret } from '@pariksha/infra';

const PORT = Number(process.env.CARDS_WORKER_PORT || 4006);
const getAllocationUrl = () => process.env.ALLOCATION_URL || 'http://127.0.0.1:4002';
const STEP_DELAY_MS = Number(process.env.CARDS_WORKER_STEP_DELAY_MS || 40);
const WORKER_ID = process.env.WORKER_ID || `cards-worker-${process.pid}`;

const telemetry = new ServiceTelemetry(WORKER_ID);
const broker = createBrokerClient();
await broker.assertTopology().catch(() => undefined);
const objectStore = createObjectStoreClient();

let jobsProcessed = 0;

async function generateAdmitCardPdf(
  job: ReturnType<typeof CardGenerationJobPayloadV1.parse>,
  photoBytes: Buffer | null
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([595, 842]); // A4
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const ink = rgb(0.11, 0.11, 0.12);
  const muted = rgb(0.35, 0.35, 0.38);
  const navy = rgb(0, 0.4, 0.8);

  page.drawText(BOARD_NAME.toUpperCase(), { x: 48, y: 780, size: 15, font: fontBold, color: navy });
  page.drawText(EXAM_TITLE, { x: 48, y: 760, size: 11, font: fontReg, color: muted });
  page.drawText('OFFICIAL ADMIT CARD', { x: 48, y: 730, size: 18, font: fontBold, color: ink });

  // Candidate Photograph box (top-right, embeds real PNG/JPEG bytes from object storage when provided)
  let photoEmbedded = false;
  if (photoBytes && photoBytes.length >= 4) {
    const isPng = photoBytes[0] === 0x89 && photoBytes[1] === 0x50 && photoBytes[2] === 0x4e && photoBytes[3] === 0x47;
    const isJpg = photoBytes[0] === 0xff && photoBytes[1] === 0xd8;
    try {
      if (isPng) {
        const img = await pdfDoc.embedPng(photoBytes);
        page.drawImage(img, { x: 415, y: 690, width: 120, height: 120 });
        photoEmbedded = true;
      } else if (isJpg) {
        const img = await pdfDoc.embedJpg(photoBytes);
        page.drawImage(img, { x: 415, y: 690, width: 120, height: 120 });
        photoEmbedded = true;
      }
    } catch {
      photoEmbedded = false;
    }
  }
  if (!photoEmbedded) {
    page.drawRectangle({ x: 415, y: 695, width: 120, height: 110, borderColor: navy, borderWidth: 1, color: rgb(0.96, 0.97, 0.98) });
    page.drawText('CANDIDATE PHOTO', { x: 428, y: 760, size: 9, font: fontBold, color: navy });
    page.drawText(job.candidateId, { x: 432, y: 742, size: 9, font: fontReg, color: ink });
    page.drawText(`Photo v${job.photoVersion}`, { x: 446, y: 724, size: 9, font: fontReg, color: muted });
  }

  const shiftMeta = SHIFTS.find((s) => s.shiftId === job.shiftId);
  const lines: Array<[string, string]> = [
    ['Candidate ID', job.candidateId],
    ['Candidate Name', job.fullName],
    ['Exam Centre', `${job.centreName} (${job.centreId})`],
    ['District', job.district],
    ['Shift & Timing', `${shiftMeta?.name || job.shiftId} (${shiftMeta?.examDate || ''} ${shiftMeta?.startTimeIst || ''})`],
    ['Seat & Floor', `${job.seatLabel} (Floor ${job.floor})`],
    ['Scribe Support', job.scribeAllocated ? 'Approved & Allotted' : 'Not Required'],
    ['Photo Version', `v${job.photoVersion}`],
    ['Assignment Version', `v${job.assignmentVersion}`],
    ['Issuance Version', `v${job.issuanceVersion}`],
    ['Verification Ref', job.qrToken],
  ];

  let y = 685;
  for (const [label, val] of lines) {
    page.drawText(`${label}:`, { x: 48, y, size: 11, font: fontBold, color: muted });
    page.drawText(val, { x: 185, y, size: 11, font: fontReg, color: ink });
    y -= 26;
  }

  // Embed opaque QR code (contains only opaque qrToken, never personal fields)
  const qrPng = await QRCode.toBuffer(job.qrToken, { width: 150, margin: 1 });
  const qrImage = await pdfDoc.embedPng(qrPng);
  page.drawImage(qrImage, { x: 410, y: 525, width: 130, height: 130 });
  page.drawText('Scan to verify current validity', { x: 405, y: 508, size: 9, font: fontReg, color: muted });

  page.drawText('Note: Superseded cards become invalid on server verification.', {
    x: 48,
    y: 120,
    size: 10,
    font: fontReg,
    color: muted,
  });

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

async function handleCardJob(envelope: { correlationId: string; payload: Record<string, unknown> }) {
  const job = CardGenerationJobPayloadV1.parse(envelope.payload);
  if (STEP_DELAY_MS > 0) {
    await new Promise((r) => setTimeout(r, STEP_DELAY_MS));
  }

  let photoBytes: Buffer | null = null;
  if (job.photoObjectKey) {
    const obj = await objectStore.getObject(job.photoObjectKey).catch(() => null);
    photoBytes = obj?.body || null;
  }

  const pdfBytes = await generateAdmitCardPdf(job, photoBytes);
  const pdfKey = `cards/${job.candidateId}/a${job.assignmentVersion}_p${job.photoVersion}_i${job.issuanceVersion}.pdf`;
  const stored = await objectStore.putObject(pdfKey, pdfBytes, 'application/pdf');
  const sha256 = crypto.createHash('sha256').update(pdfBytes).digest('hex');

  const commitRes = await fetch(buildServiceUrl(getAllocationUrl(), '/internal/cards/commit'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': envelope.correlationId,
      'x-internal-service-key': getInternalServiceSecret(),
    },
    body: JSON.stringify({
      jobId: job.jobId,
      candidateId: job.candidateId,
      assignmentVersion: job.assignmentVersion,
      photoVersion: job.photoVersion,
      pdfObjectKey: stored.key,
      pdfSha256: sha256,
    }),
  });

  if (!commitRes.ok) {
    throw new Error(`Card commit failed (${commitRes.status})`);
  }
  jobsProcessed += 1;
  telemetry.inc(job.urgent ? 'cards.urgent_processed' : 'cards.normal_processed');
  telemetry.log('info', envelope.correlationId, `Processed card job ${job.jobId}`, {
    candidateId: job.candidateId,
    urgent: job.urgent,
  });
}

// Separate consumers for urgent reissue queue vs standard bulk generation queue
if (!process.env.VERCEL) {
  await broker.consume(
    QUEUES.CARDS_REISSUE_URGENT,
    async (msg) => {
      await handleCardJob(msg.envelope);
    },
    { prefetch: 4, consumerId: `${WORKER_ID}-urgent`, maxRetries: 5, retryDelayMs: 300 }
  );

  await broker.consume(
    QUEUES.CARDS_GENERATE,
    async (msg) => {
      await handleCardJob(msg.envelope);
    },
    { prefetch: 2, consumerId: `${WORKER_ID}-normal`, maxRetries: 5, retryDelayMs: 300 }
  );
}

const app: express.Express = express();
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    worker: WORKER_ID,
    jobsProcessed,
    counters: telemetry.getCounters(),
  });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    process.stdout.write(`${WORKER_ID} listening on http://127.0.0.1:${PORT}\n`);
  });
}

export default app;
