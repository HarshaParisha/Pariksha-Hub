export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    correlationId?: string;
    details?: unknown;
  };
}

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function formatError(
  code: string,
  message: string,
  correlationId?: string,
  details?: unknown
): ApiErrorBody {
  return {
    error: {
      code,
      message,
      correlationId,
      details,
    },
  };
}
