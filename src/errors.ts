/** Typed errors, each carrying the HTTP status it maps to. */

export abstract class AppError extends Error {
  abstract readonly status: number;
  abstract readonly code: string;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }

  toJSON(): Record<string, unknown> {
    return { error: { code: this.code, message: this.message } };
  }
}

export class ValidationError extends AppError {
  readonly status = 400;
  readonly code = "VALIDATION_ERROR";
  constructor(
    message: string,
    readonly fields: Array<{ field: string; message: string }> = [],
  ) {
    super(message);
  }
  override toJSON(): Record<string, unknown> {
    return { error: { code: this.code, message: this.message, fields: this.fields } };
  }
}

export class NotFoundError extends AppError {
  readonly status = 404;
  readonly code = "NOT_FOUND";
}

export class GoneError extends AppError {
  readonly status = 410;
  readonly code = "GONE";
}

export class AliasTakenError extends AppError {
  readonly status = 409;
  readonly code = "ALIAS_TAKEN";
}

export class PasswordRequiredError extends AppError {
  readonly status = 401;
  readonly code = "PASSWORD_REQUIRED";
  constructor() {
    super("This link is password protected");
  }
}

export class RateLimitedError extends AppError {
  readonly status = 429;
  readonly code = "RATE_LIMITED";
  constructor(readonly retryAfterSeconds: number) {
    super(`Too many requests. Retry in ${retryAfterSeconds}s`);
  }
}
