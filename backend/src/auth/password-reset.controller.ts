import { BadRequestException, Body, Controller, Header, HttpCode, Ip, Post } from "@nestjs/common";
import { AllowAnonymous } from "../access/permissions";
import { PasswordResetService } from "./password-reset.service";

@AllowAnonymous()
@Controller("api/admin/auth/recovery")
export class PasswordResetController {
  constructor(private readonly passwords: PasswordResetService) {}

  @Post("request")
  @HttpCode(202)
  @Header("Cache-Control", "no-store")
  async request(@Body() body: { email?: unknown } | undefined, @Ip() ip: string) {
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException("Introduce un correo válido");
    }

    await this.passwords.request(email, ip);
    return { message: "Si la cuenta está activa, recibirás un enlace de recuperación." };
  }

  @Post("reset")
  @HttpCode(204)
  @Header("Cache-Control", "no-store")
  async reset(@Body() body: { token?: unknown; password?: unknown } | undefined) {
    if (
      typeof body?.token !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(body.token) ||
      typeof body.password !== "string" ||
      body.password.length < 12 ||
      body.password.length > 256
    ) {
      throw new BadRequestException("Revisa el enlace y usa una contraseña de al menos 12 caracteres");
    }
    await this.passwords.reset(body.token, body.password);
  }
}
