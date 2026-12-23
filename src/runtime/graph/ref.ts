// Graph node IDs are 80-bit digests. Pack the UUID and digest directly.
// Existing e1 refs and non-graph session IDs keep their original encoding.
export function graphRef(session: string, target: string) {
  const bytes = Buffer.from(session.replace(/-/g, '') + target.slice(2), 'hex');
  if (bytes.length !== 26) throw Error('Invalid graph reference');
  return 'e2.' + bytes.toString('base64url');
}
export function decodeGraphRef(ref: string) {
  if (typeof ref !== 'string' || !/^e2\.[a-zA-Z0-9_-]{35}$/.test(ref))
    throw Error('Invalid graph reference');
  const raw = Buffer.from(ref.slice(3), 'base64url').toString('hex');
  const sessionId = raw.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const targetId = 't_' + raw.slice(32);
  if (graphRef(sessionId, targetId) !== ref) throw Error('Invalid graph reference');
  return { sessionId, targetId };
}
