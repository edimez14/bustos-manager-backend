import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import type { Draft, Prisma } from "@prisma/client";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { recordActivity } from "../audit/audit.service";
import { jsonObject } from "../seo/seo-metadata";
import { blockMediaReferences } from "./block-media";
import { validateEditorialBlocks, type EditorialBlock } from "./block-registry";

type Tx = Prisma.TransactionClient;
const enabled = () => process.env.BUSTOS_BILINGUAL === "1";
export const editingTimeout = { timeout: enabled() ? 120000 : 5000 };

export function otherPath(path: string, locale: string) {
  return locale === "en" ? path.replace(/^\/en(?=\/|$)/, "") || "/" : path === "/" ? "/en" : "/en" + path;
}

// Translate editorial copy only. Routes, form field names, identifiers and styling are structural.
const fields = new Set(("heading title intro text body paragraph description label placeholder message caption alt altText imageAlt logoAlt " +
  "eyebrow subtitle question answer content buttonTextLabel menuLabel ctaLabel brandDescription privacyLabel contactTitle disclaimer " +
  "backToTopLabel submitLabel notice successHeading successMessage errorMessage footnote privacyText privacySuffix whatsappIntro sectionName " +
  "contactText profileTitle profileText profileLink byline sourceTitle sourceText asideTitle asideText asideLabel asideButton backLabel summary short quote options").split(" "));
const glossary = new Map(Object.entries({
  "[Borrador sin título]":"[Untitled draft]", "Inicio":"Home", "Nosotros":"About us", "Áreas de práctica":"Practice areas", "Equipo":"Team", "Recursos":"Resources",
  "Preguntas frecuentes":"Frequently asked questions", "Contacto":"Contact", "Hablemos":"Let’s talk",
  "Hablemos de su caso":"Let's talk about your case", "Enviar consulta":"Send inquiry", "Leer más":"Read more",
}));
async function translate(values: Set<string>, from: string) {
  const dictionary = from === "es" ? glossary : new Map([...glossary].map(([es,en]) => [en,es]));
  const pending = [...values].filter(text => !dictionary.has(text));
  if (!pending.length) return dictionary;
  const root = resolve(__dirname, "../..");
  const output = await new Promise<string>((ok, fail) => {
    const runner = execFile(resolve(root, "var/translation/env/bin/python"), [resolve(root, "translation/translate.py"), from],
      { timeout: 95000, maxBuffer: 2000000 }, (error, stdout) => error ? fail(new ServiceUnavailableException("Falló la traducción local. El borrador no se modificó.")) : ok(stdout));
    runner.stdin?.on("error", () => undefined);
    runner.stdin?.end(JSON.stringify(pending));
  });
  const results = JSON.parse(output);
  pending.forEach((text,i) => {
    if (!results[i]?.trim()) throw new ConflictException("No se pudo traducir un texto. Revisa el borrador.");
    dictionary.set(text, results[i]);
  });
  return dictionary;
}

