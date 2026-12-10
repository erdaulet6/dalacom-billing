/** TMF630 Error representation: { code, reason, message, status, @type: "Error" } */
export class TmfError extends Error {
  constructor(public status: number, message: string, public reason = statusText(status), public code = String(status), public details?: any) { super(message); }
  toJSON() {
    return { code: this.code, reason: this.reason, message: this.message, status: String(this.status), ...(this.details ? { details: this.details } : {}), "@type": "Error" };
  }
}
export function statusText(s: number) {
  return ({ 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 415: "Unsupported Media Type", 422: "Unprocessable Entity", 500: "Internal Server Error", 501: "Not Implemented" } as Record<number, string>)[s] ?? "Error";
}
