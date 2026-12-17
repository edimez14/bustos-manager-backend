export function references(value: unknown, path = ""): { path: string; id: string }[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => references(item, path ? `${path}.${index}` : String(index)));
  if (!value || typeof value !== "object") return [];
  const node = value as { type?: unknown; attrs?: { imageId?: string; usageId?: string } };
  if (path.startsWith("document.") && node.type === "libraryImage" && node.attrs?.imageId && node.attrs.usageId) {
    return [{ path: `document.media.${node.attrs.usageId}`, id: node.attrs.imageId }];
  }
  return Object.entries(value).flatMap(([field, item]) => {
    const next = path ? `${path}.${field}` : field;
    // código nuevo edizon
    if ((field === "imageId" || field === "posterId" || field === "logoId" || field === "backgroundImageId") && typeof item === "string") {
      return [{ path: next, id: item }];
    }
    return references(item, next);
  });
}

// código nuevo edizon
// Qué hace: recopila todas las referencias de imágenes de un bloque incluyendo elementos libres y fondo.
// Para qué: sincronizar automáticamente cada imagen agregada en la sección con MediaUse antes de publicar.
// Pasos: combina las referencias dentro de block.data con las encontradas dentro de elements y style.
// Cómo cambiarla: agrega nuevos campos contenedores de imágenes si el bloque crece en el futuro.
export function blockMediaReferences(block: { data: unknown; elements?: unknown; style?: unknown; imageOverrides?: unknown }) {
  return [
    ...references(block.data),
    ...references({
      ...(block.elements !== undefined ? { elements: block.elements } : {}),
      ...(block.style !== undefined ? { style: block.style } : {}),
      ...(block.imageOverrides !== undefined ? { imageOverrides: block.imageOverrides } : {}),
    }),
  ];
}