type Tree = Record<string, unknown>;
const object = (value: unknown): Tree => value && typeof value === "object" && !Array.isArray(value) ? value as Tree : {};
// Apply the delta, retaining the other language's existing translations for untouched fields.
export async function localizedChanges(before: unknown, next: unknown, target: unknown, from: string) {
  const values = new Set<string>();
  function visit(old: unknown, value: unknown, peer: unknown, key: string, lookup?: Map<string,string>): unknown {
    if (equal(old, value) && peer !== undefined) return peer;
    if (typeof value === "string") {
      if (!(fields.has(key) || /^(label|placeholder)-/.test(key) || /^t\d+$/.test(key)) || !/\p{L}/u.test(value) || /^(https?:|tel:|mailto:|\/|#)|@/.test(value)) return value;
      values.add(value.trim());
      return lookup ? value.replace(value.trim(), () => lookup.get(value.trim())!) : value;
    }
    if (Array.isArray(value)) {
      const prior = Array.isArray(old) ? old : [];
      const peers = Array.isArray(peer) ? peer : [];
      if (key === "ids" && peers.length) return peers;
      return value.map((item,i) => {
        const id = object(item).id;
        const index = id ? prior.findIndex(x => object(x).id === id) : i;
        return visit(prior[index], item, peers[index], key, lookup);
      });
    }
    if (!value || typeof value !== "object") return value;
    const a = object(old), b = object(value), c = object(peer);
    const result: Tree = {...c};
    for (const prop of Object.keys(a)) if (!(prop in b)) delete result[prop];
    for (const [prop, item] of Object.entries(b)) {
      if (prop === "notes") continue;
      if (prop === "id" && c.id) continue;
      if (equal(a[prop], item) && c[prop] !== undefined) continue;
      result[prop] = visit(a[prop], item, c[prop], prop, lookup);
    }
    return result;
  }
  visit(before,next,target,"");
  return visit(before,next,target,"",await translate(values, from)) as Tree;
}

export async function syncDraft(tx: Tx, previous: Pick<Draft,"contentId"|"title"|"blocks"> | null, id: string, actorId: string) {
  if (!enabled()) return;
  const include = { mediaUses: true, content: {include:{ routes:{where:{redirectSource:null}}, publishedRevision:true }} } as const;
  const source = await tx.draft.findUniqueOrThrow({where:{contentId:id},include});
  const {kind,locale,routes} = source.content;
  if (!["PAGE","SITE_SETTINGS","ARTICLE"].includes(kind) || !["es","en"].includes(locale)) return;
  const targetLocale = locale === "en" ? "es" : "en";
  const meta = jsonObject(source.metadata);
  const link = jsonObject(meta.localePeer);
  const route = routes[0]?.path;
  const match = typeof link.id === "string" ? {id:link.id} : kind === "SITE_SETTINGS" ? {} :
    route ? {routes:{some:{path:otherPath(route,locale),redirectSource:null}}} : {id:randomUUID()};
  const found = await tx.content.findFirst({where:{...match,kind,locale:targetLocale,archivedAt:null},select:{id:true}});
  if (!found && link.id) throw new ConflictException("La versión vinculada está archivada o no está disponible.");
  const peerId = found?.id ?? randomUUID();
  const peer = found ? await tx.draft.findUniqueOrThrow({where:{contentId:peerId},include}) : null;
  const peerMeta = jsonObject(peer?.metadata);
  const peerLink = jsonObject(peerMeta.localePeer);
  if (peerLink.id && peerLink.id !== id) throw new ConflictException("La otra versión ya está vinculada.");
  const pub = peer?.content.publishedRevision;
  const independent = peer && !(peerLink.id === id && peerLink.version === peer.lockVersion) &&
    (!pub || !equal(pub.blocks,peer.blocks) || pub.title !== peer.title);
  if (independent) throw new ConflictException("Hay un borrador independiente en el otro idioma. Revisa sus cambios antes de sincronizar.");
  const before = previous && peer ? validateEditorialBlocks(kind,previous.blocks) : [];
  const current = validateEditorialBlocks(kind,source.blocks);
  const existing = peer ? validateEditorialBlocks(kind,peer.blocks) : [];
  const used = new Set<string>();
  const correspondence = new Map<string,EditorialBlock>();
  for (const old of before) {
    const other = existing.find(b => b.id === old.id) ?? existing.find(b => !used.has(b.id) && b.type === old.type && b.anchor === old.anchor);
    if (other) { correspondence.set(old.id,other); used.add(other.id); }
  }
  const base: Tree = {}, updated: Tree = {}, dest: Tree = {};
  for (const item of current) {
    const old = before.find(b => b.id === item.id);
    const other = correspondence.get(item.id);
    if (old && other) { base[item.id] = old; dest[item.id] = other; }
    updated[item.id] = item;
  }
  const titles = kind !== "SITE_SETTINGS";
  if (titles) {
    if (peer) { base.title = previous?.title; dest.title = peer.title; }
    updated.title = source.title;
  }
  const translated = await localizedChanges(base,updated,dest,locale);
  // A missing override means "use the native layout", even if the previous
  // source already lacked that override. Never inherit stale offsets from a peer.
  const nextBlocks:unknown[] = current.map(item => {
    const next = object(translated[item.id]);
    for (const key of ["style","imageOverrides","boxOverrides","textStyles","iconOverrides","variant","visible","locked"] as const) {
      if (item[key] === undefined) delete next[key];
      else next[key] = item[key];
    }
    const edits = object(next.edits);
    for (const key of Object.keys(edits)) if (!(key in (item.edits ?? {}))) delete edits[key];
    if (!Object.keys(edits).length) delete next.edits;
    if (!item.elements?.length) delete next.elements;
    return next;
  });
  // Do not discard independent sections created in the target before pairing.
  for (const [index,block] of existing.entries()) if (!used.has(block.id)) nextBlocks.splice(index,0,block);
  const blocks = validateEditorialBlocks(kind,nextBlocks);
  const title = titles ? String(translated.title) : targetLocale === "en" ? "Site settings" : "Ajustes del sitio";
  if (!title || title.length > 180) throw new ConflictException("El título traducido supera el límite de 180 caracteres.");
  const version = (peer?.lockVersion ?? 0) + 1;
  const generation = randomUUID();
  const data = {title, blocks:blocks as unknown as Prisma.InputJsonArray,lockVersion:version,
    metadata:{...peerMeta,localePeer:{id,version,generation}} as Prisma.InputJsonObject};
  if (peer) {
    const changed = await tx.draft.updateMany({where:{contentId:peerId,lockVersion:peer.lockVersion},data});
    if (!changed.count) throw new ConflictException("La otra versión cambió. Recarga para sincronizar.");
  } else {
    await tx.content.create({data:{id:peerId,kind,locale:targetLocale,draft:{create:data}}});
  }
  await tx.draft.update({where:{contentId:id},data:{metadata:{...meta,localePeer:{id:peerId,version:source.lockVersion,generation}} as Prisma.InputJsonObject}});
  const locations = new Set<string>();
  for (const block of blocks) {
    const sourceBlock = current.find(item => item.id === block.id || correspondence.get(item.id)?.id === block.id);
    for (const ref of blockMediaReferences(block)) {
      const location = 'block:' + block.id + ':' + ref.path;
      locations.add(location);
      const use = source.mediaUses.find(u => u.location === 'block:' + sourceBlock?.id + ':' + ref.path && u.mediaId === ref.id);
      const own = peer?.mediaUses.find(u => u.location === location && u.mediaId === ref.id);
      const original = own ?? use;
      if (!original) throw new ConflictException("Falta una referencia de imagen en el otro idioma.");
      const media = {mediaId:ref.id,altOverride:original.altOverride,decorative:original.decorative};
      await tx.mediaUse.upsert({where:{draftId_location:{draftId:peerId,location}},create:{draftId:peerId,location,...media},update:media});
    }
  }
  const stale = peer?.mediaUses.filter(u=>u.location.startsWith("block:") && !locations.has(u.location)) ?? [];
  if (stale.length) await tx.mediaUse.deleteMany({where:{id:{in:stale.map(u=>u.id)}}});
  await recordActivity(tx,{actorId,action:"content.translation.sync",entityType:"Content",entityId:peerId,result:"success"});
}
