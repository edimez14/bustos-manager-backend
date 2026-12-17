import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Ip, Post, Res } from "@nestjs/common";
import { AllowAnonymous } from "../access/permissions";
import { AuthService, readToken, SESSION_COOKIE } from "./auth.service";

const cookieOptions = {
  path: "/",
  httpOnly: true,
  get secure() { return process.env.NODE_ENV === "production"; },
  sameSite: "lax" as const,
};

type CookieResponse = {
  cookie(name: string, value: string, options: {
    httpOnly: boolean;
    secure: boolean;
    sameSite: "lax";
    path: string;
    expires: Date;
  }): void;
};

function credentials(value: unknown) {
  if (!value || typeof value !== "object" || !("email" in value) || !("password" in value)) {
    throw new BadRequestException("Revisa el correo y la contraseña");
  }
  const email = typeof value.email === "string" ? value.email.trim().toLowerCase() : "";
  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    typeof value.password !== "string" ||
    !value.password ||
    value.password.length > 256
  ) {
    throw new BadRequestException("Revisa el correo y la contraseña");
  }
  return { email, password: value.password };
}

@AllowAnonymous()
@Controller("api/admin/auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("login")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async login(@Body() body: unknown, @Ip() ip: string, @Headers("cookie") cookies: string | undefined, @Res({ passthrough: true }) response: CookieResponse) {
    const { email, password } = credentials(body);
    const session = await this.auth.login(email, password, ip, readToken(cookies));
    response.cookie(SESSION_COOKIE, session.token, {
      ...cookieOptions,
      expires: session.expiresAt,
    });
    return { user: session.user };
  }

  @Get("session")
  @Header("Cache-Control", "no-store")
  async current(@Headers("cookie") cookies?: string) {
    return { user: await this.auth.current(readToken(cookies)) };
  }

  @Post("logout")
  @HttpCode(204)
  @Header("Cache-Control", "no-store")
  async logout(
    @Headers("cookie") cookies: string | undefined,
    @Res({ passthrough: true }) response: CookieResponse,
  ) {
    await this.auth.logout(readToken(cookies));
    response.cookie(SESSION_COOKIE, "", { ...cookieOptions, expires: new Date(0) });
  }
}
