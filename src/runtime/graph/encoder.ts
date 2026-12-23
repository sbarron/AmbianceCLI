import type { GraphRequest } from './query';

// The host controls automatic inference. A request can narrow permission
// but cannot override a host that disabled embeddings.
export function indexEnabled(request: GraphRequest) {
  return (
    !request.disableEmbeddings &&
    request.useEmbeddings !== false &&
    process.env.USE_LOCAL_EMBEDDINGS !== 'false' &&
    (request.graphBackend === 'index' ||
      request.useEmbeddings === true ||
      process.env.USE_LOCAL_EMBEDDINGS === 'true')
  );
}
