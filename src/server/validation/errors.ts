// A request the client got wrong. Thrown by validators and route helpers; `app.onError` turns it
// into a JSON `{ error }` response with this status. The message is written for the person using
// the app and never contains anything from the database or the server's own state.
export class RequestError extends Error {
  readonly status: 400 | 404 | 409 | 413 | 415 | 429;

  constructor(status: RequestError['status'], message: string) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
  }
}

/** 400: the request body, query or path is not acceptable. */
export const badRequest = (message: string): RequestError => new RequestError(400, message);
