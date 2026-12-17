import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { ApiError } from "@corebiz/contracts";

type TraceRequest = Request & { traceId?: string };

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<TraceRequest>();
    const response = http.getResponse<Response>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const raw =
      exception instanceof HttpException ? exception.getResponse() : undefined;

    // A typed HttpException can still have 5xx status and include internal
    // database/provider details. Never disclose a 5xx exception message.
    const message =
      status >= 500
        ? "Сервис временно недоступен. Повторите попытку позже."
        : typeof raw === "string"
        ? raw
        : raw && typeof raw === "object" && "message" in raw
          ? Array.isArray(raw.message)
            ? raw.message.join("; ")
            : String(raw.message)
          : status >= 500
            ? "Внутренняя ошибка сервиса"
            : "Запрос не выполнен";

    const publicCode = status < 500 && raw && typeof raw === "object" &&
      "code" in raw && typeof raw.code === "string" && /^[A-Z][A-Z0-9_]{2,63}$/.test(raw.code)
      ? raw.code : undefined;
    const body: ApiError = {
      ok: false,
      error: {
        code: publicCode ?? (exception instanceof HttpException
          ? `HTTP_${status}`
          : "INTERNAL_ERROR"),
        message,
        ...(request.traceId ? { traceId: request.traceId } : {})
      }
    };

    response.status(status).json(body);
  }
}
