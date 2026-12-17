/*
Por qué te di este código: registra y resume la analítica propia de visitas, permanencia, origen, dispositivos, clics y recorridos dentro del sitio web de Bustos Abogados.
Qué lógica usé: guarda eventos anónimos en un archivo NDJSON independiente para no alterar la base PostgreSQL y los combina con las consultas reales de la tabla Submission al calcular métricas y gráficos.
Por qué este enfoque: permite medir tráfico, tiempos de lectura, interacciones y embudos de conversión en tiempo real con cero impacto en las migraciones actuales.
Qué hace paso a paso: valida y escribe eventos entrantes en disco, calcula resúmenes por rango de fechas (7d, 30d o 90d), e incluye utilidades para generar o limpiar datos de demostración fuera de producción.
*/
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { ForbiddenException, Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";

export type AnalyticsEvent = {
  ts: string;
  type: "pageview" | "engagement" | "click";
  sessionId: string;
  path: string;
  prevPath?: string;
  source?: string;
  device?: "Móvil" | "Tablet" | "Escritorio";
  locale?: "es" | "en";
  durationSec?: number;
  scrollDepth?: number;
  label?: string;
  href?: string;
  demo?: boolean;
};

const ALLOWED_TYPES = new Set(["pageview", "engagement", "click"]);
const ALLOWED_DEVICES = new Set(["Móvil", "Tablet", "Escritorio"]);
const ALLOWED_SOURCES = new Set(["Directo", "Google", "LinkedIn", "Instagram", "WhatsApp", "Referido"]);

const PAGE_LABELS: Record<string, string> = {
  "/": "Portada principal",
  "/en": "Portada (Inglés)",
  "/areas-de-practica": "Áreas de práctica",
  "/areas-de-practica/marcas": "Marcas",
  "/areas-de-practica/patentes-y-secretos": "Patentes y secretos",
  "/areas-de-practica/derechos-de-autor": "Derechos de autor",
  "/areas-de-practica/litigios": "Litigios",
  "/firma": "Nuestra firma",
  "/recursos": "AutorIA Blog",
  "/preguntas-frecuentes": "Preguntas frecuentes",
  "/contacto": "Contacto",
  "/privacidad": "Privacidad",
};

// Qué hace: limpia y recorta una cadena de texto eliminando saltos de línea para guardar en NDJSON.
// Para qué: evitar entradas corruptas o demasiado largas en el registro de eventos.
// Pasos: verifica que sea string, elimina saltos de línea y recorta a un máximo seguro.
// Cómo cambiarla: ajusta el límite max según la longitud máxima permitida en nuevos campos.
function safeText(input: unknown, max = 160): string | undefined {
  if (typeof input !== "string") return undefined;
  const cleaned = input.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
  return cleaned || undefined;
}

// Qué hace: devuelve un nombre legible para cualquier ruta del sitio web.
// Para qué: mostrar títulos entendibles en las gráficas del panel en lugar de solo rutas técnicas.
// Pasos: busca en el diccionario PAGE_LABELS y si no existe formatea el último segmento de la URL.
// Cómo cambiarla: agrega rutas frecuentes al diccionario PAGE_LABELS.
function humanizePath(path: string): string {
  if (PAGE_LABELS[path]) return PAGE_LABELS[path];
  if (path.startsWith("/recursos/")) return `Artículo: ${path.slice(10).replace(/-/g, " ")}`;
  if (path.startsWith("/areas-de-practica/")) return `Área: ${path.slice(19).replace(/-/g, " ")}`;
  return path;
}

@Injectable()
export class AnalyticsService {
  private readonly logPath = resolve(
    process.env.BUSTOS_MEDIA_ROOT ?? resolve(process.cwd(), "var/local-demo/media"),
    "../analytics/events.ndjson",
  );

  constructor(private readonly db: PrismaService) {}

  // Qué hace: valida un evento enviado desde la landing y lo añade al archivo NDJSON.
  // Para qué: registrar visitas, clics y tiempos de lectura reales de manera asíncrona y segura.
  // Pasos: sanitiza tipo, ruta, sesión y métricas, crea el directorio si falta y agrega la línea JSON.
  // Cómo cambiarla: agrega nuevos campos sanitizados si amplías el rastreador de la landing.
  async record(raw: Record<string, unknown> | undefined) {
    if (!raw || typeof raw !== "object") return { ok: false };
    const type = typeof raw.type === "string" && ALLOWED_TYPES.has(raw.type)
      ? (raw.type as AnalyticsEvent["type"])
      : undefined;
    const sessionId = safeText(raw.sessionId, 64);
    const path = safeText(raw.path, 200);
    if (!type || !sessionId || !path || !path.startsWith("/")) return { ok: false };

    const event: AnalyticsEvent = {
      ts: new Date().toISOString(),
      type,
      sessionId,
      path,
      ...(safeText(raw.prevPath, 200) && { prevPath: safeText(raw.prevPath, 200) }),
      ...(typeof raw.source === "string" && ALLOWED_SOURCES.has(raw.source) && { source: raw.source }),
      ...(typeof raw.device === "string" && ALLOWED_DEVICES.has(raw.device) && {
        device: raw.device as AnalyticsEvent["device"],
      }),
      ...(raw.locale === "en" || raw.locale === "es" ? { locale: raw.locale } : {}),
      ...(typeof raw.durationSec === "number" && Number.isFinite(raw.durationSec) && raw.durationSec >= 0 && raw.durationSec <= 7200
        ? { durationSec: Math.round(raw.durationSec) }
        : {}),
      ...(typeof raw.scrollDepth === "number" && Number.isFinite(raw.scrollDepth) && raw.scrollDepth >= 0 && raw.scrollDepth <= 100
        ? { scrollDepth: Math.round(raw.scrollDepth) }
        : {}),
      ...(safeText(raw.label, 100) && { label: safeText(raw.label, 100) }),
      ...(safeText(raw.href, 200) && { href: safeText(raw.href, 200) }),
    };

    await mkdir(dirname(this.logPath), { recursive: true });
    await appendFile(this.logPath, JSON.stringify(event) + "\n", "utf8");
    return { ok: true };
  }

  // Qué hace: lee y filtra los eventos almacenados dentro de la ventana de días solicitada.
  // Para qué: reutilizar la lectura segura del NDJSON aunque el archivo todavía no exista.
  // Pasos: lee el archivo completo, ignora líneas malformadas y filtra por fecha mínima.
  // Cómo cambiarla: reemplaza por consulta SQL si en el futuro se migra a una tabla dedicada.
  async articleActivity() {
    const scores = new Map<string,number>();
    for (const e of await this.readEvents(new Date(Date.now()-90*86400000))) {
      if (e.demo || !e.path) continue;
      const path = e.path.split(/[?#]/)[0].replace(/\/$/,"");
      scores.set(path,(scores.get(path) ?? 0)+(e.type==="click"?4:e.type==="engagement"?2:1));
    }
    return scores;
  }

  private async readEvents(since: Date): Promise<AnalyticsEvent[]> {
    let content = "";
    try {
      content = await readFile(this.logPath, "utf8");
    } catch {
      return [];
    }
    const minMs = since.getTime();
    const events: AnalyticsEvent[] = [];
    for (const line of content.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as AnalyticsEvent;
        const tsMs = Date.parse(parsed.ts);
        if (Number.isFinite(tsMs) && tsMs >= minMs && parsed.path && parsed.sessionId) {
          events.push(parsed);
        }
      } catch {
        // Ignore corrupted line
      }
    }
    return events;
  }

  // Qué hace: calcula todas las métricas, series temporales, embudos y recorridos para el panel de estadísticas.
  // Para qué: alimentar las gráficas interactivas de Recharts en /estadisticas y el resumen del escritorio.
  // Pasos: carga eventos del período y consultas reales de PostgreSQL, agrupa por día, página, fuente, dispositivo, clic y ruta.
  // Cómo cambiarla: añade nuevas agregaciones o cambia la agrupación de días según los gráficos del panel.
  async summary(rawRange?: string) {
    const days = rawRange === "7d" ? 7 : rawRange === "90d" ? 90 : 30;
    const now = new Date();
    const since = new Date(now);
    since.setHours(0, 0, 0, 0);
    since.setDate(since.getDate() - (days - 1));

    const [events, submissions] = await Promise.all([
      this.readEvents(since),
      this.db.submission.findMany({
        where: { createdAt: { gte: since } },
        select: { createdAt: true, topic: true },
      }),
    ]);

    const dayBuckets = new Map<string, { date: string; label: string; views: number; sessions: Set<string>; contacts: number }>();
    const fmtLabel = new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "short" });
    for (let i = 0; i < days; i++) {
      const d = new Date(since);
      d.setDate(since.getDate() + i);
      const key = d.toISOString().slice(0, 10);
      dayBuckets.set(key, { date: key, label: fmtLabel.format(d), views: 0, sessions: new Set(), contacts: 0 });
    }

    const uniqueSessions = new Set<string>();
    const activeReadSessions = new Set<string>();
    const clickSessions = new Set<string>();
    const sessionSource = new Map<string, string>();
    const sessionDevice = new Map<string, string>();
    const pageStats = new Map<string, { views: number; durationSum: number; durationCount: number; scrollSum: number; scrollCount: number }>();
    const clickStats = new Map<string, { label: string; href: string; clicks: number }>();
    const journeyStats = new Map<string, { from: string; to: string; count: number }>();

    let hasDemoData = false;
    let totalViews = 0;
    let totalClicks = 0;
    let totalDuration = 0;
    let durationSamples = 0;
    let totalScroll = 0;
    let scrollSamples = 0;

    for (const ev of events) {
      if (ev.demo) hasDemoData = true;
      uniqueSessions.add(ev.sessionId);
      const dayKey = ev.ts.slice(0, 10);
      const bucket = dayBuckets.get(dayKey);

      if (ev.source && !sessionSource.has(ev.sessionId)) sessionSource.set(ev.sessionId, ev.source);
      if (ev.device && !sessionDevice.has(ev.sessionId)) sessionDevice.set(ev.sessionId, ev.device);

      const page = pageStats.get(ev.path) ?? { views: 0, durationSum: 0, durationCount: 0, scrollSum: 0, scrollCount: 0 };

      if (ev.type === "pageview") {
        totalViews++;
        page.views++;
        if (bucket) {
          bucket.views++;
          bucket.sessions.add(ev.sessionId);
        }
        if (ev.prevPath && ev.prevPath !== ev.path) {
          const jKey = `${ev.prevPath} -> ${ev.path}`;
          const prev = journeyStats.get(jKey) ?? { from: ev.prevPath, to: ev.path, count: 0 };
          prev.count++;
          journeyStats.set(jKey, prev);
        }
      } else if (ev.type === "engagement") {
        if (typeof ev.durationSec === "number") {
          page.durationSum += ev.durationSec;
          page.durationCount++;
          totalDuration += ev.durationSec;
          durationSamples++;
        }
        if (typeof ev.scrollDepth === "number") {
          page.scrollSum += ev.scrollDepth;
          page.scrollCount++;
          totalScroll += ev.scrollDepth;
          scrollSamples++;
          if (ev.scrollDepth >= 30) activeReadSessions.add(ev.sessionId);
        }
      } else if (ev.type === "click") {
        totalClicks++;
        clickSessions.add(ev.sessionId);
        const label = ev.label ?? ev.href ?? "Botón o enlace";
        const href = ev.href ?? ev.path;
        const cKey = `${label}|${href}`;
        const prev = clickStats.get(cKey) ?? { label, href, clicks: 0 };
        prev.clicks++;
        clickStats.set(cKey, prev);
      }

      pageStats.set(ev.path, page);
    }

    const topicCounts = new Map<string, number>();
    for (const sub of submissions) {
      const dayKey = sub.createdAt.toISOString().slice(0, 10);
      const bucket = dayBuckets.get(dayKey);
      if (bucket) bucket.contacts++;
      const topic = sub.topic?.trim() || "Consulta general";
      topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1);
    }

    const toShare = (counts: Map<string, number>) => {
      const sum = [...counts.values()].reduce((a, b) => a + b, 0);
      return [...counts.entries()]
        .map(([name, value]) => ({ name, value, percent: sum ? Math.round((value / sum) * 100) : 0 }))
        .sort((a, b) => b.value - a.value);
    };

    const sourceCounts = new Map<string, number>();
    for (const src of sessionSource.values()) sourceCounts.set(src, (sourceCounts.get(src) ?? 0) + 1);

    const deviceCounts = new Map<string, number>();
    for (const dev of sessionDevice.values()) deviceCounts.set(dev, (deviceCounts.get(dev) ?? 0) + 1);

    const pagesList = [...pageStats.entries()].map(([path, s]) => ({
      path,
      label: humanizePath(path),
      views: s.views,
      avgDurationSec: s.durationCount ? Math.round(s.durationSum / s.durationCount) : 0,
      avgScrollDepth: s.scrollCount ? Math.round(s.scrollSum / s.scrollCount) : 0,
    }));

    const topPages = [...pagesList].sort((a, b) => b.views - a.views).slice(0, 8);
    const dwellPages = [...pagesList].filter((p) => p.avgDurationSec > 0).sort((a, b) => b.avgDurationSec - a.avgDurationSec).slice(0, 8);
    const topInteractions = [...clickStats.values()].sort((a, b) => b.clicks - a.clicks).slice(0, 8);

    const totalJourneys = [...journeyStats.values()].reduce((a, b) => a + b.count, 0);
    const journeys = [...journeyStats.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 6)
      .map((j) => ({
        from: humanizePath(j.from),
        to: humanizePath(j.to),
        fromPath: j.from,
        toPath: j.to,
        count: j.count,
        percent: totalJourneys ? Math.round((j.count / totalJourneys) * 100) : 0,
      }));

    const totalSessions = uniqueSessions.size;
    const contactsCount = submissions.length;
    // código nuevo edizon
    const rawConversion = totalSessions ? (contactsCount / totalSessions) * 100 : 0;
    const conversionRate = Number(Math.min(100, rawConversion).toFixed(1));

    return {
      range: `${days}d`,
      periodFrom: since.toISOString().slice(0, 10),
      periodTo: now.toISOString().slice(0, 10),
      totals: {
        views: totalViews,
        uniqueSessions: totalSessions,
        avgDurationSec: durationSamples ? Math.round(totalDuration / durationSamples) : 0,
        avgScrollDepth: scrollSamples ? Math.round(totalScroll / scrollSamples) : 0,
        totalClicks,
        contacts: contactsCount,
        conversionRate,
        hasDemoData,
      },
      dailySeries: [...dayBuckets.values()].map((b) => ({
        date: b.date,
        label: b.label,
        views: b.views,
        sessions: b.sessions.size,
        contacts: b.contacts,
      })),
      topPages,
      dwellPages,
      sources: toShare(sourceCounts),
      devices: toShare(deviceCounts),
      topInteractions,
      journeys,
      funnel: [
        { stage: "Visitantes únicos", value: totalSessions },
        { stage: "Lectura activa (>30%)", value: activeReadSessions.size },
        { stage: "Clic en enlace o CTA", value: clickSessions.size },
        { stage: "Consulta enviada", value: contactsCount },
      ],
      contactsByTopic: [...topicCounts.entries()]
        .map(([topic, count]) => ({ topic, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 8),
    };
  }

  // Qué hace: genera datos realistas de demostración marcados con demo: true para mostrar gráficas llenas antes del lanzamiento.
  // Para qué: permitir al equipo visualizar y presentar el módulo de analítica al cliente sin alterar datos reales.
  // Pasos: bloquea en producción, limpia demos previos y escribe sesiones realistas distribuidas en los últimos 14 días.
  // Cómo cambiarla: ajusta rutas, tiempos o pesos en los arreglos si deseas simular otro patrón de tráfico.
  async seedDemo() {
    if (process.env.BUSTOS_SITE_ENV === "production") {
      throw new ForbiddenException("Los datos de demostración están deshabilitados en producción");
    }
    await this.clearDemo();
    const lines: string[] = [];
    const now = Date.now();
    const paths = [
      { path: "/", weight: 40, dur: 95, scroll: 72 },
      { path: "/areas-de-practica/marcas", weight: 22, dur: 165, scroll: 84 },
      { path: "/recursos", weight: 15, dur: 120, scroll: 68 },
      { path: "/firma", weight: 10, dur: 110, scroll: 75 },
      { path: "/contacto", weight: 8, dur: 140, scroll: 88 },
      { path: "/areas-de-practica/patentes-y-secretos", weight: 5, dur: 185, scroll: 81 },
    ];
    const sources = ["Google", "Google", "Directo", "LinkedIn", "Instagram", "WhatsApp"];
    const devices: AnalyticsEvent["device"][] = ["Móvil", "Móvil", "Móvil", "Escritorio", "Escritorio", "Tablet"];
    const ctas = [
      { label: "Solicitar consulta", href: "/contacto" },
      { label: "Escribir por WhatsApp", href: "https://wa.me/57" },
      { label: "Explorar Registro de Marcas", href: "/areas-de-practica/marcas" },
      { label: "Ver AutorIA Blog", href: "/recursos" },
      { label: "Conocer la firma", href: "/firma" },
    ];

    for (let day = 13; day >= 0; day--) {
      const sessionsToday = 12 + ((13 - day) % 7) * 3;
      for (let s = 0; s < sessionsToday; s++) {
        const tsDate = new Date(now - day * 86_400_000 - ((s * 23) % 40) * 60_000);
        const sessionId = `demo-${day}-${s}`;
        const source = sources[(day + s) % sources.length];
        const device = devices[(day + s * 2) % devices.length];
        const entry = paths[(day + s) % 3];
        const second = paths[(day + s + 1) % paths.length];

        const pushEv = (ev: AnalyticsEvent) => lines.push(JSON.stringify(ev));
        pushEv({ ts: tsDate.toISOString(), type: "pageview", sessionId, path: entry.path, source, device, locale: "es", demo: true });
        pushEv({ ts: tsDate.toISOString(), type: "engagement", sessionId, path: entry.path, durationSec: entry.dur + ((s * 11) % 45), scrollDepth: entry.scroll, demo: true });

        if (s % 2 === 0) {
          const cta = ctas[(day + s) % ctas.length];
          pushEv({ ts: tsDate.toISOString(), type: "click", sessionId, path: entry.path, label: cta.label, href: cta.href, demo: true });
          if (second.path !== entry.path) {
            pushEv({ ts: new Date(tsDate.getTime() + 45_000).toISOString(), type: "pageview", sessionId, path: second.path, prevPath: entry.path, source, device, locale: "es", demo: true });
            pushEv({ ts: new Date(tsDate.getTime() + 90_000).toISOString(), type: "engagement", sessionId, path: second.path, durationSec: second.dur, scrollDepth: second.scroll, demo: true });
          }
        }
      }
    }

    await mkdir(dirname(this.logPath), { recursive: true });
    await appendFile(this.logPath, lines.join("\n") + "\n", "utf8");
    return { seeded: lines.length };
  }

  // Qué hace: elimina del archivo NDJSON únicamente los eventos marcados como demo.
  // Para qué: conservar intactas las visitas reales del sitio mientras se limpia la demostración.
  // Pasos: lee el archivo, filtra las líneas sin demo: true y reescribe el registro.
  // Cómo cambiarla: agrega filtros adicionales si quieres purgar eventos por fecha antigua.
  async clearDemo() {
    let content = "";
    try {
      content = await readFile(this.logPath, "utf8");
    } catch {
      return { cleared: true };
    }
    const kept = content
      .split("\n")
      .filter((line) => {
        if (!line.trim()) return false;
        try {
          return !(JSON.parse(line) as AnalyticsEvent).demo;
        } catch {
          return false;
        }
      })
      .join("\n");
    await writeFile(this.logPath, kept ? kept + "\n" : "", "utf8");
    return { cleared: true };
  }
}
