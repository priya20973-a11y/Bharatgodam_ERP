import { NextResponse } from 'next/server';
import { POST as submitOfflineTransaction } from '@/app/api/offline/sync/route';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return NextResponse.json({ error: 'Invalid offline draft ID.' }, { status: 400 });
  }

  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('payload' in body)) {
      return NextResponse.json({ error: 'Invalid offline draft submission.' }, { status: 400 });
    }
    const headers = new Headers(request.headers);
    headers.set('content-type', 'application/json');
    headers.delete('content-length');
    return submitOfflineTransaction(new Request(request.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, type: 'COLD_INWARD', transactionId: id }),
    }));
  } catch {
    return NextResponse.json({ error: 'Invalid offline draft submission.' }, { status: 400 });
  }
}
