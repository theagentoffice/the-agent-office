/**
 * Turns the service worker's log and the tester's pins, boxes and notes into a
 * sealed report under the 5 MB cap, and uploads it.
 */

import {
  newLock,
  REPORT_BYTES,
  REPORT_VERSION,
  reportLink,
  scrubCall,
  scrubHtml,
  scrubText,
  scrubUrl,
  sealReport,
  type Item,
  type Report,
  type Step,
} from '../../../server/src/bug-report-format.js';

export interface ReportInput {
  steps: Step[];
  items: Item[];
  mode: Report['mode'];
  signedIn: boolean;
  userAgent: string;
  now: number;
}

/** Every address with its secret-looking query values hidden. */
function scrubStep(step: Step): Step {
  switch (step.kind) {
    case 'left':
    case 'returned':
      return step;
    case 'call':
      return { ...step, url: scrubUrl(step.url), call: scrubCall(step.call) };
    case 'console':
      return { ...step, url: scrubUrl(step.url), text: scrubText(step.text) };
    default:
      return { ...step, url: scrubUrl(step.url) };
  }
}

export function buildReport(input: ReportInput): Report {
  return {
    version: REPORT_VERSION,
    createdAt: input.now,
    mode: input.mode,
    signedIn: input.signedIn,
    userAgent: input.userAgent,
    steps: input.steps.map(scrubStep).sort((a, b) => a.at - b.at),
    items: input.items.map(scrubItem).sort((a, b) => a.at - b.at),
  };
}

/** A pinned element's HTML and text can hold what a field was given, so they are scrubbed too. */
function scrubItem(item: Item): Item {
  const url = scrubUrl(item.url);
  if (item.kind !== 'pin') return { ...item, url };
  return { ...item, url, element: { ...item.element, html: scrubHtml(item.element.html), text: scrubText(item.element.text) } };
}

/** The steps' screenshots, oldest first: the first thing given up to fit the cap. */
function dropOldestShot(report: Report): boolean {
  const i = report.steps.findIndex((s) => 'shot' in s && !!s.shot);
  if (i === -1) return false;
  report.steps[i] = { ...report.steps[i]!, shot: undefined } as Step;
  return true;
}

/** Response bodies, biggest first, once there are no step screenshots left to drop. */
function dropBiggestBody(report: Report): boolean {
  let best = -1;
  let size = 0;
  report.steps.forEach((s, i) => {
    if (s.kind === 'call' && (s.call.responseBody?.length ?? 0) > size) {
      best = i;
      size = s.call.responseBody!.length;
    }
  });
  if (best === -1) return false;
  const s = report.steps[best] as Extract<Step, { kind: 'call' }>;
  report.steps[best] = { ...s, call: { ...s.call, responseBody: null } };
  return true;
}

/**
 * Seals the report with the password, giving up step screenshots and then
 * response bodies until it fits in 5 MB. The tester's own pins and notes are
 * never cut. The password is stretched once, however many tries it takes.
 */
export async function sealToFit(report: Report, password: string, limit = REPORT_BYTES): Promise<{ bytes: Uint8Array; key: string; report: Report }> {
  const working: Report = { ...report, steps: [...report.steps] };
  const lock = await newLock(password);
  for (;;) {
    const sealed = await sealReport(working, lock);
    if (sealed.bytes.length <= limit) return { ...sealed, report: working };
    // Several at a time, since each seal is a full gzip and encrypt.
    let dropped = false;
    for (let n = 0; n < 4; n++) dropped = dropOldestShot(working) || dropBiggestBody(working) || dropped;
    if (!dropped) throw new Error('The report is over 5 MB even without its screenshots. Remove a design image and try again.');
  }
}

export interface Uploaded {
  id: string;
  link: string;
  expiresAt: string;
}

/**
 * Uploads the ciphertext as the signed-in user, with the access token the
 * office lent for it, and builds the link, whose #fragment is the only copy of the key.
 */
export async function uploadReport(api: string, apikey: string, accessToken: string, sealed: { bytes: Uint8Array; key: string; report: Report }): Promise<Uploaded> {
  const counts = (kind: Item['kind']) => String(sealed.report.items.filter((i) => i.kind === kind).length);
  const res = await fetch(api, {
    method: 'POST',
    headers: {
      apikey,
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/octet-stream',
      'x-report-mode': sealed.report.mode,
      'x-report-counts': [counts('pin'), counts('box'), counts('note')].join(','),
    },
    body: sealed.bytes as BodyInit,
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; expiresAt?: string; error?: string };
  if (!res.ok || !body.id) throw new Error(body.error ?? `The upload failed (${res.status}).`);
  return { id: body.id, link: reportLink(body.id, sealed.key), expiresAt: body.expiresAt ?? '' };
}
