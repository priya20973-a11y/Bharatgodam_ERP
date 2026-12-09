import { NextResponse } from 'next/server';
import { GET as listDrafts, PUT as saveDraft } from '../route';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!uuidPattern.test(id)) {
    return NextResponse.json({ error: 'Invalid offline draft ID.' }, { status: 400 });
  }

  const response = await listDrafts(request);
  if (!response.ok) return response;

  const result: unknown = await response.json();
  if (!result || typeof result !== 'object' || !('drafts' in result) || !Array.isArray(result.drafts)) {
    return NextResponse.json({ error: 'Unable to load this Draft.' }, { status: 500 });
  }
  const draft = result.drafts.find(
    (entry: unknown) =>
      !!entry &&
      typeof entry === 'object' &&
      'transactionId' in entry &&
      entry.transactionId === id,
  );
  if (!draft) {
    return NextResponse.json({ error: 'Draft not found.' }, { status: 404 });
  }
  return NextResponse.json(
    { success: true, draft },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!uuidPattern.test(id)) {
    return NextResponse.json({ error: 'Invalid offline draft ID.' }, { status: 400 });
  }

  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid offline draft request.' }, { status: 400 });
    }
    const headers = new Headers(request.headers);
    headers.set('content-type', 'application/json');
    headers.delete('content-length');
    return saveDraft(new Request(request.url, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ...body, transactionId: id }),
    }));
  } catch {
    return NextResponse.json({ error: 'Invalid offline draft request.' }, { status: 400 });
  }
}
