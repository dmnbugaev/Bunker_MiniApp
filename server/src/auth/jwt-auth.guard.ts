import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import type { Request } from "express";
import type { AuthenticatedUser } from "./current-user";

type RequestWithUser = Request & { user?: AuthenticatedUser };

/** Проверка Bearer-JWT, выданного после валидации Telegram initData. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) throw new UnauthorizedException("Требуется авторизация");
    try {
      const payload = this.jwt.verify<{
        sub: number;
        first_name?: string;
        last_name?: string;
        username?: string;
        photo_url?: string;
        dev?: boolean;
      }>(token);
      request.user = {
        telegramId: payload.sub,
        firstName: payload.first_name,
        lastName: payload.last_name,
        username: payload.username,
        photoUrl: payload.photo_url,
        dev: payload.dev,
      } satisfies AuthenticatedUser;
      return true;
    } catch {
      throw new UnauthorizedException("Сессия истекла, откройте приложение заново");
    }
  }
}
