import { NextResponse } from 'next/server';
import { GET as listDrafts, PUT as saveDraft } from '../route';
import { isTrustedRequestOrigin } from '@/lib/offline-origin';

export const dynamic = 'force-dynamic';

const maximumRequestBytes = 5 * 1024 * 1024;
const maximumDraftsPerRequest = 100;

export async function POST(request: Request) {
  if (!isTrustedRequestOrigin(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maximumRequestBytes) {
    return NextResponse.json({ error: 'Offline draft batch is too large.' }, { status: 413 });
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: 'Invalid offline draft batch.' }, { status: 400 });
  }
  if (
    !body ||
    typeof body !== 'object' ||
    !('drafts' in body) ||
    !Array.isArray(body.drafts) ||
    body.drafts.length > maximumDraftsPerRequest
  ) {
    return NextResponse.json({ error: 'Invalid offline draft batch.' }, { status: 400 });
  }

  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  const savedDrafts = [];

  for (const draft of body.drafts) {
    const response = await saveDraft(new Request(request.url, {
      method: 'PUT',
      headers,
      body: JSON.stringify(draft),
    }));
    const result = await response.json() as { success?: boolean; draft?: unknown; error?: string };
    if (!response.ok || !result.success || !result.draft) {
      return NextResponse.json(
        {
          error: result.error || `Offline draft synchronization failed (${response.status}).`,
          savedDrafts,
        },
        { status: response.status, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    savedDrafts.push(result.draft);
  }

  const latest = await listDrafts();
  const latestData = await latest.json() as { conflicts?: unknown[] };
  return NextResponse.json(
    { success: true, savedDrafts, conflicts: latestData.conflicts || [] },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
